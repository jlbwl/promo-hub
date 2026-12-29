/**
 * useProductDetail 单元测试：详情加载与字段回填、分享模式判定、分享二维码
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useProductDetail } from '../useProductDetail'
import { del, get, post } from '@promo/shared/utils/request'
import { showToast } from 'vant'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { CartItem, Product } from '@promo/shared/types'

// useUser 按登录态返回身份 id，用可变状态驱动（vi.mock 工厂被提升，需 vi.hoisted）
// qrcode 的 toDataURL 有回调重载，用显式签名的 mock 避免 vi.mocked 落到 void 重载
const { state, toDataURL } = vi.hoisted(() => ({
  state: { userId: '' },
  toDataURL: vi.fn<(text: string, options?: { width: number; margin: number }) => Promise<string>>(),
}))

vi.mock('@promo/shared/utils/request', () => ({ get: vi.fn(), post: vi.fn(), del: vi.fn() }))
vi.mock('vant', () => ({ showToast: vi.fn() }))
vi.mock('qrcode', () => ({ default: { toDataURL } }))
vi.mock('@/composables/useLocalStorage', () => ({
  useUser: () => ({ getUserId: () => state.userId }),
}))

// route 由视图注入，测试用最小结构构造（composable 只读 params.id 与 query.share）
const makeRoute = (query: Record<string, string> = {}): RouteLocationNormalizedLoaded =>
  ({ params: { id: 'p_1' }, query }) as unknown as RouteLocationNormalizedLoaded

const fullDetail: Product & { sales?: number } = {
  id: 'p_1',
  title: '产品A',
  description: '详情描述',
  coverImage: 'https://x/cover.png',
  images: ['https://x/1.png', 'https://x/2.png'],
  price: 99.5,
  stock: 5,
  sales: 10,
  category: 'test',
  status: 'published',
  options: [{ label: 'A套餐' }, { label: 'B套餐' }],
  requireName: true,
  requirePhone: true,
  createdAt: '2026-01-01 00:00:00',
}

beforeEach(() => {
  vi.clearAllMocks()
  state.userId = ''
  document.title = ''
  localStorage.clear()
})

describe('fetchProductDetail 成功路径', () => {
  it('回填产品数据并默认选中第一个选项', async () => {
    vi.mocked(get).mockResolvedValue({ code: 0, message: 'ok', data: fullDetail })
    const detail = useProductDetail(makeRoute())

    await detail.fetchProductDetail()

    expect(get).toHaveBeenCalledWith('/products/p_1')
    expect(detail.product.title).toBe('产品A')
    expect(detail.product.price).toBe('99.5')
    expect(detail.product.stock).toBe(5)
    expect(detail.product.sales).toBe('10')
    expect(detail.product.images).toEqual(['https://x/1.png', 'https://x/2.png'])
    expect(detail.product.description).toBe('详情描述')
    expect(detail.product.options).toEqual([{ label: 'A套餐' }, { label: 'B套餐' }])
    expect(detail.selectedOption.value).toBe(0)
    expect(document.title).toBe('产品A')
  })

  it('无 images 时回退 coverImage，无选项时 selectedOption 为 -1，缺失字段取默认值', async () => {
    vi.mocked(get).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        ...fullDetail,
        title: '产品B',
        images: undefined,
        options: undefined,
        stock: undefined,
        sales: undefined,
      },
    })
    const detail = useProductDetail(makeRoute())

    await detail.fetchProductDetail()

    expect(detail.product.images).toEqual(['https://x/cover.png'])
    expect(detail.product.options).toEqual([])
    expect(detail.product.stock).toBe(-1)
    expect(detail.product.sales).toBe('0')
    expect(detail.product.price).toBe('99.5')
    expect(detail.selectedOption.value).toBe(-1)
  })

  it('res.data 为空时保持默认值不报错', async () => {
    vi.mocked(get).mockResolvedValue({
      code: 1,
      message: 'fail',
      data: null as unknown as Product,
    })
    const detail = useProductDetail(makeRoute())

    await detail.fetchProductDetail()

    expect(detail.product.title).toBe('')
    expect(detail.product.price).toBe('0')
    expect(detail.selectedOption.value).toBe(-1)
    expect(showToast).not.toHaveBeenCalled()
  })

  it('路由 id 变化后按新 id 重新请求，不沿用旧产品', async () => {
    const route = makeRoute()
    vi.mocked(get).mockResolvedValueOnce({ code: 0, message: 'ok', data: fullDetail })
    const detail = useProductDetail(route)

    await detail.fetchProductDetail()
    expect(get).toHaveBeenLastCalledWith('/products/p_1')

    // 同一路由组件内切换到另一个产品
    ;(route.params as { id: string }).id = 'p_2'
    vi.mocked(get).mockResolvedValueOnce({
      code: 0,
      message: 'ok',
      data: { ...fullDetail, id: 'p_2', title: '产品C' },
    })
    await detail.fetchProductDetail()

    expect(get).toHaveBeenLastCalledWith('/products/p_2')
    expect(detail.product.id).toBe('p_2')
    expect(detail.product.title).toBe('产品C')
  })
})

describe('fetchProductDetail 失败路径', () => {
  it('请求失败时优先展示后端错误文案且不向外抛未捕获错误', async () => {
    vi.mocked(get).mockRejectedValue(new Error('该产品已下架'))
    const detail = useProductDetail(makeRoute())

    await expect(detail.fetchProductDetail()).resolves.toBeUndefined()

    expect(showToast).toHaveBeenCalledWith('该产品已下架')
    expect(detail.product.title).toBe('')
  })

  it('无错误信息时回退到默认提示文案', async () => {
    vi.mocked(get).mockRejectedValue(undefined)
    const detail = useProductDetail(makeRoute())

    await expect(detail.fetchProductDetail()).resolves.toBeUndefined()

    expect(showToast).toHaveBeenCalledWith('获取产品详情失败')
  })
})

describe('initDetail 分享模式判定', () => {
  it('query.share=true 时进入分享模式并触发详情加载', () => {
    const detail = useProductDetail(makeRoute({ share: 'true' }))

    detail.initDetail()

    expect(detail.isShareMode.value).toBe(true)
    expect(get).toHaveBeenCalledWith('/products/p_1')
  })

  it('无 share 参数时为普通模式', () => {
    const detail = useProductDetail(makeRoute())

    detail.initDetail()

    expect(detail.isShareMode.value).toBe(false)
    expect(get).toHaveBeenCalledTimes(1)
  })
})

describe('handleShare 分享二维码', () => {
  it('登录态携带 sharerId 生成二维码并展示弹窗', async () => {
    state.userId = 'u_1'
    toDataURL.mockResolvedValue('data:image/png;base64,QR')
    const detail = useProductDetail(makeRoute())

    await detail.handleShare()

    expect(detail.shareVisible.value).toBe(true)
    const expectedUrl = `${window.location.origin}/api/share/product/p_1?sharerId=u_1`
    expect(toDataURL).toHaveBeenCalledWith(expectedUrl, { width: 300, margin: 2 })
    expect(detail.shareQrCode.value).toBe('data:image/png;base64,QR')
  })

  it('未登录时落地页链接不带 sharerId', async () => {
    toDataURL.mockResolvedValue('data:image/png;base64,QR')
    const detail = useProductDetail(makeRoute())

    await detail.handleShare()

    const calledUrl = toDataURL.mock.calls[0]?.[0] ?? ''
    expect(calledUrl).toBe(`${window.location.origin}/api/share/product/p_1`)
    expect(detail.shareQrCode.value).toBe('data:image/png;base64,QR')
  })

  it('二维码生成失败时提示且不留旧码', async () => {
    toDataURL.mockRejectedValue(new Error('qr fail'))
    const detail = useProductDetail(makeRoute())

    await expect(detail.handleShare()).resolves.toBeUndefined()

    expect(detail.shareVisible.value).toBe(true)
    expect(detail.shareQrCode.value).toBe('')
    expect(showToast).toHaveBeenCalledWith('生成分享二维码失败')
  })
})

describe('收藏状态与切换', () => {
  const buildCartItem = (overrides: Partial<CartItem> = {}): CartItem => ({
    id: 'c_1',
    userId: 'u_1',
    productId: 'p_1',
    productName: '产品A',
    productPrice: 99.5,
    coverImage: '',
    addedAt: '2026-01-01 00:00:00',
    ...overrides,
  })

  /** 直接给定产品与收藏列表，只验证收藏逻辑本身（不经过详情接口） */
  const setupFavorites = async (cart: CartItem[]) => {
    vi.mocked(get).mockResolvedValue({ code: 0, message: 'ok', data: cart })
    const detail = useProductDetail(makeRoute())
    detail.product.id = 'p_1'
    detail.product.status = 'published'
    await detail.loadFavoriteStatus()
    return detail
  }

  it('详情加载完成后自动以 GET /cart 同步收藏态', async () => {
    state.userId = 'u_1'
    vi.mocked(get)
      .mockResolvedValueOnce({ code: 0, message: 'ok', data: fullDetail })
      .mockResolvedValueOnce({ code: 0, message: 'ok', data: [buildCartItem()] })
    const detail = useProductDetail(makeRoute())

    await detail.fetchProductDetail()

    await vi.waitFor(() => expect(detail.inCart.value).toBe(true))
    expect(get).toHaveBeenLastCalledWith('/cart', { userId: 'u_1' })
  })

  it('访客不同步收藏态，只请求产品详情', async () => {
    vi.mocked(get).mockResolvedValue({ code: 0, message: 'ok', data: fullDetail })
    const detail = useProductDetail(makeRoute())

    await detail.fetchProductDetail()
    await Promise.resolve()

    expect(get).toHaveBeenCalledTimes(1)
    expect(detail.inCart.value).toBe(false)
  })

  it('收藏时先乐观更新，成功后保留状态并提示', async () => {
    state.userId = 'u_1'
    const detail = await setupFavorites([])
    vi.mocked(post).mockResolvedValue({ code: 0, message: 'ok', data: { id: 'c_2' } })

    const pending = detail.toggleFavorite()
    // 乐观更新：不等接口返回，图标立即变为已收藏
    expect(detail.inCart.value).toBe(true)
    expect(detail.favoritePending.value).toBe(true)

    await expect(pending).resolves.toBe(true)
    expect(post).toHaveBeenCalledWith('/cart', expect.objectContaining({
      userId: 'u_1',
      productId: 'p_1',
    }))
    expect(detail.inCart.value).toBe(true)
    expect(detail.favoritePending.value).toBe(false)
    expect(showToast).toHaveBeenCalledWith('已收藏')
  })

  it('收藏失败时回滚为未收藏并展示后端文案', async () => {
    state.userId = 'u_1'
    const detail = await setupFavorites([])
    vi.mocked(post).mockRejectedValue(new Error('该产品已下架'))

    await expect(detail.toggleFavorite()).resolves.toBe(false)

    expect(detail.inCart.value).toBe(false)
    expect(detail.favoritePending.value).toBe(false)
    expect(showToast).toHaveBeenCalledWith('该产品已下架')
  })

  it('取消收藏凭条目 id 调用 DELETE /cart/:id，成功后乐观状态保留', async () => {
    state.userId = 'u_1'
    const detail = await setupFavorites([buildCartItem()])
    vi.mocked(del).mockResolvedValue({ code: 0, message: 'ok', data: null })

    const pending = detail.toggleFavorite()
    expect(detail.inCart.value).toBe(false)

    await expect(pending).resolves.toBe(true)
    expect(del).toHaveBeenCalledWith('/cart/c_1')
    expect(detail.inCart.value).toBe(false)
    expect(showToast).toHaveBeenCalledWith('已取消收藏')
  })

  it('条目 id 缺失时先同步一次收藏列表再删除，避免删错', async () => {
    state.userId = 'u_1'
    const detail = await setupFavorites([])
    // 模拟旧会话：界面认为已收藏，但本地没有条目 id
    detail.inCart.value = true
    vi.mocked(get).mockResolvedValue({ code: 0, message: 'ok', data: [buildCartItem()] })
    vi.mocked(del).mockResolvedValue({ code: 0, message: 'ok', data: null })

    await expect(detail.toggleFavorite()).resolves.toBe(true)

    expect(del).toHaveBeenCalledWith('/cart/c_1')
    expect(detail.inCart.value).toBe(false)
  })

  it('取消收藏失败时回滚为已收藏', async () => {
    state.userId = 'u_1'
    const detail = await setupFavorites([buildCartItem()])
    vi.mocked(del).mockRejectedValue(new Error('网络错误'))

    await expect(detail.toggleFavorite()).resolves.toBe(false)

    expect(detail.inCart.value).toBe(true)
    expect(showToast).toHaveBeenCalledWith('网络错误')
  })

  it('未登录或产品不可售时不发请求', async () => {
    state.userId = ''
    const detail = await setupFavorites([])
    await expect(detail.toggleFavorite()).resolves.toBe(false)

    state.userId = 'u_1'
    detail.product.status = 'offline'
    expect(detail.favoriteAvailable.value).toBe(false)
    await expect(detail.toggleFavorite()).resolves.toBe(false)

    expect(post).not.toHaveBeenCalled()
    expect(del).not.toHaveBeenCalled()
  })
})
