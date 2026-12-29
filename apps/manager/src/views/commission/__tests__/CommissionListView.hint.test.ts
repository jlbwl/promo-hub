/**
 * 佣金管理页筛选结果提示：数字取列表分页 total（与筛选条件同口径），
 * 无结果时明确提示为空
 */
/* eslint-disable vue/one-component-per-file */
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

const pagination = reactive({ page: 1, pageSize: 10, total: 12 })
const filterStatus = ref('')
const filterKeyword = ref('')
const filterReviewDateRange = ref<string[] | null>(null)
const filterCreatedDateRange = ref<string[] | null>(null)
const filterOnlyDuplicate = ref(false)

vi.mock('../composables/useCommissionList', () => ({
  useCommissionList: () => ({
    loading: ref(false),
    filterStatus,
    filterKeyword,
    filterReviewDateRange,
    filterCreatedDateRange,
    filterOnlyDuplicate,
    sortOrder: ref(''),
    pagination,
    stats: reactive({ total: 0, pending: 0, approved: 0, pendingPayment: 0, settled: 0, rejected: 0 }),
    tableData: ref([]),
    loadError: ref(''),
    fetchStats: vi.fn(),
    fetchData: vi.fn(),
    handleFilterChange: vi.fn(),
    handlePageSizeChange: vi.fn(),
    handleSortChange: vi.fn(),
    handleReset: vi.fn(),
    handleApprove: vi.fn(),
    handleReject: vi.fn(),
    handleAddToPayment: vi.fn(),
  }),
}))

vi.mock('@promo/shared/composables/usePullToRefresh', () => ({
  usePullToRefresh: () => ({
    offset: ref(0),
    pulling: ref(false),
    refreshing: ref(false),
    hintText: ref(''),
  }),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {}, path: '/commissions' }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}))

import CommissionListView from '../CommissionListView.vue'

const PassthroughStub = defineComponent({
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})

const mountView = () => mount(CommissionListView, {
  global: {
    stubs: {
      StatCards: true,
      FilterBar: true,
      OrderTable: true,
      PaymentDialog: true,
      StatDetailDialog: true,
      MergedOrdersDialog: true,
      PullRefreshHint: true,
      BottomActionBar: PassthroughStub,
    },
  },
})

describe('佣金管理页筛选结果提示', () => {
  it('无筛选时显示总数（不是全量统计卡片的数字，而是列表 total）', async () => {
    filterKeyword.value = ''
    pagination.total = 12

    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.filter-result-tip').text()).toBe('共 12 条订单')
    wrapper.unmount()
  })

  it('有筛选时显示筛选结果条数', async () => {
    filterKeyword.value = '平安'
    pagination.total = 3

    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.filter-result-tip').text()).toBe('筛选结果 3 条')
    wrapper.unmount()
  })

  it('筛选无结果时明确提示为空', async () => {
    filterKeyword.value = '平安'
    pagination.total = 0

    const wrapper = mountView()
    await flushPromises()

    const tip = wrapper.find('.filter-result-tip')
    expect(tip.text()).toBe('筛选结果 0 条，当前筛选条件下没有订单')
    expect(tip.classes()).toContain('is-empty')
    wrapper.unmount()
  })
})
