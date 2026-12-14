/**
 * 交单中心桌面端行内操作测试：
 * - 宽屏 + 精细指针（鼠标/触控板）时，明细行内直接出现与左滑一致的按钮，组头不带任何操作；
 * - 行内「提交资金号 / 删除」走与左滑完全相同的状态机、二次确认与接口；
 * - 非桌面指针（移动端 / 触屏平板）不渲染行内操作，仍只有左滑菜单。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import SubmissionView from '../SubmissionView.vue'
import { del, get, post } from '@promo/shared/utils/request'
import { resetSubmissionSummary } from '../../composables/useSubmissionSummary'

enableAutoUnmount(afterEach)

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)
const mockDel = vi.mocked(del)

// 记录 jsdom 原始状态：测试结束还原，避免影响其它用例
const originalMatchMedia = window.matchMedia

/** 模拟浏览器 matchMedia：true=宽屏 + 鼠标，false=移动端/触屏 */
const setDesktopPointer = (matches: boolean): void => {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia
}

const CategoryListStub = defineComponent({
  name: 'CategoryList',
  emits: ['select'],
  template: `
    <div>
      <button class="select-unsubmitted" @click="$emit('select', 'unsubmitted')">待交单</button>
      <button class="select-pending" @click="$emit('select', 'pendingReceipt')">待收单</button>
      <button class="select-received" @click="$emit('select', 'received')">已收单</button>
    </div>
  `,
})

const PassthroughStub = defineComponent({
  template: '<div><slot /></div>',
})

const VanPopupStub = defineComponent({
  name: 'VanPopup',
  props: { show: { type: Boolean, default: false } },
  emits: ['update:show'],
  template: '<div v-if="show" class="popup-stub"><slot /></div>',
})

const VanCalendarStub = defineComponent({
  name: 'VanCalendar',
  props: { show: { type: Boolean, default: false }, title: { type: String, default: '' } },
  emits: ['update:show', 'confirm'],
  template: '<div v-if="show" class="calendar-stub"><slot /></div>',
})

// 同时渲染默认插槽与操作区插槽，便于对照左滑菜单仍在 DOM 中
const VanSwipeCellStub = defineComponent({
  setup(_, { slots }) {
    return () => h('div', [slots.default?.(), h('div', { class: 'right-slot' }, slots.right?.())])
  },
})

const VanButtonStub = defineComponent({
  props: { text: { type: String, default: '' } },
  setup(props, { slots }) {
    return () => h('button', { class: 'btn-stub' }, slots.default?.() ?? props.text)
  },
})

const VanTagStub = defineComponent({
  setup(_, { slots }) {
    return () => h('span', { class: 'tag-stub' }, slots.default?.())
  },
})

const pendingOrder = {
  id: 'o_1',
  productId: 'p_1',
  userId: 'u_1',
  productName: '测试产品',
  optionLabel: '选项A',
  userName: '张三',
  userPhone: '13800000000',
  productPrice: 100,
  status: 'pending',
  createdAt: '2026-12-14 10:00:00',
  submittedAt: '2026-12-14 11:00:00',
  isCompoundCode: false,
  remark: '',
}

const mountView = async (order: Record<string, unknown> = pendingOrder) => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { unsubmitted: 1, pendingReceipt: 1, received: 1 },
      })
    }
    return Promise.resolve({ code: 0, message: 'ok', data: { list: [order], total: 1 } })
  })

  const wrapper = mount(SubmissionView, {
    global: {
      stubs: {
        UsageGuideButton: true,
        CategoryList: CategoryListStub,
        'van-pull-refresh': PassthroughStub,
        'van-swipe-cell': VanSwipeCellStub,
        'van-popup': VanPopupStub,
        'van-calendar': VanCalendarStub,
        'van-icon': true,
        'van-button': VanButtonStub,
        'van-field': true,
        'van-tag': VanTagStub,
        'van-empty': true,
        'van-loading': true,
        'van-pagination': true,
        'van-search': true,
      },
    },
  })
  await flushPromises()
  await wrapper.find('.group-header').trigger('click')
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  localStorage.setItem('user_info', JSON.stringify({ id: 'u_1' }))
  resetSubmissionSummary()
})

afterEach(() => {
  if (originalMatchMedia) {
    window.matchMedia = originalMatchMedia
  } else {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia
  }
})

describe('SubmissionView 桌面端行内操作', () => {
  it('宽屏鼠标环境：非复合码明细行内出现「提交资金号 / 删除」，组头不带操作', async () => {
    setDesktopPointer(true)
    const wrapper = await mountView()

    const inline = wrapper.find('.detail-row .row-actions-desktop')
    expect(inline.exists()).toBe(true)
    expect(inline.text()).toContain('提交资金号')
    expect(inline.text()).toContain('删除')
    expect(inline.text()).not.toContain('券商备注')

    // 组头不放操作
    expect(wrapper.find('.group-header .row-actions-desktop').exists()).toBe(false)
    expect(wrapper.find('.group-header .btn-stub').exists()).toBe(false)
  })

  it('宽屏鼠标环境：复合码明细行内出现「券商备注 / 提交资金号 / 删除」', async () => {
    setDesktopPointer(true)
    const wrapper = await mountView({ ...pendingOrder, isCompoundCode: true })

    const inline = wrapper.find('.detail-row .row-actions-desktop')
    expect(inline.text()).toContain('券商备注')
    expect(inline.text()).toContain('提交资金号')
    expect(inline.text()).toContain('删除')
  })

  it('点击行内「提交资金号」就地展开输入框，提交调用同一接口', async () => {
    setDesktopPointer(true)
    mockPost.mockResolvedValue({ code: 0, message: 'ok', data: {} } as never)
    const wrapper = await mountView()

    const fundButton = wrapper
      .findAll('.detail-row .row-actions-desktop .btn-stub')
      .find(button => button.text() === '提交资金号')
    expect(fundButton).toBeTruthy()
    await fundButton!.trigger('click')
    await flushPromises()

    const input = wrapper.find('.detail-row .row-actions-desktop .inline-input')
    expect(input.exists()).toBe(true)

    await input.setValue('F123456')
    await wrapper.find('.detail-row .row-actions-desktop .inline-action .btn-stub').trigger('click')
    await flushPromises()

    expect(mockPost).toHaveBeenCalledWith('/user/orders/fund-account', {
      userId: 'u_1',
      orderId: 'o_1',
      fundAccount: 'F123456',
    })
    // 保存成功后回到按钮集合，行内不再停留在输入态
    expect(wrapper.find('.detail-row .row-actions-desktop .inline-input').exists()).toBe(false)
  })

  it('点击行内「删除」走同一套二次确认，确认后调用删除接口', async () => {
    setDesktopPointer(true)
    mockDel.mockResolvedValue({ code: 0, message: 'ok', data: {} } as never)
    const wrapper = await mountView()

    const deleteButton = wrapper
      .findAll('.detail-row .row-actions-desktop .btn-stub')
      .find(button => button.text() === '删除')
    await deleteButton!.trigger('click')
    await flushPromises()

    const confirmButton = wrapper
      .findAll('.detail-row .row-actions-desktop .btn-stub')
      .find(button => button.text() === '确认删除')
    expect(confirmButton).toBeTruthy()
    await confirmButton!.trigger('click')
    await flushPromises()

    expect(mockDel).toHaveBeenCalledWith('/user/orders/o_1', { userId: 'u_1' })
  })

  it('待收单明细行内只有「提交资金号」，撤回按钮保持常显', async () => {
    setDesktopPointer(true)
    const wrapper = await mountView()

    await wrapper.find('.select-pending').trigger('click')
    await flushPromises()
    await wrapper.find('.group-header').trigger('click')
    await flushPromises()

    const inline = wrapper.find('.receipt-row .row-actions-desktop')
    expect(inline.text()).toContain('提交资金号')
    expect(inline.text()).not.toContain('券商备注')
    expect(inline.text()).not.toContain('删除')
    expect(wrapper.find('.receipt-row .receipt-side .btn-stub').text()).toBe('撤回')
  })

  it('移动端（无 matchMedia 命中）不渲染行内操作，仅保留左滑菜单', async () => {
    setDesktopPointer(false)
    const wrapper = await mountView({ ...pendingOrder, isCompoundCode: true })

    expect(wrapper.find('.row-actions-desktop').exists()).toBe(false)
    // 左滑菜单仍在，操作集合不受影响
    const actions = wrapper.find('.detail-swipe .right-slot')
    expect(actions.text()).toContain('券商备注')
    expect(actions.text()).toContain('提交资金号')
    expect(actions.text()).toContain('删除')
  })

  it('已收单为只读：桌面行内与左滑菜单都不再出现会被状态拦截的入口', async () => {
    setDesktopPointer(true)
    const wrapper = await mountView({ ...pendingOrder, status: 'completed', received: true })

    await wrapper.find('.select-received').trigger('click')
    await flushPromises()

    expect(wrapper.find('.order-card').exists()).toBe(true)
    expect(wrapper.find('.order-card .row-actions-desktop').exists()).toBe(false)
    expect(wrapper.find('.order-card .btn-stub').exists()).toBe(false)
    // 左滑操作区也不再渲染任何按钮
    expect(wrapper.find('.receipt-swipe .right-slot').text()).toBe('')
  })

  it('未提供 matchMedia 时按移动端处理，不抛错也不渲染行内操作', async () => {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia
    const wrapper = await mountView()

    expect(wrapper.find('.row-actions-desktop').exists()).toBe(false)
    expect(wrapper.find('.detail-swipe .right-slot').text()).toContain('提交资金号')
  })
})
