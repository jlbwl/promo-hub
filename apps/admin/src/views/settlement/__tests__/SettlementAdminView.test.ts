import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

const state = vi.hoisted(() => ({ mobile: false }))

vi.mock('../../../composables/useIsMobile', () => ({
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
import { fetchBatches } from '../api'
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
  createdAt: '2026-11-18 09:30:00',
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
        ElButton: ElButtonStub,
        ElEmpty: ElEmptyStub,
        ElPagination: simpleStub('ElPagination', 'el-pagination-stub'),
        ElSelect: simpleStub('ElSelect', 'el-select-stub'),
        ElOption: simpleStub('ElOption', 'el-option-stub'),
        ElInput: simpleStub('ElInput', 'el-input-stub'),
        ElDatePicker: simpleStub('ElDatePicker', 'el-date-picker-stub'),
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
    expect(text).toContain('创建 2026-11-18 09:30:00')
    expect(wrapper.find('.batch-detail-btn').text()).toBe('详情')
  })

  it('移动端到账金额为空时展示占位符', async () => {
    state.mobile = true
    vi.mocked(fetchBatches).mockResolvedValue({
      list: [makeBatch({ fundingAmountCents: null, completedAt: '2026-11-18 18:00:00' })],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never)
    const wrapper = await mountView()

    const card = wrapper.find('.batch-card')
    expect(card.text()).toContain('—')
    expect(card.text()).toContain('完成 2026-11-18 18:00:00')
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
