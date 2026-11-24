/**
 * HomeView 单元测试：产品列表加载失败必须呈现可重试的错误态，而不是「没有更多了」空态
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import HomeView from '../HomeView.vue'
import { get, put } from '@promo/shared/utils/request'
import { resetPriceVisibility } from '../../composables/usePriceVisibility'

enableAutoUnmount(afterEach)

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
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

const mountHome = () =>
  mount(HomeView, {
    global: {
      stubs: {
        ProductCard: true,
        CategoryList: true,
        'van-list': VanListStub,
        'van-pull-refresh': PassthroughStub,
        'van-search': true,
        'van-button': VanButtonStub,
      },
    },
  })

const mockGet = vi.mocked(get)
const mockPut = vi.mocked(put)

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  // 可见性状态是模块级的，逐用例复位，避免上一个用例的偏好值串到下一个
  resetPriceVisibility()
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
    expect(message.message).toContain('员工自己也看不到自己的佣金金额')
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

  it('员工子账户继承主账户隐藏态但不显示开关', async () => {
    localStorage.setItem('employee_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
    mockProducts([{ id: 'p1', title: '产品1', price: 99 }], 1, { priceHidden: true, canToggle: false })

    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.price-toggle').exists()).toBe(false)
    expect(wrapper.find('.price-toggle-hint').exists()).toBe(false)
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
