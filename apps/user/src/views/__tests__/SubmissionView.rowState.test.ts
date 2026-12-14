/**
 * 交单中心待交单列表行右侧回归测试：
 * 原「废弃」按钮改为跟随左侧勾选状态的说明文字，选中显示「已选中」、排除显示「已排除」，
 * 且不再出现废弃入口（废弃能力保留在佣金页 → 待审核 → 左滑删除）。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import SubmissionView from '../SubmissionView.vue'
import { get } from '@promo/shared/utils/request'
import { resetSubmissionSummary } from '../../composables/useSubmissionSummary'

enableAutoUnmount(afterEach)

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))

const mockGet = vi.mocked(get)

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

const mountView = async () => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { unsubmitted: 1, pendingReceipt: 0, received: 0 },
      })
    }
    return Promise.resolve({ code: 0, message: 'ok', data: { list: [pendingOrder], total: 1 } })
  })

  const wrapper = mount(SubmissionView, {
    global: {
      stubs: {
        UsageGuideButton: true,
        CategoryList: CategoryListStub,
        'van-pull-refresh': PassthroughStub,
        'van-popup': VanPopupStub,
        'van-calendar': VanCalendarStub,
        'van-icon': true,
        'van-button': true,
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
