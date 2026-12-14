/**
 * 交单中心待交单列表行回归测试：
 * - 行右侧显示跟随勾选状态说明文字（已选中 / 已排除），不再有废弃入口；
 * - 每行左滑菜单固定为「券商备注 / 提交资金号 / 删除」；
 * - 复合码未填券商备注时，一键交单提示并可选择去微信群交单（自动排除）。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import SubmissionView from '../SubmissionView.vue'
import { get } from '@promo/shared/utils/request'
import { showConfirmDialog } from 'vant'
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
const mockConfirm = vi.mocked(showConfirmDialog)

const CategoryListStub = defineComponent({
  name: 'CategoryList',
  emits: ['select'],
  template: `
    <div>
      <button class="select-unsubmitted" @click="$emit('select', 'unsubmitted')">待交单</button>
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

// 同时渲染默认插槽与操作区插槽，便于断言左滑菜单项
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
  isCompoundCode: false,
  remark: '',
}

const mountView = async (order: Record<string, unknown> = pendingOrder) => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { unsubmitted: 1, pendingReceipt: 0, received: 0 },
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
        'van-tag': true,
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
  resetSubmissionSummary()
})

describe('SubmissionView 待交单列表行状态', () => {
  it('移除「废弃」按钮，右侧显示「已选中」状态文字', async () => {
    const wrapper = await mountView()

    expect(wrapper.find('.discard-btn').exists()).toBe(false)
    expect(wrapper.find('.detail-row').text()).not.toContain('废弃')
    expect(wrapper.find('.detail-row .detail-state').text()).toBe('已选中')
    expect(wrapper.find('.detail-row .detail-state').classes()).not.toContain('excluded')
  })

  it('点击左侧勾选排除后，右侧状态切换为「已排除」', async () => {
    const wrapper = await mountView()

    await wrapper.find('.detail-row .exclude-toggle').trigger('click')
    await flushPromises()

    expect(wrapper.find('.detail-row .detail-state').text()).toBe('已排除')
    expect(wrapper.find('.detail-row .detail-state').classes()).toContain('excluded')

    // 再次点击恢复选中：状态文字同步回到「已选中」
    await wrapper.find('.detail-row .exclude-toggle').trigger('click')
    await flushPromises()
    expect(wrapper.find('.detail-row .detail-state').text()).toBe('已选中')
  })

  it('分组默认「姓名+手机号」，切换产品后保留已排除状态', async () => {
    const wrapper = await mountView()

    await wrapper.find('.detail-row .exclude-toggle').trigger('click')
    await flushPromises()
    expect(wrapper.find('.detail-row .detail-state').text()).toBe('已排除')

    const groupButtons = () => wrapper.findAll('.groupby-inner .filter-chips button')
    expect(groupButtons()).toHaveLength(2)
    expect(groupButtons()[0].text()).toBe('姓名+手机号')
    expect(groupButtons()[0].classes()).toContain('active')

    await groupButtons()[1].trigger('click')
    await flushPromises()

    expect(groupButtons()[1].classes()).toContain('active')
    expect(groupButtons()[0].classes()).not.toContain('active')

    // 产品维度的展开状态独立：重新展开后，之前的排除状态仍在
    await wrapper.find('.group-header').trigger('click')
    await flushPromises()
    expect(wrapper.find('.detail-row .detail-state').text()).toBe('已排除')
  })

  it('按姓名+手机号分组时，组内每行显示产品名称与选项', async () => {
    const wrapper = await mountView()

    const row = wrapper.find('.detail-row')
    expect(row.find('.detail-product').text()).toBe('测试产品 · 选项A')
    expect(row.text()).toContain('张三')
    expect(row.text()).toContain('已选中')
  })

  it('切换到产品分组后，行内不再重复展示产品名称', async () => {
    const wrapper = await mountView()

    await wrapper.findAll('.groupby-inner .filter-chips button')[1].trigger('click')
    await flushPromises()
    await wrapper.find('.group-header').trigger('click')
    await flushPromises()

    expect(wrapper.find('.group-header .group-product').text()).toBe('测试产品')
    expect(wrapper.find('.detail-row .detail-product').exists()).toBe(false)
  })
})

describe('SubmissionView 左滑菜单与券商备注提醒', () => {
  it('待交单行左滑菜单固定为券商备注/提交资金号/删除', async () => {
    const wrapper = await mountView()

    const actions = wrapper.find('.detail-swipe .right-slot')
    expect(actions.text()).toContain('券商备注')
    expect(actions.text()).toContain('提交资金号')
    expect(actions.text()).toContain('删除')
  })

  it('复合码未填备注时一键交单提示左滑填写，取消后保持已选中并标红', async () => {
    const wrapper = await mountView({ ...pendingOrder, isCompoundCode: true })
    mockConfirm.mockRejectedValue(new Error('cancel') as never)

    await wrapper.find('.submit-bar .btn-stub').trigger('click')
    await flushPromises()

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: '1 单未填券商备注，请左滑填写',
        confirmButtonText: '去微信交单群交单',
      })
    )
    expect(wrapper.find('.detail-swipe .needs-remark').exists()).toBe(true)
    expect(wrapper.find('.detail-row .detail-state').text()).toBe('已选中')
  })

  it('选择去微信交单群交单后，未填备注的单切换为已排除且红框消失', async () => {
    const wrapper = await mountView({ ...pendingOrder, isCompoundCode: true })
    mockConfirm.mockResolvedValue(undefined as never)

    await wrapper.find('.submit-bar .btn-stub').trigger('click')
    await flushPromises()

    expect(wrapper.find('.detail-row .detail-state').text()).toBe('已排除')
    expect(wrapper.find('.detail-swipe .needs-remark').exists()).toBe(false)
  })
})
