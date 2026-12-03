import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

const state = vi.hoisted(() => ({ mobile: false }))

vi.mock('@promo/shared/composables/useIsMobile', () => ({
  useIsMobile: () => ({ isMobile: ref(state.mobile) }),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('../api', () => ({
  fetchBatches: vi.fn(),
  fetchReconciliation: vi.fn(),
  exportItemsCsv: vi.fn(),
  saveBlob: vi.fn(),
  fetchCommissionPaidBatches: vi.fn(),
  fetchCommissionPaidBatchItems: vi.fn(),
  exportCommissionPaidBatchCsv: vi.fn(),
  fetchPlatformReceipts: vi.fn(),
  fetchPlatformReceiptDetail: vi.fn(),
  createPlatformReceipt: vi.fn(),
  adjustPlatformReceiptAmount: vi.fn(),
  recalculatePlatformReceipt: vi.fn(),
  registerPlatformReceiptPayment: vi.fn(),
  reviewPlatformReceipt: vi.fn(),
  uploadPlatformReceiptVoucher: vi.fn(),
  exportPlatformReceiptsCsv: vi.fn(),
  downloadPlatformReceiptVoucher: vi.fn(),
  fetchPlatformLedger: vi.fn(),
  exportPlatformLedgerCsv: vi.fn(),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
}))

vi.mock('../utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils')>()
  return { ...actual, showSettlementError: vi.fn() }
})

vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { get } from '@promo/shared/utils/request'
import {
  exportCommissionPaidBatchCsv,
  exportPlatformLedgerCsv,
  exportPlatformReceiptsCsv,
  fetchBatches,
  fetchCommissionPaidBatches,
  fetchPlatformLedger,
  fetchPlatformReceipts,
  saveBlob,
} from '../api'
import SettlementAdminView from '../SettlementAdminView.vue'

const makeBatch = (overrides: Record<string, unknown> = {}) => ({
  id: 'b_1',
  batchNo: 'JY20261118001',
  managerId: 'm_1',
  managerNameSnapshot: '经理甲 / 团队A',
  status: 'funded',
  totalPayableCents: 123456,
  itemCount: 3,
  paidItemCount: 2,
  confirmedItemCount: 1,
  fundingAmountCents: 123456,
  fundingAccount: '6222',
  fundingVoucherNo: '',
  fundingRegisteredAt: null,
  fundingConfirmedAt: null,
  fundingReviewRemark: '',
  cancelReason: '',
  createdAt: '2026-11-18T01:30:00.000Z',
  completedAt: null,
  ...overrides,
})

const ElTableStub = defineComponent({
  name: 'ElTable',
  props: { data: { type: Array, default: () => [] } },
  setup(props, { slots }) {
    return () =>
      h('div', { class: 'el-table-stub' }, [
        h(
          'div',
          { class: 'el-table-rows-stub' },
          (props.data as Array<Record<string, unknown>>).map((row) =>
            h('div', { class: 'el-table-row-stub' }, String(row.batchNo ?? ''))
          )
        ),
        h('div', { class: 'el-table-columns-stub' }, slots.default?.()),
      ])
  },
})

const ElTableColumnStub = defineComponent({
  name: 'ElTableColumn',
  props: { label: { type: String, default: '' } },
  setup(props) {
    return () => h('div', { class: 'el-table-column-stub', 'data-label': props.label })
  },
})

const ElTagStub = defineComponent({
  name: 'ElTag',
  props: { type: String },
  setup(_, { slots }) {
    return () => h('span', { class: 'el-tag-stub' }, slots.default?.())
  },
})

const ElButtonStub = defineComponent({
  name: 'ElButton',
  props: { disabled: Boolean, loading: Boolean },
  emits: ['click'],
  setup(props, { emit, slots }) {
    return () => h('button', { disabled: props.disabled, onClick: () => emit('click') }, slots.default?.())
  },
})

const ElEmptyStub = defineComponent({
  name: 'ElEmpty',
  props: { description: { type: String, default: '' } },
  setup(props) {
    return () => h('div', { class: 'el-empty-stub' }, props.description)
  },
})

const simpleStub = (name: string, className: string) =>
  defineComponent({
    name,
    props: { modelValue: { type: [String, Array, Object], default: '' } },
    emits: ['update:modelValue', 'change'],
    setup(_, { slots }) {
      return () => h('div', { class: className }, slots.default?.())
    },
  })

const ElRadioGroupStub = defineComponent({
  name: 'ElRadioGroup',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue', 'change'],
  setup(_, { slots }) {
    return () => h('div', { class: 'el-radio-group-stub' }, slots.default?.())
  },
})

const ElRadioButtonStub = defineComponent({
  name: 'ElRadioButton',
  props: { label: { type: String, default: '' } },
  setup(props, { slots }) {
    return () => h('label', { 'data-label': props.label }, slots.default?.())
  },
})

const MobileFilterDrawerStub = defineComponent({
  name: 'MobileFilterDrawer',
  emits: ['confirm', 'reset'],
  setup(_, { slots, expose }) {
    expose({ open: () => undefined, close: () => undefined })
    return () => h('div', { class: 'mobile-filter-drawer-stub' }, slots.default?.())
  },
})

const LoadFailedStub = defineComponent({
  name: 'LoadFailed',
  props: { message: String, retrying: Boolean, compact: Boolean },
  emits: ['retry'],
  setup(props) {
    return () => h('div', { class: 'load-failed-stub' }, props.message)
  },
})

const mountView = async () => {
  const wrapper = mount(SettlementAdminView, {
    global: {
      stubs: {
        ElTable: ElTableStub,
        ElTableColumn: ElTableColumnStub,
        ElTag: ElTagStub,
        ElRadioGroup: ElRadioGroupStub,
        ElRadioButton: ElRadioButtonStub,
        ElButton: ElButtonStub,
        ElEmpty: ElEmptyStub,
        ElPagination: simpleStub('ElPagination', 'el-pagination-stub'),
        ElSelect: simpleStub('ElSelect', 'el-select-stub'),
        ElOption: simpleStub('ElOption', 'el-option-stub'),
        ElInput: simpleStub('ElInput', 'el-input-stub'),
        ElDatePicker: simpleStub('ElDatePicker', 'el-date-picker-stub'),
        ElForm: simpleStub('ElForm', 'el-form-stub'),
        ElFormItem: simpleStub('ElFormItem', 'el-form-item-stub'),
        ElDescriptions: simpleStub('ElDescriptions', 'el-descriptions-stub'),
        ElDescriptionsItem: simpleStub('ElDescriptionsItem', 'el-descriptions-item-stub'),
        ElDialog: defineComponent({
          name: 'ElDialog',
          props: { modelValue: Boolean },
          setup(props, { slots }) {
            return () =>
              props.modelValue
                ? h('div', { class: 'el-dialog-stub' }, slots.default?.())
                : null
          },
        }),
        MobileFilterDrawer: MobileFilterDrawerStub,
        LoadFailed: LoadFailedStub,
      },
      directives: {
        loading: { mounted: () => undefined },
      },
    },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  state.mobile = false
  vi.mocked(get).mockResolvedValue({ code: 0, data: [] } as never)
  vi.mocked(fetchBatches).mockResolvedValue({
    list: [makeBatch()],
    total: 1,
    page: 1,
    pageSize: 20,
  } as never)
  vi.mocked(fetchCommissionPaidBatches).mockResolvedValue({
    list: [],
    total: 0,
    page: 1,
    pageSize: 20,
  } as never)
  vi.mocked(fetchPlatformReceipts).mockResolvedValue({
    list: [],
    total: 0,
    page: 1,
    pageSize: 20,
  } as never)
  vi.mocked(fetchPlatformLedger).mockResolvedValue({
    summary: {
      receivable: { receiptCount: 0, dueCents: 0, receivedCents: 0, pendingCents: 0 },
      payable: { itemCount: 0, amountCents: 0, prepayCents: 0, tailCents: 0 },
      netCents: 0,
    },
    entries: [],
  } as never)
})

describe('移动端适配', () => {
  it('移动端页签使用短标签，刷新入口改为下拉刷新', async () => {
    state.mobile = true
    const wrapper = await mountView()

    const labels = wrapper
      .findAllComponents({ name: 'ElRadioButton' })
      .map((button) => button.props('label'))
    expect(labels).toEqual(['batch', 'commission', 'receipt', 'ledger'])
    expect(wrapper.findAllComponents({ name: 'ElRadioButton' }).map((button) => button.text())).toEqual([
      '经理结算',
      '团队结算',
      '应收',
      '净额',
    ])
    // 移动端不再提供刷新按钮，由下拉刷新手势（.pull-refresh 指示器）替代
    expect(wrapper.find('.mobile-refresh-btn').exists()).toBe(false)
    expect(wrapper.find('.pull-refresh').exists()).toBe(true)
    const filterButtons = wrapper
      .findAllComponents({ name: 'ElButton' })
      .filter((button) => ['筛选', '刷新'].includes(button.text()))
    expect(filterButtons).toHaveLength(1)
  })

  it('桌面端保留完整页签文案与刷新按钮', async () => {
    const wrapper = await mountView()

    const texts = wrapper.findAllComponents({ name: 'ElRadioButton' }).map((button) => button.text())
    expect(texts).toEqual([
      '经理结算（经理→平台）',
      '团队结算（平台→推广者）',
      '应收（经理→平台）',
      '净额对账',
    ])
    expect(wrapper.find('.mobile-refresh-btn').exists()).toBe(false)
  })

  it('移动端打款卡片格式化 ISO 时间，金额与笔数为两列', async () => {
    state.mobile = true
    vi.mocked(fetchCommissionPaidBatches).mockResolvedValue({
      list: [makePaidBatch({ paidAt: '2026-11-22T01:10:50.000Z' })],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never)
    const wrapper = await mountView()

    await switchLedgerTab(wrapper, 'commission')

    const card = wrapper.find('.batch-card')
    expect(card.text()).toContain('最后打款')
    expect(card.text()).not.toContain('T01:10:50')
    expect(card.find('.batch-stats--two').exists()).toBe(true)
    expect(card.findAll('.batch-stat')).toHaveLength(2)
  })
})

describe('线下结算批次列表', () => {
  it('移动端渲染批次卡片而非表格，并展示状态、金额与笔数', async () => {
    state.mobile = true
    const wrapper = await mountView()

    expect(wrapper.find('.el-table-stub').exists()).toBe(false)
    expect(wrapper.find('.batch-card-list').exists()).toBe(true)
    const cards = wrapper.findAll('.batch-card')
    expect(cards).toHaveLength(1)

    const text = cards[0].text()
    expect(text).toContain('JY20261118001')
    expect(text).toContain('经理甲 / 团队A')
    expect(text).toContain('已收款')
    expect(text).toContain('1234.56')
    expect(text).toContain('2 / 1 / 3')
    expect(text).toContain('创建 2026-11-18 09:30')
    expect(wrapper.find('.batch-detail-btn').text()).toBe('详情')
  })

  it('移动端到账金额为空时展示占位符', async () => {
    state.mobile = true
    vi.mocked(fetchBatches).mockResolvedValue({
      list: [makeBatch({ fundingAmountCents: null, completedAt: '2026-11-18T10:00:00.000Z' })],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never)
    const wrapper = await mountView()

    const card = wrapper.find('.batch-card')
    expect(card.text()).toContain('—')
    expect(card.text()).toContain('完成 2026-11-18 18:00')
  })

  it('移动端空数据展示空态', async () => {
    state.mobile = true
    vi.mocked(fetchBatches).mockResolvedValue({ list: [], total: 0, page: 1, pageSize: 20 } as never)
    const wrapper = await mountView()

    expect(wrapper.find('.batch-card').exists()).toBe(false)
    expect(wrapper.find('.el-empty-stub').text()).toBe('暂无结算批次')
  })

  it('桌面端仍渲染表格与现有列，不渲染卡片', async () => {
    const wrapper = await mountView()

    expect(wrapper.find('.batch-card-list').exists()).toBe(false)
    expect(wrapper.find('.el-table-stub').exists()).toBe(true)
    expect(wrapper.findAll('.el-table-row-stub')).toHaveLength(1)
    const labels = wrapper
      .findAllComponents(ElTableColumnStub)
      .map((column) => column.props('label'))
    expect(labels).toEqual(
      expect.arrayContaining(['批次号', '经理/团队', '状态', '应付总额', '到账金额', '操作'])
    )
  })
})

describe('移动端日期筛选', () => {
  const confirmDrawer = async (wrapper: Awaited<ReturnType<typeof mountView>>, start: string, end: string) => {
    const pickers = wrapper.findAllComponents({ name: 'ElDatePicker' })
    expect(pickers).toHaveLength(2)
    await pickers[0].vm.$emit('update:modelValue', start)
    await pickers[1].vm.$emit('update:modelValue', end)
    await flushPromises()
    vi.mocked(fetchBatches).mockClear()
    wrapper.findComponent({ name: 'MobileFilterDrawer' }).vm.$emit('confirm')
    await flushPromises()
  }

  const lastParams = () => {
    const calls = vi.mocked(fetchBatches).mock.calls
    return calls[calls.length - 1]?.[0] as Record<string, unknown> | undefined
  }

  it('只选结束日期时，该日期仍作为上界，不会挤到 startDate 造成区间反转', async () => {
    state.mobile = true
    const wrapper = await mountView()

    await confirmDrawer(wrapper, '', '2026-11-10')

    expect(lastParams()).toMatchObject({ endDate: '2026-11-10' })
    expect(lastParams()?.startDate).toBeUndefined()
  })

  it('只选开始日期时，该日期仍作为下界', async () => {
    state.mobile = true
    const wrapper = await mountView()

    await confirmDrawer(wrapper, '2026-11-01', '')

    expect(lastParams()).toMatchObject({ startDate: '2026-11-01' })
    expect(lastParams()?.endDate).toBeUndefined()
  })

  it('两端都选时按原样下发区间', async () => {
    state.mobile = true
    const wrapper = await mountView()

    await confirmDrawer(wrapper, '2026-11-01', '2026-11-10')

    expect(lastParams()).toMatchObject({ startDate: '2026-11-01', endDate: '2026-11-10' })
  })

  it('两端都不选时不带日期参数', async () => {
    state.mobile = true
    const wrapper = await mountView()

    await confirmDrawer(wrapper, '', '')

    expect(lastParams()?.startDate).toBeUndefined()
    expect(lastParams()?.endDate).toBeUndefined()
  })
})

const makePaidBatch = (overrides: Record<string, unknown> = {}) => ({
  id: 'cpb_1',
  batchNo: '预付-20261122-金卢比22',
  source: 'commission',
  settleStage: 'prepay',
  settleStageText: '预付',
  managerId: 'm_1',
  managerNameSnapshot: '经理甲',
  teamName: '金卢比22',
  payDate: '2026-11-22',
  status: 'paid',
  itemCount: 3,
  paidItemCount: 3,
  totalPayableCents: 1980,
  amountCents: 1980,
  paidAt: '2026-11-22 10:00:00',
  createdAt: '2026-11-22 10:00:00',
  operatorNames: ['管理员'],
  ...overrides,
})

const switchLedgerTab = async (
  wrapper: Awaited<ReturnType<typeof mountView>>,
  tab: 'batch' | 'commission' | 'receipt' | 'ledger'
) => {
  const group = wrapper.findComponent({ name: 'ElRadioGroup' })
  group.vm.$emit('update:modelValue', tab)
  group.vm.$emit('change', tab)
  await flushPromises()
}

describe('线下结算 · 平台应付聚合', () => {
  it('桌面端切到团队结算页签后展示只读虚拟批次，不出现批次类操作', async () => {
    vi.mocked(fetchCommissionPaidBatches).mockResolvedValue({
      list: [makePaidBatch()],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never)
    const wrapper = await mountView()

    await switchLedgerTab(wrapper, 'commission')

    expect(vi.mocked(fetchCommissionPaidBatches)).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 20 })
    )
    expect(wrapper.find('.el-table-row-stub').text()).toContain('预付-20261122-金卢比22')
    const labels = wrapper
      .findAllComponents(ElTableColumnStub)
      .map((column) => column.props('label'))
    expect(labels).toEqual(
      expect.arrayContaining(['类型', '已打款金额', '最后打款时间', '操作'])
    )
    const text = wrapper.text()
    expect(text).toContain('团队结算（平台→推广者）')
    expect(text).not.toContain('确认到账')
    expect(text).not.toContain('作废')
  })

  it('移动端展示团队结算卡片，只保留明细与导出', async () => {
    state.mobile = true
    vi.mocked(fetchCommissionPaidBatches).mockResolvedValue({
      list: [makePaidBatch()],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never)
    const wrapper = await mountView()

    await switchLedgerTab(wrapper, 'commission')

    const card = wrapper.find('.batch-card')
    expect(card.text()).toContain('预付-20261122-金卢比22')
    expect(card.text()).toContain('经理甲 / 金卢比22')
    expect(card.text()).toContain('19.80')
    expect(card.text()).toContain('只读聚合')
    const buttons = card.findAll('.batch-detail-btn').map((button) => button.text())
    expect(buttons).toEqual(['明细', '导出'])
  })

  it('导出携带虚拟批次定位条件，文件名带类型与日期', async () => {
    state.mobile = true
    vi.mocked(fetchCommissionPaidBatches).mockResolvedValue({
      list: [makePaidBatch()],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never)
    vi.mocked(exportCommissionPaidBatchCsv).mockResolvedValue(new Blob(['x']) as never)
    const wrapper = await mountView()

    await switchLedgerTab(wrapper, 'commission')
    const buttons = wrapper.findAll('.batch-detail-btn')
    await buttons[1].trigger('click')
    await flushPromises()

    expect(vi.mocked(exportCommissionPaidBatchCsv)).toHaveBeenCalledWith({
      payDate: '2026-11-22',
      settleStage: 'prepay',
      managerId: 'm_1',
      teamName: '金卢比22',
    })
    expect(vi.mocked(saveBlob)).toHaveBeenCalledWith(
      expect.any(Blob),
      '预付打款_2026-11-22_金卢比22.csv'
    )
  })
})

const makeReceipt = (overrides: Record<string, unknown> = {}) => ({
  id: 'rcp_1',
  receiptNo: 'SK202611220001',
  source: 'receipt',
  managerId: 'm_1',
  managerNameSnapshot: '经理甲',
  teamName: '金卢比22',
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  periodKey: '2026-11-01_2026-11-30',
  systemDueAmountCents: 1990,
  grossAmountCents: 1990,
  refundAmountCents: 0,
  reversalAmountCents: 0,
  offsetAmountCents: 0,
  dueAmountCents: 1990,
  orderCount: 2,
  status: 'unregistered',
  statusText: '应缴未登记',
  paidAmountCents: null,
  paidAccount: '',
  paidVoucherNo: '',
  voucherId: '',
  registeredBy: '',
  registeredAt: null,
  confirmedBy: '',
  confirmedAt: null,
  reviewRemark: '',
  remark: '',
  createdBy: 'a1',
  createdAt: '2026-11-22 10:00:00',
  updatedAt: '2026-11-22 10:00:00',
  version: 1,
  ...overrides,
})

describe('线下结算 · 平台应收', () => {
  it('桌面端切到应收页签后展示应缴/已收/状态列，并加载应收列表', async () => {
    vi.mocked(fetchPlatformReceipts).mockResolvedValue({
      list: [makeReceipt()],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never)
    const wrapper = await mountView()

    await switchLedgerTab(wrapper, 'receipt')

    expect(vi.mocked(fetchPlatformReceipts)).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 20 })
    )
    const labels = wrapper
      .findAllComponents(ElTableColumnStub)
      .map((column) => column.props('label'))
    expect(labels).toEqual(
      expect.arrayContaining(['收款单号', '经理/团队', '周期', '应缴金额', '已收金额', '状态', '操作'])
    )
    expect(labels).not.toContain('批次号')
  })

  it('移动端应收卡片展示应缴/已收/状态，未登记只给详情与登记入口', async () => {
    state.mobile = true
    vi.mocked(fetchPlatformReceipts).mockResolvedValue({
      list: [makeReceipt()],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never)
    const wrapper = await mountView()

    await switchLedgerTab(wrapper, 'receipt')

    const card = wrapper.find('.batch-card')
    expect(card.text()).toContain('SK202611220001')
    expect(card.text()).toContain('经理甲 / 金卢比22')
    expect(card.text()).toContain('19.90')
    expect(card.text()).toContain('应缴未登记')
    expect(card.text()).toContain('应缴未登记')
    const buttons = card.findAll('.batch-detail-btn').map((button) => button.text())
    expect(buttons).toEqual(['详情'])
  })

  it('应收导出携带当前筛选条件', async () => {
    vi.mocked(exportPlatformReceiptsCsv).mockResolvedValue(new Blob(['x']) as never)
    const wrapper = await mountView()

    await switchLedgerTab(wrapper, 'receipt')
    const exportButton = wrapper
      .findAllComponents({ name: 'ElButton' })
      .find((button) => button.text() === '导出应收')
    expect(exportButton).toBeTruthy()
    await exportButton?.vm.$emit('click')
    await flushPromises()

    expect(vi.mocked(exportPlatformReceiptsCsv)).toHaveBeenCalledWith({
      managerId: undefined,
      status: undefined,
      keyword: undefined,
      periodStart: undefined,
      periodEnd: undefined,
    })
    expect(vi.mocked(saveBlob)).toHaveBeenCalledWith(
      expect.any(Blob),
      expect.stringContaining('平台应收_')
    )
  })
})

const makeLedgerOverview = () => ({
  summary: {
    receivable: { receiptCount: 2, dueCents: 4000, receivedCents: 3000, pendingCents: 1000 },
    payable: { itemCount: 3, amountCents: 1200, prepayCents: 500, tailCents: 700 },
    netCents: 2800,
  },
  entries: [
    {
      key: 'm_1|金卢比22',
      managerId: 'm_1',
      managerNameSnapshot: '经理甲',
      teamName: '金卢比22',
      receivable: {
        receiptCount: 2,
        periodStart: '2026-10-01',
        periodEnd: '2026-11-30',
        dueCents: 4000,
        receivedCents: 3000,
        pendingCents: 1000,
      },
      payable: {
        itemCount: 3,
        amountCents: 1200,
        prepayCents: 500,
        tailCents: 700,
        firstPayDate: '2026-11-03',
        lastPayDate: '2026-11-20',
      },
      netCents: 2800,
    },
  ],
})

describe('线下结算 · 净额对账', () => {
  it('桌面端三行分列展示应收/应付/净额，日期列各自独立且不渲染分页', async () => {
    vi.mocked(fetchPlatformLedger).mockResolvedValue(makeLedgerOverview() as never)
    const wrapper = await mountView()

    await switchLedgerTab(wrapper, 'ledger')

    expect(vi.mocked(fetchPlatformLedger)).toHaveBeenCalledWith({
      managerId: undefined,
      keyword: undefined,
      startDate: undefined,
      endDate: undefined,
    })
    const rows = wrapper.findAll('.ledger-summary-row')
    expect(rows).toHaveLength(3)
    expect(rows[0].text()).toContain('应收（经理→平台）')
    expect(rows[0].text()).toContain('40.00')
    expect(rows[0].text()).toContain('30.00')
    expect(rows[0].text()).toContain('10.00')
    expect(rows[1].text()).toContain('应付（平台→推广者）')
    expect(rows[1].text()).toContain('5.00')
    expect(rows[1].text()).toContain('7.00')
    expect(rows[1].text()).toContain('12.00')
    expect(rows[2].text()).toContain('净额（应收应缴 − 应付合计）')
    expect(rows[2].text()).toContain('28.00')

    const labels = wrapper
      .findAllComponents(ElTableColumnStub)
      .map((column) => column.props('label'))
    expect(labels).toEqual(
      expect.arrayContaining(['经理/团队', '应收审核期间', '应付打款日', '应付合计', '净额'])
    )
    // 应收/应付各给独立日期列，不做同日合并
    expect(labels).toContain('应收审核期间')
    expect(labels).toContain('应付打款日')
    expect(wrapper.find('.el-pagination-stub').exists()).toBe(false)
  })

  it('移动端展示净额卡片，按来源分别导出', async () => {
    state.mobile = true
    vi.mocked(fetchPlatformLedger).mockResolvedValue(makeLedgerOverview() as never)
    vi.mocked(exportPlatformLedgerCsv).mockResolvedValue(new Blob(['x']) as never)
    const wrapper = await mountView()

    await switchLedgerTab(wrapper, 'ledger')

    const card = wrapper.find('.batch-card')
    expect(card.text()).toContain('经理甲')
    expect(card.text()).toContain('40.00')
    expect(card.text()).toContain('12.00')
    expect(card.text()).toContain('28.00')

    const exportButtons = wrapper
      .findAllComponents({ name: 'ElButton' })
      .filter((button) => ['导出应收', '导出应付'].includes(button.text()))
    expect(exportButtons).toHaveLength(2)
    await exportButtons[0].vm.$emit('click')
    await flushPromises()
    await exportButtons[1].vm.$emit('click')
    await flushPromises()

    expect(vi.mocked(exportPlatformLedgerCsv)).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ source: 'receivable' })
    )
    expect(vi.mocked(exportPlatformLedgerCsv)).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ source: 'payable' })
    )
    expect(vi.mocked(saveBlob)).toHaveBeenCalledWith(expect.any(Blob), '净额对账_应收.csv')
    expect(vi.mocked(saveBlob)).toHaveBeenCalledWith(expect.any(Blob), '净额对账_应付.csv')
  })
})
