/**
 * 交单中心「待收单」底部一键撤销按钮：
 * 有数据时可点并按数量二次确认，无数据时按钮置灰不可点。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import SubmissionView from '../SubmissionView.vue'
import { get, post } from '@promo/shared/utils/request'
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
const mockPost = vi.mocked(post)
const mockConfirm = vi.mocked(showConfirmDialog)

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

/** 每单一条待收单数据，便于断言按钮可点与数量 */
const pendingOrders = [
  {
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
    submitted: true,
    submittedAt: '2026-12-14 11:00:00',
  },
  {
    id: 'o_2',
    productId: 'p_1',
    userId: 'u_1',
    productName: '测试产品',
    optionLabel: '选项A',
    userName: '李四',
    userPhone: '13900000000',
    productPrice: 100,
    status: 'pending',
    createdAt: '2026-12-14 10:05:00',
    submitted: true,
    submittedAt: '2026-12-14 11:05:00',
  },
]

const mountView = async (orders: typeof pendingOrders) => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { unsubmitted: 0, pendingReceipt: orders.length, received: 0 },
      })
    }
    return Promise.resolve({ code: 0, message: 'ok', data: { list: orders, total: orders.length } })
  })

  const wrapper = mount(SubmissionView, {
    global: {
      stubs: {
        UsageGuideButton: true,
        CategoryList: CategoryListStub,
        'van-pull-refresh': PassthroughStub,
        'van-swipe-cell': VanSwipeCellStub,
        'van-calendar': true,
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
  await wrapper.find('.select-pending').trigger('click')
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  resetSubmissionSummary()
  mockConfirm.mockResolvedValue(undefined as never)
  mockPost.mockResolvedValue({
    code: 0,
    message: 'ok',
    data: { revoked: 0, skipped: 0, skippedReasons: [] },
  } as never)
})

describe('SubmissionView 待收单底部一键撤销', () => {
  it('有待收单数据时按钮可点，并展示待收单数量', async () => {
    const wrapper = await mountView(pendingOrders)

    const bar = wrapper.find('.revoke-bar')
    expect(bar.exists()).toBe(true)
    expect(bar.text()).toContain('待收单 2 单')
    expect(bar.find('.btn-stub').text()).toBe('一键撤销交单')
    expect(bar.find('.btn-stub').attributes('disabled')).toBeUndefined()
  })

  it('点击后弹出二次确认，确认框显示将被撤销的数量', async () => {
    const wrapper = await mountView(pendingOrders)

    await wrapper.find('.revoke-bar .btn-stub').trigger('click')
    await flushPromises()

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '一键撤销交单',
        message: expect.stringContaining('2 单'),
      })
    )
  })

  it('无数据时按钮置灰，仍显示当前位置便于确认', async () => {
    const wrapper = await mountView([])

    const bar = wrapper.find('.revoke-bar')
    expect(bar.exists()).toBe(true)
    expect(bar.text()).toContain('待收单 0 单')
    expect(bar.find('.btn-stub').attributes('disabled')).not.toBeUndefined()
  })
})
