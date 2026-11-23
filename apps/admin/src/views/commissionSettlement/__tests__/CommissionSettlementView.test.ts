/**
 * 佣金核销页移动端适配：卡片渲染、操作收拢、报表折叠、分页布局。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

const state = vi.hoisted(() => ({ mobile: false }))

vi.mock('@promo/shared/composables/useIsMobile', () => ({
  useIsMobile: () => ({ isMobile: ref(state.mobile) }),
}))

vi.mock('../api', () => ({
  cancelPrepay: vi.fn(),
  downloadCommissionVoucher: vi.fn(),
  fetchPrepayRefunds: vi.fn(),
  fetchSettlementDetail: vi.fn(),
  fetchSettlementReport: vi.fn(),
  fetchSettlements: vi.fn(),
  markSettlementPaid: vi.fn(),
  offsetSettlement: vi.fn(),
  registerPrepayRefund: vi.fn(),
  reverseSettlement: vi.fn(),
  restorePrepay: vi.fn(),
  saveBlob: vi.fn(),
  uploadSettlementVoucher: vi.fn(),
}))

vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBox: { prompt: vi.fn(), confirm: vi.fn() },
}))

import { fetchPrepayRefunds, fetchSettlementReport, fetchSettlements } from '../api'
import CommissionSettlementView from '../CommissionSettlementView.vue'

const makeRow = (overrides: Record<string, unknown> = {}) => ({
  settlementId: 'cs_1',
  orderId: 'o_1795348616',
  settleStage: 'prepay',
  amountCents: 720,
  status: 'pending',
  productNameSnapshot: '推广产品 A',
  payeeNameSnapshot: '张三',
  payeePhoneSnapshot: '13800138000',
  payeeAccountSnapshot: '6222020202020202',
  orderStatus: 'approved',
  orderCompletedAt: '2026-11-18 10:00:00',
  createdAt: '2026-11-18 09:30:00',
  paidAt: '',
  paidByName: '',
  voucherCount: 0,
  ...overrides,
})

const makeRefund = (overrides: Record<string, unknown> = {}) => ({
  id: 'prt_1',
  orderId: 'o_1795348616',
  settlementId: 'cs_1',
  amountCents: 720,
  status: 'pending',
  reason: '资料不符合要求，审核驳回',
  source: 'review_reject',
  refundId: '',
  refundNo: '',
  handledBy: '',
  handledAt: '',
  createdBy: 'admin',
  createdAt: '2026-11-18 09:30:00',
  payeeName: '张三',
  payeePhone: '13800138000',
  payeeAccount: '6222020202020202',
  productName: '推广产品 A',
  ...overrides,
})

const makeReport = () => ({
  summary: {
    settlementCount: 4,
    totalAmountCents: 3420,
    paidAmountCents: 1980,
    pendingAmountCents: 1440,
    canceledAmountCents: 0,
    reversedAmountCents: 0,
    offsetAmountCents: 0,
    netPaidAmountCents: 1980,
  },
  byStage: [
    {
      stage: 'prepay',
      settlementCount: 4,
      totalAmountCents: 3420,
      paidAmountCents: 1980,
      pendingAmountCents: 1440,
      canceledAmountCents: 0,
      reversedAmountCents: 0,
      offsetAmountCents: 0,
      netPaidAmountCents: 1980,
    },
    {
      stage: 'tail',
      settlementCount: 0,
      totalAmountCents: 0,
      paidAmountCents: 0,
      pendingAmountCents: 0,
      canceledAmountCents: 0,
      reversedAmountCents: 0,
      offsetAmountCents: 0,
      netPaidAmountCents: 0,
    },
  ],
  refunds: { count: 0, amountCents: 0 },
})

const ElTagStub = defineComponent({
  name: 'ElTag',
  props: { type: String, size: String },
  setup(_, { slots }) {
    return () => h('span', { class: 'el-tag-stub' }, slots.default?.())
  },
})

const ElButtonStub = defineComponent({
  name: 'ElButton',
  props: { type: String, plain: Boolean, link: Boolean, loading: Boolean },
  emits: ['click'],
  setup(_, { slots, emit }) {
    return () => h('button', { onClick: () => emit('click') }, slots.default?.())
  },
})

const ElCardStub = defineComponent({
  name: 'ElCard',
  setup(_, { slots }) {
    return () => h('div', { class: 'el-card-stub' }, slots.default?.())
  },
})

const ElTableStub = defineComponent({
  name: 'ElTable',
  props: { data: { type: Array, default: () => [] } },
  setup: () => () => h('div', { class: 'el-table-stub' }),
})

const ElTableColumnStub = defineComponent({
  name: 'ElTableColumn',
  props: { label: String },
  setup: () => () => h('div'),
})

const ElPaginationStub = defineComponent({
  name: 'ElPagination',
  props: { total: Number, layout: String, pageSize: Number, currentPage: Number },
  setup: () => () => h('div', { class: 'el-pagination-stub' }),
})

const ElEmptyStub = defineComponent({
  name: 'ElEmpty',
  props: { description: String },
  setup(props) {
    return () => h('div', { class: 'el-empty-stub' }, props.description)
  },
})

const ElDropdownStub = defineComponent({
  name: 'ElDropdown',
  emits: ['command'],
  setup(_, { slots }) {
    return () => h('div', { class: 'el-dropdown-stub' }, [slots.default?.(), slots.dropdown?.()])
  },
})

const ElDropdownMenuStub = defineComponent({
  name: 'ElDropdownMenu',
  setup(_, { slots }) {
    return () => h('div', { class: 'el-dropdown-menu-stub' }, slots.default?.())
  },
})

const ElDropdownItemStub = defineComponent({
  name: 'ElDropdownItem',
  props: { command: String },
  setup(_, { slots }) {
    return () => h('div', { class: 'el-dropdown-item-stub' }, slots.default?.())
  },
})

const ElDialogStub = defineComponent({
  name: 'ElDialog',
  props: { modelValue: Boolean, title: String, width: String },
  setup(_, { slots }) {
    return () => h('div', { class: 'el-dialog-stub' }, [slots.default?.(), slots.footer?.()])
  },
})

const ElDrawerStub = defineComponent({
  name: 'ElDrawer',
  props: { modelValue: Boolean, title: String, size: String },
  setup(_, { slots }) {
    return () => h('div', { class: 'el-drawer-stub' }, slots.default?.())
  },
})

const MobileFilterDrawerStub = defineComponent({
  name: 'MobileFilterDrawer',
  emits: ['confirm', 'reset'],
  setup(_, { slots, expose }) {
    expose({ open: vi.fn(), close: vi.fn() })
    return () => h('div', { class: 'mobile-filter-drawer-stub' }, slots.default?.())
  },
})

const PassThroughStub = (name: string) =>
  defineComponent({
    name,
    props: { modelValue: { type: [String, Array, Object, Boolean], default: '' }, label: String, title: String },
    emits: ['update:modelValue', 'change'],
    setup(_, { slots }) {
      return () => h('div', { class: `stub-${name}` }, slots.default?.())
    },
  })

const mountView = () =>
  mount(CommissionSettlementView, {
    global: {
      stubs: {
        ElCard: ElCardStub,
        ElTable: ElTableStub,
        ElTableColumn: ElTableColumnStub,
        ElTag: ElTagStub,
        ElButton: ElButtonStub,
        ElEmpty: ElEmptyStub,
        ElPagination: ElPaginationStub,
        ElDropdown: ElDropdownStub,
        ElDropdownMenu: ElDropdownMenuStub,
        ElDropdownItem: ElDropdownItemStub,
        ElDialog: ElDialogStub,
        ElDrawer: ElDrawerStub,
        ElDescriptions: PassThroughStub('ElDescriptions'),
        ElDescriptionsItem: PassThroughStub('ElDescriptionsItem'),
        ElForm: PassThroughStub('ElForm'),
        ElFormItem: PassThroughStub('ElFormItem'),
        ElAlert: PassThroughStub('ElAlert'),
        ElSelect: PassThroughStub('ElSelect'),
        ElOption: PassThroughStub('ElOption'),
        ElInput: PassThroughStub('ElInput'),
        ElDatePicker: PassThroughStub('ElDatePicker'),
        ElTimeline: PassThroughStub('ElTimeline'),
        ElTimelineItem: PassThroughStub('ElTimelineItem'),
        MobileFilterDrawer: MobileFilterDrawerStub,
      },
      directives: { loading: () => undefined },
    },
  })

describe('CommissionSettlementView 移动端适配', () => {
  beforeEach(() => {
    state.mobile = false
    vi.mocked(fetchSettlements).mockResolvedValue({
      list: [
        makeRow(),
        makeRow({ settlementId: 'cs_2', orderId: 'o_paid', status: 'paid', paidAt: '2026-11-20 15:20:30', paidByName: '财务' }),
        makeRow({ settlementId: 'cs_3', orderId: 'o_canceled', status: 'canceled' }),
      ],
      total: 3,
      page: 1,
      pageSize: 20,
    } as never)
    vi.mocked(fetchSettlementReport).mockResolvedValue(makeReport() as never)
    vi.mocked(fetchPrepayRefunds).mockResolvedValue({
      list: [makeRefund(), makeRefund({ id: 'prt_2', status: 'refunded', refundNo: 'RF001', handledAt: '2026-11-19 10:00:00', handledBy: '财务' })],
      total: 2,
      page: 1,
      pageSize: 20,
    } as never)
  })

  it('移动端用卡片替代表格，并格式化时间', async () => {
    state.mobile = true
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.el-table-stub').exists()).toBe(false)
    const flowList = wrapper.findAll('.mobile-card-list')[0]
    const cards = flowList.findAll('.settlement-card')
    expect(cards).toHaveLength(3)
    expect(cards[0].text()).toContain('o_1795348616')
    expect(cards[0].text()).toContain('¥7.20')
    expect(cards[0].text()).toContain('生成 2026-11-18 09:30')
    expect(cards[0].text()).not.toContain('09:30:00')
  })

  it('卡片操作按状态收进「更多」，不再平铺所有按钮', async () => {
    state.mobile = true
    const wrapper = mountView()
    await flushPromises()

    const cards = wrapper.findAll('.mobile-card-list')[0].findAll('.settlement-card')
    expect(cards[0].findAll('.el-dropdown-item-stub').map((item) => item.text())).toEqual([
      '标记已打款',
      '人工抵扣',
      '作废',
    ])
    expect(cards[1].findAll('.el-dropdown-item-stub').map((item) => item.text())).toEqual(['退款冲正'])
    expect(cards[2].findAll('.el-dropdown-item-stub').map((item) => item.text())).toEqual(['恢复'])
  })

  it('移动端报表用阶段卡片，指标默认折叠', async () => {
    state.mobile = true
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.findAll('.stage-card')).toHaveLength(2)
    expect(wrapper.findAll('.stat-item')).toHaveLength(4)

    await wrapper.find('.stats-toggle').trigger('click')
    expect(wrapper.findAll('.stat-item')).toHaveLength(8)

    const firstStage = wrapper.findAll('.stage-card')[0]
    expect(firstStage.text()).toContain('¥34.20')
    await firstStage.find('.stage-toggle').trigger('click')
    expect(firstStage.find('.stage-extra').exists()).toBe(true)
  })

  it('移动端分页去掉页容量选择，筛选入口为抽屉', async () => {
    state.mobile = true
    const wrapper = mountView()
    await flushPromises()

    const paginations = wrapper.findAllComponents({ name: 'ElPagination' })
    expect(paginations.length).toBeGreaterThan(0)
    expect(paginations[0].props('layout')).toBe('total, prev, pager, next')
    expect(wrapper.find('.mobile-filter-drawer-stub').exists()).toBe(true)
    expect(wrapper.find('.mobile-filter-btn').exists()).toBe(true)
  })

  it('退款任务移动端卡片展示驳回原因与登记入口', async () => {
    state.mobile = true
    const wrapper = mountView()
    await flushPromises()

    const refundList = wrapper.findAll('.mobile-card-list')[1]
    const cards = refundList.findAll('.settlement-card')
    expect(cards).toHaveLength(2)
    expect(cards[0].text()).toContain('资料不符合要求')
    expect(cards[0].text()).toContain('登记退款')
    expect(cards[1].text()).toContain('已核销')
  })

  it('桌面端保留表格与页容量选择', async () => {
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.el-table-stub').exists()).toBe(true)
    expect(wrapper.findAll('.settlement-card')).toHaveLength(0)
    const paginations = wrapper.findAllComponents({ name: 'ElPagination' })
    expect(paginations[0].props('layout')).toContain('sizes')
  })
})
