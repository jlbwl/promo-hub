/**
 * 产品详情视图状态与逻辑：详情加载、选项选择、分享二维码
 * 做单流程（payload 组装/提交/跳转）见 useProductOrder，由视图装配
 */
import { logger } from '@promo/shared/utils/logger'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { computed, reactive, ref } from 'vue'
import { showToast } from 'vant'
import { del, get, post } from '@promo/shared/utils/request'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { CartItem, Product, ProductOption } from '@promo/shared/types'
import QRCode from 'qrcode'
import { useUser } from '@/composables/useLocalStorage'

/**
 * 产品详情接口返回数据（在 Product 基础上附加展示字段）
 */
interface ProductDetailData extends Omit<Product, 'price' | 'originalPrice'> {
  /** 访客脱敏时服务端返回 null */
  price: number | null
  originalPrice?: number | null
  /** 价格是否因未登录被服务端脱敏 */
  priceMasked?: boolean
  sales?: number
}

/**
 * 详情 composable 的可选参数：产品 id 来源
 *
 * 独立详情页从路由 params.id 取；产品大厅「翻卡」把同一个详情组件当背面复用时，
 * 路由仍是 /home，id 由大厅通过 prop 传入，这里只换一个取值口径，其余逻辑完全一致。
 */
export interface ProductDetailOptions {
  /** 产品 id 取值函数，缺省读 route.params.id */
  resolveProductId?: () => string
}

/**
 * 产品详情视图 composable：route 由视图传入（与 useProductOrder 同风格）
 */
export const useProductDetail = (
  route: RouteLocationNormalizedLoaded,
  options: ProductDetailOptions = {}
) => {
  // 本地身份信息（user_info / login_type）
  const { getUserId } = useUser()

  // 选中的选项
  const selectedOption = ref<number>(-1)

  /**
   * 首屏详情是否已就位：翻卡背面据此展示骨架占位，避免翻过去先看到一片空白。
   * 只要第一次请求返回（成功或失败）就置为 true，之后的手动刷新不再回到骨架态。
   */
  const detailLoaded = ref(false)
  /** 首屏详情请求是否失败：背面据此给出可重试的失败态 */
  const detailFailed = ref(false)

  // 产品数据（id 在每次加载时从路由读取，支持同组件内切换产品）
  const product = reactive({
    id: '',
    title: '',
    price: '0',
    // -1 = 不限量；0 = 售罄；正整数 = 剩余数量
    stock: -1,
    sales: '0',
    rate: '-',
    status: '',
    images: [] as string[],
    description: '',
    options: [] as ProductOption[]
  })

  // ============ 收藏（与产品大厅 / 收藏页共用同一套 /cart 接口与同步口径） ============
  /** 是否已收藏：进入详情时由 GET /cart 校正，点击时先乐观翻转 */
  const inCart = ref(false)
  /** 已收藏时对应的 /cart 条目 id：取消收藏（DELETE /cart/:id）凭此定位 */
  const cartItemId = ref('')
  /** 收藏请求进行中：避免重复点击产生并发请求 */
  const favoritePending = ref(false)

  /**
   * 收藏是否可用：与大厅 / 收藏页口径一致，只对能正常打开详情的在售产品开放。
   * 已下架 / 已删除产品详情本身加载失败（product.id 为空），按钮置灰；
   * 极端情况下服务端仍会以「该产品已下架」拒绝，前端按接口结果回滚。
   */
  const favoriteAvailable = computed(
    () => !!product.id && (!product.status || product.status === 'published')
  )

  /** 读取当前产品在购物车中的条目（全量 /cart，与大厅 checkCartStatus 同一数据源） */
  const fetchCartEntry = async (userId: string): Promise<{ inCart: boolean; cartItemId: string }> => {
    const res = await get<CartItem[]>('/cart', { userId })
    const entry = (res.data || []).find(item => item.productId === product.id)
    return { inCart: !!entry, cartItemId: entry?.id || '' }
  }

  /** 同步收藏态：进入详情 / 同组件切换产品后，一律以服务端为准 */
  const loadFavoriteStatus = async () => {
    const userId = getUserId()
    if (!userId || !product.id) {
      inCart.value = false
      cartItemId.value = ''
      return
    }
    try {
      const entry = await fetchCartEntry(userId)
      inCart.value = entry.inCart
      cartItemId.value = entry.cartItemId
    } catch (error) {
      // 收藏态取不到不影响浏览与做单，保持默认未收藏
      logger.error('[产品详情] 获取收藏状态失败:', error)
    }
  }

  /**
   * 收藏 / 取消收藏：先乐观翻转，接口成功后保留、失败回滚并提示；
   * 返回是否成功，便于视图侧决定后续处理
   */
  const toggleFavorite = async (): Promise<boolean> => {
    const userId = getUserId()
    if (!userId || !product.id || !favoriteAvailable.value || favoritePending.value) return false

    const wasInCart = inCart.value
    const prevCartItemId = cartItemId.value
    favoritePending.value = true
    // 乐观更新：移动端点击即时反馈，接口失败再回滚
    inCart.value = !wasInCart

    try {
      if (wasInCart) {
        // 条目 id 缺失（旧会话 / 收藏态未同步）时先补一次同步，避免删错条目
        let itemId = prevCartItemId
        if (!itemId) itemId = (await fetchCartEntry(userId)).cartItemId
        if (!itemId) throw new Error('收藏记录不存在，请刷新后重试')
        await del(`/cart/${itemId}`)
        cartItemId.value = ''
        showToast('已取消收藏')
      } else {
        // 产品信息由服务端按 productId 从数据库回填，前端不再上送价格/名称
        const res = await post<{ id: string }>('/cart', {
          userId,
          productId: product.id,
          optionLabel: '',
          redirectUrl: '',
        })
        cartItemId.value = res.data?.id || ''
        showToast('已收藏')
      }
      return true
    } catch (error) {
      inCart.value = wasInCart
      cartItemId.value = prevCartItemId
      logger.error('[产品详情] 收藏切换失败:', error)
      showToast(getErrorMessage(error, '操作失败'))
      return false
    } finally {
      favoritePending.value = false
    }
  }

  // 分享弹窗
  const shareVisible = ref(false)
  const shareQrCode = ref('')

  // 是否是分享模式
  const isShareMode = ref(false)

  // 访客脱敏：服务端不下发真实价格时为 true
  const priceMasked = ref(false)

  // 加载产品详情（每次按当前产品 id 请求，切换产品时不会沿用旧 id）
  const fetchProductDetail = async () => {
    const productId = options.resolveProductId
      ? options.resolveProductId()
      : String(route.params.id || '')
    try {
      const res = await get<ProductDetailData>(`/products/${productId}`)
      if (res.data) {
        const p = res.data
        detailFailed.value = false
        product.id = p.id || productId
        product.title = p.title || ''
        // 微信内菜单转发/收藏生成的卡片标题取 document.title，
        // 路由守卫固定设为「产品详情」，这里改为具体产品标题以区分不同产品
        if (product.title) {
          document.title = product.title
        }
        const masked = p.priceMasked === true || p.price == null
        priceMasked.value = masked
        product.price = masked ? '' : String(p.price || 0)
        product.stock = p.stock ?? -1
        product.sales = String(p.sales || 0)
        product.status = p.status || ''
        product.images = p.images && p.images.length > 0 ? p.images : (p.coverImage ? [p.coverImage] : [])
        product.description = p.description || ''
        product.options = p.options || []
        logger.debug('[产品详情] options:', JSON.stringify(product.options))
        if (product.options.length > 0) {
          const isSelectable = (opt: ProductOption) => opt.remaining === undefined || opt.remaining > 0
          const firstAvailable = product.options.findIndex(isSelectable)
          selectedOption.value = firstAvailable
          // 从收藏页「直接做单」进入时，按收藏时保存的选项文案回填
          const optionLabel = route.query.option
          if (typeof optionLabel === 'string') {
            const matched = product.options.findIndex((opt) => opt.label === optionLabel)
            if (matched > -1 && isSelectable(product.options[matched])) {
              selectedOption.value = matched
            }
          }
        } else {
          selectedOption.value = -1
        }
        // 详情就位后再同步收藏态：登录用户以服务端 /cart 为准，访客直接保持未收藏
        void loadFavoriteStatus()
      }
    } catch (error) {
      logger.error('获取产品详情失败:', error)
      detailFailed.value = true
      // M10：下架/草稿产品由后端返回「该产品已下架」，直接展示后端文案给访客友好提示
      showToast(getErrorMessage(error, '获取产品详情失败'))
    } finally {
      detailLoaded.value = true
    }
  }

  // 初始化：分享模式判定 + 首次加载（视图 onMounted 中调用）
  // 返回加载 Promise，便于详情加载完成后再处理 order=1 的自动做单
  const initDetail = () => {
    isShareMode.value = route.query.share === 'true'
    return fetchProductDetail()
  }

  // 分享落地页 URL：按产品输出标题/封面 OG 标签，微信卡片可区分具体产品；
  // 登录用户带上 sharerId 归因参数。分享二维码与复制推荐语共用这一份生成逻辑。
  const buildShareUrl = () => {
    const shareProductId = product.id || String(route.params.id || '')
    let shareUrl = `${window.location.origin}/api/share/product/${shareProductId}`
    const sharerId = getUserId()
    if (sharerId) {
      shareUrl += `?sharerId=${sharerId}`
    }
    return shareUrl
  }

  // 转发分享
  const handleShare = async () => {
    shareVisible.value = true
    shareQrCode.value = ''

    const shareUrl = buildShareUrl()

    try {
      // 300px 源图：弹窗内按 200px 展示更清晰，海报内按 300px 原尺寸绘制
      shareQrCode.value = await QRCode.toDataURL(shareUrl, {
        width: 300,
        margin: 2
      })
    } catch (error) {
      logger.error('生成分享二维码失败:', error)
      showToast('生成分享二维码失败')
    }
  }

  return {
    product,
    selectedOption,
    isShareMode,
    priceMasked,
    shareVisible,
    shareQrCode,
    getUserId,
    fetchProductDetail,
    initDetail,
    buildShareUrl,
    handleShare,
    inCart,
    favoritePending,
    favoriteAvailable,
    loadFavoriteStatus,
    toggleFavorite,
    detailLoaded,
    detailFailed,
  }
}
