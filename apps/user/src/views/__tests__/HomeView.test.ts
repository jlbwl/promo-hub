/**
 * HomeView 单元测试：产品列表加载失败必须呈现可重试的错误态，而不是「没有更多了」空态
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import HomeView from '../HomeView.vue'
import { get, post, del, put } from '@promo/shared/utils/request'
import { resetPriceVisibility } from '../../composables/usePriceVisibility'
import { openSearchPopup, resetHallSearch } from '../../composables/useHallSearch'

enableAutoUnmount(afterEach)

// 大厅的跳转与翻卡都经路由：用例需要断言 push/back/replace 与当前 query
const routerMock = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
}))

const routeMock = vi.hoisted(() => ({
  path: '/home',
  query: {} as Record<string, string>,
  fullPath: '/home/home',
}))

vi.mock('vue-router', () => ({
  useRouter: () => routerMock,
  useRoute: () => routeMock,
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  // 默认确认通过；取消场景由单个用例覆盖
  showConfirmDialog: vi.fn().mockResolvedValue(undefined),
}))

const VanListStub = defineComponent({
  name: 'VanList',
  props: {
    loading: { type: Boolean, default: false },
    finished: { type: Boolean, default: false },
    finishedText: { type: String, default: '' },
  },
  emits: ['load', 'update:loading'],
  mounted() {
    this.$emit('load')
  },
  template: `
    <div class="van-list-stub">
      <slot />
      <span class="finished-flag">{{ finished }}</span>
      <span class="finished-text">{{ finishedText }}</span>
    </div>
  `,
})

const PassthroughStub = defineComponent({
  template: '<div><slot /></div>',
})

const VanButtonStub = defineComponent({
  emits: ['click'],
  template: '<button class="van-button-stub" @click="$emit(\'click\')"><slot /></button>',
})

/** 可触发 select 的分类标签 stub，用于验证标签与列表的锚点联动 */
const CategoryListStub = defineComponent({
  name: 'CategoryList',
  props: {
    categories: { type: Array, default: () => [] },
    activeCategory: { type: String, default: '' },
  },
  emits: ['select', 'update:activeCategory'],
  template: '<div class="category-list-stub" />',
})

/** 聚焦搜索面板 stub：只关心大厅是否把打开态传给它 */
const SearchPanelStub = defineComponent({
  name: 'SearchPanel',
  props: {
    show: { type: Boolean, default: false },
    maskPrice: { type: Boolean, default: false },
    hidden: { type: Boolean, default: false },
  },
  emits: ['update:show', 'select-product'],
  template: '<div class="search-panel-stub" />',
})

/** 我的排单 stub：只关心大厅是否把价格可见性传下去、是否把位次回传给产品卡片 */
const queueLoadSpy = vi.fn(async () => true)

const OrderQueueStub = defineComponent({
  name: 'OrderQueue',
  props: {
    maskPrice: { type: Boolean, default: false },
  },
  emits: ['change'],
  setup(_props, { expose }) {
    expose({ load: queueLoadSpy })
    return () => null
  },
})

const mountHome = (stubOverrides: Record<string, unknown> = {}) =>
  mount(HomeView, {
    global: {
      stubs: {
        ProductCard: true,
        ProductCardFlip: true,
        CategoryList: true,
        SearchPanel: SearchPanelStub,
        OrderQueue: OrderQueueStub,
        'van-list': VanListStub,
        'van-pull-refresh': PassthroughStub,
        'van-search': true,
        'van-button': VanButtonStub,
        ...stubOverrides,
      },
    },
  })

const mockGet = vi.mocked(get)
const mockPut = vi.mocked(put)
const mockPost = vi.mocked(post)
const mockDel = vi.mocked(del)

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  // 可见性状态是模块级的，逐用例复位，避免上一个用例的偏好值串到下一个
  resetPriceVisibility()
  // 搜索面板同样是模块级开关，逐用例复位
  resetHallSearch()
  mockGet.mockImplementation((url: string) => {
    if (url === '/categories') {
      return Promise.resolve({ code: 0, message: 'ok', data: { list: [] } })
    }
    return Promise.reject(new Error('network down'))
  })
})

describe('价格可见性', () => {
  const mockProducts = (
    list: Array<Record<string, unknown>>,
    total = list.length,
    visibility: { priceHidden: boolean; canToggle: boolean } = { priceHidden: false, canToggle: true }
  ) => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/categories') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [] } })
      }
      if (url === '/products') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list, total } })
      }
      if (url === '/users/me/price-visibility') {
        return Promise.resolve({ code: 0, message: 'ok', data: visibility })
      }
      return Promise.reject(new Error('network down'))
    })
    mockPut.mockImplementation((_url: string, data: unknown) =>
      Promise.resolve({
        code: 0,
        message: 'ok',
        data: { priceHidden: (data as { hidden: boolean }).hidden, canToggle: true },
      })
    )
  }

  it('访客（服务端脱敏）显示「登录后查看价格」，不提供开关', async () => {
    mockProducts([{ id: 'p1', title: '产品1', price: null, priceMasked: true }], 1)

    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.list-count').text()).toBe('共 1 件')
    expect(wrapper.find('.price-toggle-hint').text()).toBe('登录后查看价格')
    expect(wrapper.find('.price-toggle').exists()).toBe(false)
    // 访客没有登录态，不该去打偏好接口
    expect(mockGet.mock.calls.flat()).not.toContain('/users/me/price-visibility')
  })

  it('主账户可切换隐藏/显示，切换写服务端而非本地', async () => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
    mockProducts([{ id: 'p1', title: '产品1', price: 99 }], 1)

    const wrapper = mountHome()
    await flushPromises()

    const toggle = wrapper.find('.price-toggle')
    expect(toggle.text()).toBe('隐藏价格')
    expect(toggle.attributes('aria-pressed')).toBe('false')

    await toggle.trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalledWith('/users/me/price-visibility', { hidden: true })
    expect(localStorage.getItem('user_hall_price_hidden')).toBeNull()
    expect(wrapper.find('.price-toggle').text()).toBe('显示价格')
    expect(wrapper.find('.price-toggle').attributes('aria-pressed')).toBe('true')
  })

  it('切换到隐藏前弹出确认，取消后不发请求且状态不变', async () => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
    mockProducts([{ id: 'p1', title: '产品1', price: 99 }], 1)
    const { showConfirmDialog } = await import('vant')
    vi.mocked(showConfirmDialog).mockRejectedValueOnce(new Error('cancel'))

    const wrapper = mountHome()
    await flushPromises()

    await wrapper.find('.price-toggle').trigger('click')
    await flushPromises()

    expect(showConfirmDialog).toHaveBeenCalledTimes(1)
    const message = vi.mocked(showConfirmDialog).mock.calls[0][0] as { message: string }
    expect(message.message).toContain('设置跟随账号，换设备登录状态一致')
    expect(mockPut).not.toHaveBeenCalled()
    expect(wrapper.find('.price-toggle').text()).toBe('隐藏价格')
  })

  it('重新进入页面按服务端返回值呈现隐藏态，不再依赖设备本地记忆', async () => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
    mockProducts([{ id: 'p1', title: '产品1', price: 99 }], 1, { priceHidden: true, canToggle: true })

    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.price-toggle').text()).toBe('显示价格')
    expect(wrapper.find('.price-toggle').attributes('aria-pressed')).toBe('true')
    expect(wrapper.findComponent({ name: 'ProductCard' }).props('maskPrice')).toBe(true)
  })

  it('访客不显示价格开关且价格保持遮挡', async () => {
    mockProducts([{ id: 'p1', title: '产品1', price: 99 }], 1)

    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.price-toggle').exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'ProductCard' }).props('maskPrice')).toBe(true)
  })

  it('偏好接口失败时保持遮挡且不出现开关（fail-closed）', async () => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
    mockProducts([{ id: 'p1', title: '产品1', price: 99 }], 1)
    mockGet.mockImplementation((url: string) => {
      if (url === '/categories') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [] } })
      }
      if (url === '/products') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [{ id: 'p1', title: '产品1', price: 99 }], total: 1 } })
      }
      return Promise.reject(new Error('network down'))
    })

    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.price-toggle').exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'ProductCard' }).props('maskPrice')).toBe(true)
  })

  it('切换失败时价格呈现与按钮状态都不变', async () => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
    mockProducts([{ id: 'p1', title: '产品1', price: 99 }], 1)
    mockPut.mockRejectedValueOnce(new Error('network down'))

    const wrapper = mountHome()
    await flushPromises()

    await wrapper.find('.price-toggle').trigger('click')
    await flushPromises()

    expect(wrapper.find('.price-toggle').text()).toBe('隐藏价格')
    expect(wrapper.find('.price-toggle').attributes('aria-pressed')).toBe('false')
    expect(wrapper.findComponent({ name: 'ProductCard' }).props('maskPrice')).toBe(false)
  })
})

describe('预付比例显隐', () => {
  const HALL = [{ id: 'p1', title: '预付产品', prepayRatio: 30, price: 99 }]

  /** 大厅 + 服务端偏好：两个开关各自独立的当前值 */
  const mockHall = (preferences: { priceHidden?: boolean; prepayHidden?: boolean } = {}) => {
    const server = { priceHidden: false, prepayHidden: false, ...preferences }
    mockGet.mockImplementation((url: string) => {
      if (url === '/categories') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [] } })
      }
      if (url === '/products') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: HALL, total: HALL.length } })
      }
      if (url === '/users/me/price-visibility') {
        return Promise.resolve({ code: 0, message: 'ok', data: { ...server, canToggle: true } })
      }
      return Promise.reject(new Error('network down'))
    })
    // 与真实后端一致：只改请求带上的字段，另一项按现值回显
    mockPut.mockImplementation((_url: string, data: unknown) => {
      const body = data as { hidden?: boolean; prepayHidden?: boolean }
      if (typeof body.hidden === 'boolean') server.priceHidden = body.hidden
      if (typeof body.prepayHidden === 'boolean') server.prepayHidden = body.prepayHidden
      return Promise.resolve({ code: 0, message: 'ok', data: { ...server, canToggle: true } })
    })
  }

  const login = () => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
  }

  const cardProps = (wrapper: VueWrapper) =>
    wrapper.findComponent({ name: 'ProductCard' }).props() as {
      maskPrice?: boolean
      maskPrepay?: boolean
    }

  beforeEach(() => {
    login()
  })

  it('默认显示预付：按钮文案为「隐藏预付」，卡片不隐藏预付', async () => {
    mockHall()
    const wrapper = mountHome()
    await flushPromises()

    const toggle = wrapper.find('.prepay-toggle')
    expect(toggle.text()).toBe('隐藏预付')
    expect(toggle.attributes('aria-pressed')).toBe('false')
    expect(cardProps(wrapper).maskPrepay).toBe(false)
  })

  it('切换后卡片隐藏预付，价格与其它信息不受影响', async () => {
    mockHall()
    const wrapper = mountHome()
    await flushPromises()

    await wrapper.find('.prepay-toggle').trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalledWith('/users/me/price-visibility', { prepayHidden: true })
    expect(wrapper.find('.prepay-toggle').text()).toBe('显示预付')
    expect(wrapper.find('.prepay-toggle').attributes('aria-pressed')).toBe('true')
    expect(cardProps(wrapper).maskPrepay).toBe(true)
    // 价格保持原样，不被预付开关连带隐藏
    expect(cardProps(wrapper).maskPrice).toBe(false)
    expect(wrapper.find('.list-count').text()).toBe('共 1 件')
  })

  it('重新进入页面按服务端返回值呈现预付隐藏态', async () => {
    mockHall({ prepayHidden: true })
    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.prepay-toggle').text()).toBe('显示预付')
    expect(wrapper.find('.prepay-toggle').attributes('aria-pressed')).toBe('true')
    expect(cardProps(wrapper).maskPrepay).toBe(true)
    expect(cardProps(wrapper).maskPrice).toBe(false)
  })

  it('与价格开关互不影响：各自只改自己的呈现', async () => {
    mockHall()
    const wrapper = mountHome()
    await flushPromises()

    await wrapper.find('.price-toggle').trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenLastCalledWith('/users/me/price-visibility', { hidden: true })
    expect(cardProps(wrapper).maskPrice).toBe(true)
    expect(cardProps(wrapper).maskPrepay).toBe(false)
    expect(wrapper.find('.prepay-toggle').text()).toBe('隐藏预付')

    await wrapper.find('.prepay-toggle').trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenLastCalledWith('/users/me/price-visibility', { prepayHidden: true })
    expect(cardProps(wrapper).maskPrice).toBe(true)
    expect(cardProps(wrapper).maskPrepay).toBe(true)
    expect(wrapper.find('.price-toggle').text()).toBe('显示价格')
  })

  it('预付切换失败时按钮与卡片呈现都不变', async () => {
    mockHall()
    mockPut.mockRejectedValueOnce(new Error('network down'))
    const wrapper = mountHome()
    await flushPromises()

    await wrapper.find('.prepay-toggle').trigger('click')
    await flushPromises()

    expect(wrapper.find('.prepay-toggle').text()).toBe('隐藏预付')
    expect(wrapper.find('.prepay-toggle').attributes('aria-pressed')).toBe('false')
    expect(cardProps(wrapper).maskPrepay).toBe(false)
  })

  it('访客不显示预付开关', async () => {
    localStorage.clear()
    mockHall()
    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.prepay-toggle').exists()).toBe(false)
    expect(cardProps(wrapper).maskPrepay).toBe(false)
  })
})

describe('产品列表加载失败', () => {
  it('失败时展示错误态与重试入口而非「没有更多了」', async () => {
    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.text()).toContain('产品加载失败')
    expect(wrapper.text()).toContain('重新加载')
    expect(wrapper.text()).not.toContain('没有更多了')
  })

  it('点击重试会重新发起列表请求', async () => {
    const wrapper = mountHome()
    await flushPromises()

    const productCallsBefore = mockGet.mock.calls.filter(([url]) => url === '/products').length
    await wrapper.find('.van-button-stub').trigger('click')
    await flushPromises()
    const productCallsAfter = mockGet.mock.calls.filter(([url]) => url === '/products').length

    expect(productCallsAfter).toBeGreaterThan(productCallsBefore)
  })

  it('total 恰为整页时不再多发一次空页请求', async () => {
    const pageSize = 10
    const makeList = (page: number) =>
      page <= 2
        ? Array.from({ length: pageSize }, (_, i) => ({ id: `p${page}-${i}`, title: `产品${page}-${i}` }))
        : []
    mockGet.mockImplementation((url: string, params?: { page?: number }) => {
      if (url === '/categories') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [] } })
      }
      const page = params?.page || 1
      return Promise.resolve({ code: 0, message: 'ok', data: { list: makeList(page), total: pageSize * 2 } })
    })

    const wrapper = mountHome()
    await flushPromises()

    // 手动触发第二页（模拟 Vant List 滚动到底）
    wrapper.findComponent({ name: 'VanList' }).vm.$emit('load')
    await flushPromises()

    const productPages = mockGet.mock.calls
      .filter(([url]) => url === '/products')
      .map(([, params]) => (params as { page?: number } | undefined)?.page)
    // 两页正好取完 total：请求到第 2 页为止，且列表进入 finished
    expect(productPages).toEqual([1, 2])
    expect(wrapper.find('.finished-flag').text()).toBe('true')
  })

  it('追加第 2 页失败时展示重试入口，且不进入 finished', async () => {
    const makeList = (page: number) =>
      Array.from({ length: 10 }, (_, i) => ({ id: `p${page}-${i}`, title: `产品${page}-${i}` }))
    mockGet.mockImplementation((url: string, params?: { page?: number }) => {
      if (url === '/categories') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [] } })
      }
      const page = params?.page || 1
      if (page === 1) {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: makeList(1), total: 20 } })
      }
      return Promise.reject(new Error('network down'))
    })

    const wrapper = mountHome()
    await flushPromises()

    wrapper.findComponent({ name: 'VanList' }).vm.$emit('load')
    await flushPromises()

    expect(wrapper.text()).toContain('加载失败')
    expect(wrapper.text()).toContain('点击重试')
    expect(wrapper.text()).not.toContain('没有更多了')
    expect(wrapper.find('.finished-flag').text()).toBe('false')
  })

  it('追加失败后 van-list 自动触发不会重复请求，点击重试可恢复同一页', async () => {
    const makeList = (page: number) =>
      Array.from({ length: 10 }, (_, i) => ({ id: `p${page}-${i}`, title: `产品${page}-${i}` }))
    let page2Attempts = 0
    mockGet.mockImplementation((url: string, params?: { page?: number }) => {
      if (url === '/categories') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [] } })
      }
      const page = params?.page || 1
      if (page === 1) {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: makeList(1), total: 20 } })
      }
      page2Attempts += 1
      if (page2Attempts === 1) {
        return Promise.reject(new Error('network down'))
      }
      return Promise.resolve({ code: 0, message: 'ok', data: { list: makeList(2), total: 20 } })
    })

    const wrapper = mountHome()
    await flushPromises()

    const vanList = wrapper.findComponent({ name: 'VanList' })
    vanList.vm.$emit('load')
    await flushPromises()
    expect(page2Attempts).toBe(1)

    // 错误态期间自动 load 被守卫拦下，不产生失败请求循环
    vanList.vm.$emit('load')
    await flushPromises()
    expect(page2Attempts).toBe(1)

    await wrapper.find('.list-error--more .van-button-stub').trigger('click')
    await flushPromises()

    expect(page2Attempts).toBe(2)
    expect(wrapper.find('.list-error--more').exists()).toBe(false)
    expect(wrapper.find('.finished-flag').text()).toBe('true')
  })
})

/**
 * 收藏状态与分页
 *
 * 大厅按每页 10 条分页，14 个上架产品会跨 2 页；收藏状态必须对每一页都对上服务端，
 * 否则第 11 条起会「图标是空心但服务端已收藏」，点击只会拿到「该产品已在购物车中」。
 */
describe('收藏状态', () => {
  const PAGE_SIZE = 10
  const TOTAL = 14
  /** 第 1 页 p1..p10，第 2 页 p11..p14 */
  const pageList = (pageNo: number) => {
    const from = (pageNo - 1) * PAGE_SIZE + 1
    const to = Math.min(pageNo * PAGE_SIZE, TOTAL)
    return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => ({
      id: `p${from + i}`,
      title: `产品${from + i}`,
      price: 10,
    }))
  }

  /** 服务端购物车：productId → 购物车条目 id，与后端「同一产品只收藏一次」一致 */
  let serverCart: Map<string, string>
  let cartSeq = 0

  const seedFavorites = (...productIds: string[]) => {
    productIds.forEach((productId) => {
      cartSeq += 1
      serverCart.set(productId, `cart_${cartSeq}`)
    })
  }

  const card = (wrapper: VueWrapper, productId: string) => {
    const found = wrapper
      .findAllComponents({ name: 'ProductCard' })
      .find((c) => (c.props('product') as { id: string }).id === productId)
    if (!found) throw new Error(`未找到产品卡片 ${productId}`)
    return found
  }

  /** 点击收藏按钮（ProductCard 已 elm 成 stub，直接按组件契约触发 toggle-favorite） */
  const clickFavorite = async (wrapper: VueWrapper, productId: string) => {
    const target = card(wrapper, productId)
    target.vm.$emit('toggle-favorite', target.props('product'))
    await flushPromises()
  }

  const loadSecondPage = async (wrapper: VueWrapper) => {
    wrapper.findComponent({ name: 'VanList' }).vm.$emit('load')
    await flushPromises()
  }

  beforeEach(() => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
    serverCart = new Map()
    cartSeq = 0

    mockGet.mockImplementation((url: string, params?: { page?: number }) => {
      if (url === '/categories') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [] } })
      }
      if (url === '/users/me/price-visibility') {
        return Promise.resolve({ code: 0, message: 'ok', data: { priceHidden: false, canToggle: true } })
      }
      if (url === '/products') {
        const pageNo = params?.page || 1
        return Promise.resolve({ code: 0, message: 'ok', data: { list: pageList(pageNo), total: TOTAL } })
      }
      if (url === '/cart') {
        return Promise.resolve({
          code: 0,
          message: 'ok',
          data: [...serverCart.entries()].map(([productId, id]) => ({
            id,
            userId: 'u1',
            productId,
            productName: productId,
            productPrice: 10,
            coverImage: '',
            addedAt: '2026-01-01 00:00:00',
          })),
        })
      }
      return Promise.reject(new Error(`unexpected url ${url}`))
    })

    // 与真实后端一致：已收藏的产品再收藏返回「该产品已在购物车中」
    mockPost.mockImplementation((url: string, body?: unknown) => {
      if (url !== '/cart') return Promise.reject(new Error(`unexpected url ${url}`))
      const productId = String((body as { productId?: string } | undefined)?.productId || '')
      if (serverCart.has(productId)) {
        return Promise.reject(new Error('该产品已在购物车中'))
      }
      cartSeq += 1
      const id = `cart_${cartSeq}`
      serverCart.set(productId, id)
      return Promise.resolve({ code: 0, message: '添加成功', data: { id } })
    })

    mockDel.mockImplementation((url: string) => {
      const id = url.replace('/cart/', '')
      for (const [productId, cartId] of serverCart.entries()) {
        if (cartId === id) serverCart.delete(productId)
      }
      return Promise.resolve({ code: 0, message: '移除成功', data: null })
    })
  })

  it('第 2 页（第 11 条起）加载后即与服务端收藏状态对齐', async () => {
    // 用户此前已收藏过第 11～14 个产品（换设备/二次进入大厅的常见场景）
    seedFavorites('p11', 'p12', 'p13', 'p14')

    const wrapper = mountHome()
    await flushPromises()
    await loadSecondPage(wrapper)

    for (const productId of ['p11', 'p12', 'p13', 'p14']) {
      expect(card(wrapper, productId).props('product')).toMatchObject({ inCart: true })
    }
  })

  it('第 11 条及以后的每个产品都能独立收藏 / 取消收藏', async () => {
    const wrapper = mountHome()
    await flushPromises()
    await loadSecondPage(wrapper)

    const { showToast } = await import('vant')

    for (const productId of ['p11', 'p12', 'p13', 'p14']) {
      await clickFavorite(wrapper, productId)
      expect(card(wrapper, productId).props('product')).toMatchObject({ inCart: true })
      expect(serverCart.has(productId)).toBe(true)

      await clickFavorite(wrapper, productId)
      expect(card(wrapper, productId).props('product')).toMatchObject({ inCart: false })
      expect(serverCart.has(productId)).toBe(false)
    }

    // 全程不应出现「已在购物车中」这类失败提示
    const toastMessages = vi.mocked(showToast).mock.calls.map(([arg]) => String(arg))
    expect(toastMessages).not.toContain('该产品已在购物车中')
    expect(toastMessages.filter((m) => m === '已收藏')).toHaveLength(4)
    expect(toastMessages.filter((m) => m === '已取消收藏')).toHaveLength(4)
  })

  it('已收藏的第 11 条点击取消收藏时使用它自己的购物车条目 id', async () => {
    seedFavorites('p11', 'p12')
    const wrapper = mountHome()
    await flushPromises()
    await loadSecondPage(wrapper)

    const p11ItemId = serverCart.get('p11')
    await clickFavorite(wrapper, 'p11')

    expect(mockDel).toHaveBeenCalledWith(`/cart/${p11ItemId}`)
    expect(card(wrapper, 'p11').props('product')).toMatchObject({ inCart: false })
    // 其它收藏不受影响
    expect(card(wrapper, 'p12').props('product')).toMatchObject({ inCart: true })
    expect(serverCart.has('p12')).toBe(true)
  })
})

/**
 * 只看收藏：只过滤掉未收藏的产品，分组 / 锚点 / 分页逻辑保持不变，关闭即恢复
 */
describe('只看收藏', () => {
  const HALL = [
    { id: 'p1', title: '未收藏综合', category: 'v-comprehensive', categoryNameSnapshot: '综合', price: 10 },
    { id: 'p2', title: '已收藏综合', category: 'v-comprehensive', categoryNameSnapshot: '综合', price: 10 },
    { id: 'p3', title: '未收藏限三', category: 'v-limit3', categoryNameSnapshot: '限三', price: 10 },
  ]

  const mockHallWithFavorites = (favoriteProductIds: string[]) => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/categories') {
        return Promise.resolve({
          code: 0,
          message: 'ok',
          data: {
            list: [
              { id: 'c1', name: '综合', value: 'v-comprehensive' },
              { id: 'c2', name: '限三', value: 'v-limit3' },
            ],
          },
        })
      }
      if (url === '/users/me/price-visibility') {
        return Promise.resolve({ code: 0, message: 'ok', data: { priceHidden: false, canToggle: true } })
      }
      if (url === '/products') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: HALL, total: HALL.length } })
      }
      if (url === '/cart') {
        return Promise.resolve({
          code: 0,
          message: 'ok',
          data: favoriteProductIds.map((productId, index) => ({
            id: `cart_${index}`,
            userId: 'u1',
            productId,
            productName: productId,
            productPrice: 10,
            coverImage: '',
            addedAt: '2026-01-01 00:00:00',
          })),
        })
      }
      return Promise.reject(new Error(`unexpected url ${url}`))
    })
  }

  const login = () => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
  }

  const visibleProductIds = (wrapper: VueWrapper) =>
    wrapper.findAllComponents({ name: 'ProductCard' })
      .map((c) => (c.props('product') as { id: string }).id)

  beforeEach(() => {
    login()
  })

  it('开启后只展示已收藏的产品，关闭后恢复全部', async () => {
    mockHallWithFavorites(['p2'])
    const wrapper = mountHome()
    await flushPromises()

    const toggle = wrapper.find('.favorite-toggle')
    expect(toggle.text()).toBe('只看收藏')
    expect(toggle.attributes('aria-pressed')).toBe('false')

    await toggle.trigger('click')
    await flushPromises()

    expect(toggle.attributes('aria-pressed')).toBe('true')
    expect(visibleProductIds(wrapper)).toEqual(['p2'])
    expect(wrapper.find('.list-count').text()).toBe('共 1 件')

    await toggle.trigger('click')
    await flushPromises()

    expect(toggle.attributes('aria-pressed')).toBe('false')
    expect(visibleProductIds(wrapper)).toEqual(['p1', 'p2', 'p3'])
  })

  it('过滤后为空的分组沿用现有表现：不渲染该分组容器', async () => {
    mockHallWithFavorites(['p2'])
    const wrapper = mountHome()
    await flushPromises()

    await wrapper.find('.favorite-toggle').trigger('click')
    await flushPromises()

    expect(wrapper.find('#category-综合').exists()).toBe(true)
    expect(wrapper.find('#category-限三').exists()).toBe(false)
  })

  it('没有收藏时给出空态提示，可一键查看全部', async () => {
    mockHallWithFavorites([])
    const wrapper = mountHome()
    await flushPromises()

    await wrapper.find('.favorite-toggle').trigger('click')
    await flushPromises()

    expect(wrapper.find('.list-empty').text()).toContain('还没有收藏的产品')
    expect(visibleProductIds(wrapper)).toEqual([])

    await wrapper.find('.list-empty .van-button-stub').trigger('click')
    await flushPromises()

    expect(visibleProductIds(wrapper)).toEqual(['p1', 'p2', 'p3'])
  })

  it('未登录点击提示先登录，不进入空列表', async () => {
    localStorage.clear()
    mockHallWithFavorites([])
    const { showConfirmDialog } = await import('vant')
    const wrapper = mountHome()
    await flushPromises()

    await wrapper.find('.favorite-toggle').trigger('click')
    await flushPromises()

    expect(showConfirmDialog).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.favorite-toggle').attributes('aria-pressed')).toBe('false')
    expect(visibleProductIds(wrapper)).toEqual(['p1', 'p2', 'p3'])
  })
})

/**
 * 分类锚点联动：产品按分类分组渲染（分组容器即锚点），点击标签只滚动定位、不再筛选列表
 */
describe('分类锚点联动', () => {
  const mockHall = () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/categories') {
        return Promise.resolve({
          code: 0,
          message: 'ok',
          data: {
            list: [
              { id: 'c1', name: '综合', value: 'v-comprehensive' },
              { id: 'c2', name: '限三', value: 'v-limit3' },
            ],
          },
        })
      }
      if (url === '/products') {
        return Promise.resolve({
          code: 0,
          message: 'ok',
          data: {
            list: [
              { id: 'p1', title: '综合产品', category: 'v-comprehensive', categoryNameSnapshot: '综合' },
              { id: 'p2', title: '限三产品', category: 'v-limit3', categoryNameSnapshot: '限三' },
            ],
            total: 2,
          },
        })
      }
      return Promise.reject(new Error('network down'))
    })
  }

  const productIdsIn = (wrapper: VueWrapper, selector: string) => {
    const section = wrapper.find(selector)
    return wrapper
      .findAllComponents({ name: 'ProductCard' })
      .filter((c) => section.element.contains(c.element))
      .map((c) => (c.props('product') as { id: string }).id)
  }

  it('产品按分类分组渲染，分组容器带可定位的锚点 id', async () => {
    mockHall()
    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('#category-综合').exists()).toBe(true)
    expect(wrapper.find('#category-限三').exists()).toBe(true)
    expect(productIdsIn(wrapper, '#category-综合')).toEqual(['p1'])
    expect(productIdsIn(wrapper, '#category-限三')).toEqual(['p2'])
    // 「全部」是回到顶部的入口，不单独成组
    expect(wrapper.find('#category-全部').exists()).toBe(false)
  })

  it('首屏一次请求即取全同一分类的产品，分组不会被页边界切开', async () => {
    // 线上真实形态：17 件在售按创建时间倒序，「综合」2 件分别排在第 9、15 位，
    // 每页 10 条时第二件要等第 2 页才出现，首屏该组只剩 1 张卡
    const hall = Array.from({ length: 17 }, (_, index) => {
      const isComposite = index === 8 || index === 14
      return {
        id: `p${index + 1}`,
        title: `产品${index + 1}`,
        category: isComposite ? 'v-comprehensive' : 'v-limit3',
        categoryNameSnapshot: isComposite ? '综合' : '限三',
      }
    })

    mockGet.mockImplementation((url: string, params?: { page?: number; pageSize?: number }) => {
      if (url === '/categories') {
        return Promise.resolve({
          code: 0,
          message: 'ok',
          data: {
            list: [
              { id: 'c1', name: '综合', value: 'v-comprehensive' },
              { id: 'c2', name: '限三', value: 'v-limit3' },
            ],
          },
        })
      }
      if (url === '/products') {
        const page = params?.page || 1
        const size = params?.pageSize || 10
        return Promise.resolve({
          code: 0,
          message: 'ok',
          data: { list: hall.slice((page - 1) * size, page * size), total: hall.length },
        })
      }
      return Promise.reject(new Error('network down'))
    })

    const wrapper = mountHome()
    await flushPromises()

    // 首屏一次请求就够（pageSize 覆盖在售总量），「综合」2 张卡片同时渲染
    const productCalls = mockGet.mock.calls.filter(([url]) => url === '/products')
    expect(productCalls).toHaveLength(1)
    expect(productIdsIn(wrapper, '#category-综合')).toEqual(['p9', 'p15'])
  })

  it('点击已有产品的分类标签只做锚点定位，不再重新筛选请求', async () => {
    mockHall()
    const wrapper = mountHome({ CategoryList: CategoryListStub })
    await flushPromises()
    const productCallsBefore = mockGet.mock.calls.filter(([url]) => url === '/products').length

    wrapper.findComponent(CategoryListStub).vm.$emit('select', 'limit3')
    await flushPromises()

    expect(mockGet.mock.calls.filter(([url]) => url === '/products').length).toBe(productCallsBefore)
    expect(wrapper.findComponent(CategoryListStub).props('activeCategory')).toBe('limit3')
  })

  it('分类下没有产品时点击标签只给出提示，不报错', async () => {
    mockHall()
    const { showToast } = await import('vant')
    const wrapper = mountHome({ CategoryList: CategoryListStub })
    await flushPromises()

    wrapper.findComponent(CategoryListStub).vm.$emit('select', 'personal')
    await flushPromises()

    expect(showToast).toHaveBeenCalledWith('该分类暂无产品')
  })
})

/**
 * 聚焦搜索入口：大厅顶部不再内联搜索框，改为唤起悬浮搜索面板；
 * 顶部入口只在桌面端渲染，移动端统一由底栏中间的搜索 FAB 唤起同一面板
 */
describe('聚焦搜索入口', () => {
  const originalMatchMedia = window.matchMedia

  /** 模拟视口档位：与样式断点 min-width: 769px（@include desktop）同一口径 */
  const mockViewport = (desktop: boolean) => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: desktop,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia
  }

  afterEach(() => {
    window.matchMedia = originalMatchMedia
  })

  const mockHall = () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/categories') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [] } })
      }
      if (url === '/products') {
        return Promise.resolve({
          code: 0,
          message: 'ok',
          data: { list: [{ id: 'p1', title: '产品1', price: 10 }], total: 1 },
        })
      }
      return Promise.reject(new Error('network down'))
    })
  }

  it('桌面端点击顶部搜索入口打开搜索面板，面板初始为收起态', async () => {
    mockViewport(true)
    mockHall()
    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.mast-search-trigger').exists()).toBe(true)
    expect(wrapper.findComponent(SearchPanelStub).props('show')).toBe(false)

    await wrapper.find('.mast-search-trigger').trigger('click')

    expect(wrapper.findComponent(SearchPanelStub).props('show')).toBe(true)
  })

  it('桌面端面板关闭后回到大厅原页面，列表数据不变', async () => {
    mockViewport(true)
    mockHall()
    const wrapper = mountHome()
    await flushPromises()
    const productCalls = mockGet.mock.calls.filter(([url]) => url === '/products').length

    await wrapper.find('.mast-search-trigger').trigger('click')
    wrapper.findComponent(SearchPanelStub).vm.$emit('update:show', false)
    await flushPromises()

    expect(wrapper.findComponent(SearchPanelStub).props('show')).toBe(false)
    expect(wrapper.findAllComponents({ name: 'ProductCard' })).toHaveLength(1)
    expect(mockGet.mock.calls.filter(([url]) => url === '/products')).toHaveLength(productCalls)
  })

  it('移动端不渲染顶部搜索入口（不留可 Tab 聚焦的空入口），顶部仍保留使用说明入口', async () => {
    mockViewport(false)
    mockHall()
    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.mast-search-trigger').exists()).toBe(false)
    // 顶部区域不塌陷：使用说明入口仍在原位
    expect(wrapper.find('.usage-guide__btn').exists()).toBe(true)
    // 面板默认收起，由底栏 FAB 唤起同一个模块级开关
    expect(wrapper.findComponent(SearchPanelStub).props('show')).toBe(false)
  })

  it('无 matchMedia 的旧内核按移动端处理：不渲染顶部搜索入口也不报错', async () => {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia
    mockHall()
    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.mast-search-trigger').exists()).toBe(false)
    expect(wrapper.find('.usage-guide__btn').exists()).toBe(true)
  })
})

/**
 * 我的排单：大厅顶部由「我的收藏」轮播改为待做队列；收藏按钮与「只看收藏」不受影响
 */
describe('我的排单', () => {
  const HALL = [
    { id: 'p1', title: '产品1', price: 10 },
    { id: 'p2', title: '产品2', price: 10 },
  ]

  const login = () => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
  }

  const mockHall = () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/categories') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [] } })
      }
      if (url === '/products') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: HALL, total: HALL.length } })
      }
      if (url === '/users/me/price-visibility') {
        return Promise.resolve({ code: 0, message: 'ok', data: { priceHidden: false, canToggle: true } })
      }
      if (url === '/cart') {
        return Promise.resolve({ code: 0, message: 'ok', data: [] })
      }
      return Promise.reject(new Error(`unexpected url ${url}`))
    })
  }

  const card = (wrapper: VueWrapper, productId: string) => {
    const found = wrapper
      .findAllComponents({ name: 'ProductCard' })
      .find((c) => (c.props('product') as { id: string }).id === productId)
    if (!found) throw new Error(`未找到产品卡片 ${productId}`)
    return found
  }

  beforeEach(() => {
    login()
    mockHall()
    mockPost.mockResolvedValue({ code: 0, message: 'ok', data: { id: 'q1' } })
  })

  it('大厅顶部渲染我的排单，并透传价格可见性', async () => {
    const wrapper = mountHome()
    await flushPromises()

    const queue = wrapper.findComponent(OrderQueueStub)
    expect(queue.exists()).toBe(true)
    expect(queue.props('maskPrice')).toBe(false)
  })

  it('队列位次回传到产品卡片：已在排单的产品显示序号，其余不显示', async () => {
    const wrapper = mountHome()
    await flushPromises()

    wrapper.findComponent(OrderQueueStub).vm.$emit('change', { p2: 1 })
    await flushPromises()

    expect(card(wrapper, 'p2').props('queuePosition')).toBe(1)
    expect(card(wrapper, 'p1').props('queuePosition')).toBeUndefined()
  })

  it('点产品卡片的「排单」调用 POST /queue，只带 productId', async () => {
    const wrapper = mountHome()
    await flushPromises()

    const target = card(wrapper, 'p2')
    target.vm.$emit('add-to-queue', target.props('product'))
    await flushPromises()

    expect(mockPost).toHaveBeenCalledWith('/queue', { productId: 'p2' })
  })

  it('已在排单的产品再次点击只提示位次，不重复请求', async () => {
    const wrapper = mountHome()
    await flushPromises()
    const { showToast } = await import('vant')

    wrapper.findComponent(OrderQueueStub).vm.$emit('change', { p2: 1 })
    await flushPromises()

    const target = card(wrapper, 'p2')
    target.vm.$emit('add-to-queue', target.props('product'))
    await flushPromises()

    expect(mockPost).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('已在排单第 1 位')
  })

  it('加入排单成功后重新拉取队列一次', async () => {
    const wrapper = mountHome()
    await flushPromises()

    const target = card(wrapper, 'p1')
    target.vm.$emit('add-to-queue', target.props('product'))
    await flushPromises()

    expect(queueLoadSpy).toHaveBeenCalled()
  })
})

/**
 * 移动端翻卡：点击大厅卡片原地翻成产品详情背面，桌面端保持原有整页跳转
 */
describe('移动端翻卡', () => {
  const originalMatchMedia = window.matchMedia

  /** 与样式断点 min-width: 769px（@include desktop）同一口径 */
  const mockViewport = (desktop: boolean) => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: desktop,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia
  }

  const mockHall = () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/categories') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [] } })
      }
      if (url === '/products') {
        return Promise.resolve({
          code: 0,
          message: 'ok',
          data: {
            list: [
              { id: 'p1', title: '产品1', price: 10 },
              { id: 'p2', title: '产品2', price: 20 },
            ],
            total: 2,
          },
        })
      }
      return Promise.reject(new Error('network down'))
    })
  }

  const clickCard = async (wrapper: VueWrapper, productId: string) => {
    const card = wrapper
      .findAllComponents({ name: 'ProductCard' })
      .find((item) => (item.props('product') as { id: string }).id === productId)
    if (!card) throw new Error(`未找到产品卡片 ${productId}`)
    card.vm.$emit('click', card.props('product'))
    await flushPromises()
  }

  beforeEach(() => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
    delete routeMock.query.card
  })

  afterEach(() => {
    window.matchMedia = originalMatchMedia
    delete routeMock.query.card
  })

  it('移动端点击卡片原地翻卡：压入一条 card 参数记录，不做整页跳转', async () => {
    mockViewport(false)
    mockHall()
    const wrapper = mountHome()
    await flushPromises()

    await clickCard(wrapper, 'p1')

    expect(routerMock.push).toHaveBeenCalledWith({ path: '/home', query: { card: 'p1' } })
    expect(routerMock.push).not.toHaveBeenCalledWith('/product/p1')
    const flip = wrapper.findComponent({ name: 'ProductCardFlip' })
    expect(flip.exists()).toBe(true)
    expect((flip.props('product') as { id: string }).id).toBe('p1')
    // 被翻开的卡片隐藏，位置留给翻卡的正面克隆
    expect(wrapper.find('.is-flip-source').exists()).toBe(true)
  })

  it('翻回正面时消费掉翻卡记录，收起动画结束后卸载翻卡并恢复卡片', async () => {
    mockViewport(false)
    mockHall()
    const wrapper = mountHome()
    await flushPromises()
    await clickCard(wrapper, 'p1')

    // 模拟点击背面返回：此时 URL 上带着 card 参数
    routeMock.query.card = 'p1'
    wrapper.findComponent({ name: 'ProductCardFlip' }).vm.$emit('close')
    await flushPromises()

    // 站点内没有可后退记录：原地清理参数，避免返回键直接退出站点
    expect(routerMock.replace).toHaveBeenCalledWith({ path: '/home', query: {} })
    expect(routerMock.back).not.toHaveBeenCalled()
    expect(wrapper.findComponent({ name: 'ProductCardFlip' }).props('closing')).toBe(true)

    // 收起动画结束：卸载翻卡，大厅卡片回到原位置
    wrapper.findComponent({ name: 'ProductCardFlip' }).vm.$emit('closed')
    await flushPromises()
    expect(wrapper.findComponent({ name: 'ProductCardFlip' }).exists()).toBe(false)
    expect(wrapper.find('.is-flip-source').exists()).toBe(false)
  })

  it('移动端点搜索结果卡片：原地翻卡，搜索面板保持打开且只做让位隐藏', async () => {
    mockViewport(false)
    mockHall()
    const wrapper = mountHome()
    await flushPromises()

    openSearchPopup()
    await flushPromises()
    expect(wrapper.findComponent(SearchPanelStub).props('show')).toBe(true)

    wrapper.findComponent(SearchPanelStub).vm.$emit('select-product', {
      id: 'p1',
      product: { id: 'p1', title: '产品1', category: '', cover: '', price: 10, priceMasked: false },
      origin: { left: 20, top: 420, width: 350, height: 54 },
    })
    await flushPromises()

    // 不整页跳转：压入一条翻卡记录，位置沿用搜索结果卡片的矩形
    expect(routerMock.push).toHaveBeenCalledWith({ path: '/home', query: { card: 'p1' } })
    expect(routerMock.push).not.toHaveBeenCalledWith('/product/p1')
    const flip = wrapper.findComponent({ name: 'ProductCardFlip' })
    expect(flip.exists()).toBe(true)
    expect(flip.props('origin')).toEqual({ left: 20, top: 420, width: 350, height: 54 })
    // 面板让位：底衬不透明，避免翻到一半透出大厅
    expect(flip.props('opaqueBackdrop')).toBe(true)
    // 面板仍是打开状态，只是视觉隐藏；大厅卡片不参与隐藏
    expect(wrapper.findComponent(SearchPanelStub).props('show')).toBe(true)
    expect(wrapper.findComponent(SearchPanelStub).props('hidden')).toBe(true)
    expect(wrapper.find('.is-flip-source').exists()).toBe(false)

    // 翻回正面：面板原样恢复（仍打开、不再隐藏）
    routeMock.query.card = 'p1'
    flip.vm.$emit('close')
    await flushPromises()
    flip.vm.$emit('closed')
    await flushPromises()
    expect(wrapper.findComponent({ name: 'ProductCardFlip' }).exists()).toBe(false)
    expect(wrapper.findComponent(SearchPanelStub).props('show')).toBe(true)
    expect(wrapper.findComponent(SearchPanelStub).props('hidden')).toBe(false)
  })

  it('桌面端点搜索结果仍保持原行为：收起面板并整页进入详情', async () => {
    mockViewport(true)
    mockHall()
    const wrapper = mountHome()
    await flushPromises()
    openSearchPopup()
    await flushPromises()

    wrapper.findComponent(SearchPanelStub).vm.$emit('select-product', { id: 'p1' })
    await flushPromises()

    expect(routerMock.push).toHaveBeenCalledWith('/product/p1')
    expect(wrapper.findComponent(SearchPanelStub).props('show')).toBe(false)
    expect(wrapper.findComponent({ name: 'ProductCardFlip' }).exists()).toBe(false)
  })

  it('桌面端保持整页跳转详情页，不出现翻卡', async () => {
    mockViewport(true)
    mockHall()
    const wrapper = mountHome()
    await flushPromises()

    await clickCard(wrapper, 'p1')

    expect(routerMock.push).toHaveBeenCalledWith('/product/p1')
    expect(wrapper.findComponent({ name: 'ProductCardFlip' }).exists()).toBe(false)
  })

  it('访客点击卡片仍走登录引导，不翻卡也不跳详情', async () => {
    localStorage.clear()
    mockViewport(false)
    mockHall()
    const { showConfirmDialog } = await import('vant')
    const wrapper = mountHome()
    await flushPromises()

    await clickCard(wrapper, 'p1')

    expect(showConfirmDialog).toHaveBeenCalledTimes(1)
    // 引导登录（访客做单业绩归属登录者）：不进入详情、也不翻卡
    expect(routerMock.push).toHaveBeenCalledWith('/login')
    expect(routerMock.push).not.toHaveBeenCalledWith('/product/p1')
    expect(wrapper.findComponent({ name: 'ProductCardFlip' }).exists()).toBe(false)
  })
})

