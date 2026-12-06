/**
 * 产品详情视图状态与逻辑：详情加载、选项选择、分享二维码
 * 做单流程（payload 组装/提交/跳转）见 useProductOrder，由视图装配
 */
import { logger } from '@promo/shared/utils/logger'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { reactive, ref } from 'vue'
import { showToast } from 'vant'
import { get } from '@promo/shared/utils/request'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { Product, ProductOption } from '@promo/shared/types'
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
 * 产品详情视图 composable：route 由视图传入（与 useProductOrder 同风格）
 */
export const useProductDetail = (route: RouteLocationNormalizedLoaded) => {
  // 本地身份信息（user_info / login_type）
  const { getUserId } = useUser()

  // 选中的选项
  const selectedOption = ref<number>(-1)

  // 产品数据（id 在每次加载时从路由读取，支持同组件内切换产品）
  const product = reactive({
    id: '',
    title: '',
    price: '0',
    // -1 = 不限量；0 = 售罄；正整数 = 剩余数量
    stock: -1,
    sales: '0',
    rate: '-',
    images: [] as string[],
    description: '',
    options: [] as ProductOption[]
  })

  // 分享弹窗
  const shareVisible = ref(false)
  const shareQrCode = ref('')

  // 是否是分享模式
  const isShareMode = ref(false)

  // 访客脱敏：服务端不下发真实价格时为 true
  const priceMasked = ref(false)

  // 加载产品详情（每次按当前路由 id 请求，切换产品时不会沿用旧 id）
  const fetchProductDetail = async () => {
    const productId = String(route.params.id || '')
    try {
      const res = await get<ProductDetailData>(`/products/${productId}`)
      if (res.data) {
        const p = res.data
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
      }
    } catch (error) {
      logger.error('获取产品详情失败:', error)
      // M10：下架/草稿产品由后端返回「该产品已下架」，直接展示后端文案给访客友好提示
      showToast(getErrorMessage(error, '获取产品详情失败'))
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
  }
}
