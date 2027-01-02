/**
 * OrderQueue 组件测试：队列渲染与编号、前 3 折叠、完成 / 移出、长按进入排序与拖拽重排。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import OrderQueue from '../OrderQueue.vue'
import { del, get, patch, put } from '@promo/shared/utils/request'
import type { OrderQueueItem } from '@promo/shared/types'

// 轻点卡片进详情走路由：用例断言 push 的目标
const routerPush = vi.hoisted(() => vi.fn())

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPush }),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
}))

// van-icon 用轻量 stub，避免依赖 Vant 组件注册
const VanIconStub = defineComponent({
  name: 'VanIcon',
  props: { name: { type: String, default: '' } },
  template: '<i class="van-icon-stub" />',
})

enableAutoUnmount(afterEach)

const mockGet = vi.mocked(get)
const mockPut = vi.mocked(put)
const mockPatch = vi.mocked(patch)
const mockDel = vi.mocked(del)

const item = (productId: string, overrides: Partial<OrderQueueItem> = {}): OrderQueueItem => ({
  id: `q_${productId}`,
  productId,
  sortOrder: 0,
  status: 'pending',
  product: {
    id: productId,
    title: `产品-${productId}`,
    coverImage: '',
    price: 88,
    prepayRatio: null,
  },
  productStatus: 'published',
  ...overrides,
})

const login = () => {
  localStorage.setItem('user_token', 't')
  localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
}

const mountQueue = (props: Record<string, unknown> = {}) =>
  mount(OrderQueue, {
    props,
    global: { stubs: { 'van-icon': VanIconStub } },
  })

const indexTexts = (wrapper: VueWrapper) =>
  wrapper.findAll('.queue-card__index').map((node) => node.text())

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [] })
  mockPatch.mockResolvedValue({ code: 0, message: 'ok', data: null })
  mockDel.mockResolvedValue({ code: 0, message: 'ok', data: null })
  mockPut.mockResolvedValue({ code: 0, message: 'ok', data: null })
})

describe('队列渲染', () => {
  it('访客不请求接口，也不渲染排单区', async () => {
    const wrapper = mountQueue()
    await flushPromises()

    expect(wrapper.find('.my-queue').exists()).toBe(false)
    expect(mockGet).not.toHaveBeenCalled()
  })

  it('空队列展示引导文案', async () => {
    login()
    const wrapper = mountQueue()
    await flushPromises()

    expect(mockGet).toHaveBeenCalledWith('/queue')
    expect(wrapper.find('.my-queue__fallback').text()).toContain('还没有排单')
  })

  it('按接口顺序编号 ①②③，第 1 个突出展示', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [item('p1'), item('p2'), item('p3')],
    })
    const wrapper = mountQueue()
    await flushPromises()

    expect(indexTexts(wrapper)).toEqual(['①', '②', '③'])
    expect(wrapper.findAll('.queue-card')[0].classes()).toContain('is-first')
    expect(wrapper.findAll('.queue-card')[1].classes()).not.toContain('is-first')
  })

  it('默认只显示前 3 个，超过折叠，可展开与收起', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [item('p1'), item('p2'), item('p3'), item('p4'), item('p5')],
    })
    const wrapper = mountQueue()
    await flushPromises()

    expect(wrapper.findAll('.queue-card')).toHaveLength(3)
    const more = wrapper.find('.my-queue__more')
    expect(more.text()).toBe('展开全部 5 件')

    await more.trigger('click')
    expect(wrapper.findAll('.queue-card')).toHaveLength(5)

    await wrapper.find('.my-queue__more').trigger('click')
    expect(wrapper.findAll('.queue-card')).toHaveLength(3)
  })

  it('隐藏价格时不下发真实价格', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [item('p1')] })
    const wrapper = mountQueue({ maskPrice: true })
    await flushPromises()

    expect(wrapper.find('.queue-card__meta').text()).toBe('价格已隐藏')
  })

  it('产品不可用（已删除 / 不可见）时给出占位，完成按钮禁用、仍可移出', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [item('p1', { product: null, productStatus: '' })],
    })
    const wrapper = mountQueue()
    await flushPromises()

    expect(wrapper.find('.queue-card__name').text()).toBe('产品不可用')
    expect(wrapper.find('.queue-card__meta').text()).toContain('已删除或不再对您开放')
    expect(wrapper.find('.queue-btn--done').attributes('disabled')).toBeDefined()
    expect(wrapper.find('.queue-btn--remove').exists()).toBe(true)
  })

  it('已下架（团队可见）标记已下架，不跳详情但可完成', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [item('p1', { productStatus: 'offline' })],
    })
    const wrapper = mountQueue()
    await flushPromises()

    expect(wrapper.find('.queue-card__meta').text()).toBe('已下架')
    expect(wrapper.find('.queue-btn--done').attributes('disabled')).toBeUndefined()
  })

  it('队列位次通过 change 事件下发给页面（供产品卡片显示序号）', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [item('p1'), item('p2')],
    })
    const wrapper = mountQueue()
    await flushPromises()

    const events = wrapper.emitted('change') as Array<[Record<string, number>]>
    expect(events[events.length - 1][0]).toEqual({ p1: 1, p2: 2 })
  })
})

describe('轻点进入详情', () => {
  /** 长按第 1 张卡片进入排序模式（长按判定用假定时器，进入后立刻恢复真实定时器） */
  const enterSorting = async (wrapper: VueWrapper) => {
    vi.useFakeTimers()
    await wrapper.findAll('.queue-card')[0].trigger('pointerdown', { clientX: 0, clientY: 0 })
    vi.advanceTimersByTime(500)
    vi.useRealTimers()
    await flushPromises()
  }

  it('轻点待做卡片进入产品详情页', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [item('p1'), item('p2')] })
    const wrapper = mountQueue()
    await flushPromises()

    await wrapper.findAll('.queue-card')[1].trigger('click')

    expect(routerPush).toHaveBeenCalledWith('/product/p2')
  })

  it('回车键同样进入详情，卡片可聚焦', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [item('p1')] })
    const wrapper = mountQueue()
    await flushPromises()

    const card = wrapper.find('.queue-card')
    expect(card.attributes('tabindex')).toBe('0')
    expect(card.attributes('role')).toBe('button')

    await card.trigger('keydown', { key: 'Enter' })

    expect(routerPush).toHaveBeenCalledWith('/product/p1')
  })

  it('已下架条目不可跳详情，但仍可完成', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [item('p1', { productStatus: 'offline' })],
    })
    const wrapper = mountQueue()
    await flushPromises()

    const card = wrapper.find('.queue-card')
    expect(card.attributes('tabindex')).toBeUndefined()
    await card.trigger('click')

    expect(routerPush).not.toHaveBeenCalled()
    expect(card.find('.queue-btn--done').attributes('disabled')).toBeUndefined()
  })

  it('团队不可见条目不可跳详情，只能移出', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [item('p1', { product: null, productStatus: '' })],
    })
    const wrapper = mountQueue()
    await flushPromises()

    await wrapper.find('.queue-card').trigger('click')

    expect(routerPush).not.toHaveBeenCalled()
    expect(wrapper.find('.queue-btn--done').attributes('disabled')).toBeDefined()
    expect(wrapper.find('.queue-btn--remove').exists()).toBe(true)
  })

  it('已完成条目不可跳详情', async () => {
    login()
    // 接口只下发 pending，这里构造非待做条目守住「已完成不跳详情」的口径
    const doneItem = item('p1', { status: 'done' as unknown as 'pending' })
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [doneItem] })
    const wrapper = mountQueue()
    await flushPromises()

    await wrapper.find('.queue-card').trigger('click')

    expect(routerPush).not.toHaveBeenCalled()
  })

  it('排序模式下轻点卡片不跳详情', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [item('p1'), item('p2')] })
    const wrapper = mountQueue()
    await flushPromises()

    await enterSorting(wrapper)
    await wrapper.findAll('.queue-card')[1].trigger('click')

    expect(routerPush).not.toHaveBeenCalled()
  })

  it('拖拽过程中的位移不触发跳转', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [item('p1'), item('p2')] })
    const wrapper = mountQueue()
    await flushPromises()

    const card = wrapper.find('.queue-card')
    await card.trigger('pointerdown', { clientX: 0, clientY: 0 })
    await card.trigger('pointermove', { clientX: 0, clientY: 80 })
    await card.trigger('pointerup', { clientY: 80 })
    await card.trigger('click')
    await flushPromises()

    expect(routerPush).not.toHaveBeenCalled()
  })

  it('点完成 / 移出按钮不触发跳转', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [item('p1')] })
    const wrapper = mountQueue()
    await flushPromises()

    await wrapper.find('.queue-btn--done').trigger('click')
    await flushPromises()
    await wrapper.find('.queue-btn--remove').trigger('click')
    await flushPromises()

    expect(routerPush).not.toHaveBeenCalled()
  })
})

describe('完成 / 移出', () => {
  it('点完成调用 PATCH /queue/:id/done，成功后重新拉取队列', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [item('p1'), item('p2')] })
    const wrapper = mountQueue()
    await flushPromises()
    const callsBefore = mockGet.mock.calls.length

    await wrapper.findAll('.queue-btn--done')[0].trigger('click')
    await flushPromises()

    expect(mockPatch).toHaveBeenCalledWith('/queue/q_p1/done')
    expect(mockGet.mock.calls.length).toBeGreaterThan(callsBefore)
  })

  it('点移出调用 DELETE /queue/:id', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [item('p1')] })
    const wrapper = mountQueue()
    await flushPromises()

    await wrapper.find('.queue-btn--remove').trigger('click')
    await flushPromises()

    expect(mockDel).toHaveBeenCalledWith('/queue/q_p1')
  })

  it('接口失败时提示错误，不破坏已展示队列', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [item('p1')] })
    mockPatch.mockRejectedValue(new Error('network down'))
    const wrapper = mountQueue()
    await flushPromises()

    await wrapper.find('.queue-btn--done').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.queue-card')).toHaveLength(1)
  })
})

describe('长按排序与拖拽', () => {
  const originalRect = Element.prototype.getBoundingClientRect

  beforeEach(() => {
    // happy-dom 没有布局：给每行一个固定矩形，拖拽位次换算才是确定的
    Element.prototype.getBoundingClientRect = function getRect() {
      return { top: 0, left: 0, width: 100, height: 50, bottom: 50, right: 100, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    } as typeof Element.prototype.getBoundingClientRect
  })

  afterEach(() => {
    Element.prototype.getBoundingClientRect = originalRect
    vi.useRealTimers()
  })

  /** 长按第 1 张卡片进入排序模式（长按判定用假定时器，进入后立刻恢复真实定时器） */
  const enterSorting = async (wrapper: VueWrapper) => {
    vi.useFakeTimers()
    await wrapper.findAll('.queue-card')[0].trigger('pointerdown', { clientX: 0, clientY: 0 })
    vi.advanceTimersByTime(500)
    vi.useRealTimers()
    await flushPromises()
  }

  it('长按卡片进入排序模式：顶部出现「完成排序」，每行出现拖拽手柄', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [item('p1'), item('p2')] })
    const wrapper = mountQueue()
    await flushPromises()

    expect(wrapper.find('.queue-handle').exists()).toBe(false)

    await enterSorting(wrapper)

    expect(wrapper.find('.my-queue__sort-toggle').text()).toBe('完成排序')
    expect(wrapper.findAll('.queue-handle')).toHaveLength(2)

    await wrapper.find('.my-queue__sort-toggle').trigger('click')
    expect(wrapper.find('.queue-handle').exists()).toBe(false)
  })

  it('拖拽后按新顺序提交 reorder，并立即按新顺序编号', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [item('p1'), item('p2'), item('p3')],
    })
    const wrapper = mountQueue()
    await flushPromises()
    await enterSorting(wrapper)

    const handle = wrapper.findAll('.queue-handle')[0]
    await handle.trigger('pointerdown', { clientX: 0, clientY: 0, pointerId: 1 })
    await handle.trigger('pointermove', { clientY: 200 })
    await handle.trigger('pointerup', { clientY: 200 })
    await flushPromises()

    // 第 1 位拖到末尾：q_p1 → 最后
    expect(mockPut).toHaveBeenCalledWith('/queue/reorder', {
      ids: ['q_p2', 'q_p3', 'q_p1'],
    })
    expect(wrapper.findAll('.queue-card__name').map((node) => node.text())).toEqual([
      '产品-p2',
      '产品-p3',
      '产品-p1',
    ])
    expect(indexTexts(wrapper)).toEqual(['①', '②', '③'])
  })

  it('排序保存失败时按服务端最新顺序还原', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [item('p1'), item('p2')] })
    mockPut.mockRejectedValue(new Error('network down'))
    const wrapper = mountQueue()
    await flushPromises()
    await enterSorting(wrapper)

    const handle = wrapper.findAll('.queue-handle')[0]
    await handle.trigger('pointerdown', { clientX: 0, clientY: 0, pointerId: 1 })
    await handle.trigger('pointermove', { clientY: 200 })
    await handle.trigger('pointerup', { clientY: 200 })
    await flushPromises()

    expect(wrapper.findAll('.queue-card__name').map((node) => node.text())).toEqual([
      '产品-p1',
      '产品-p2',
    ])
  })
})
