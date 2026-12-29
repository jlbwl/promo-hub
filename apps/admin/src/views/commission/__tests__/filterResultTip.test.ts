/**
 * 后台佣金管理筛选结果提示：数字取列表分页 total（与筛选条件同口径），无结果明确提示为空
 */
/* eslint-disable vue/one-component-per-file */
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

const pagination = reactive({ page: 1, pageSize: 10, total: 12 })
const filterKeyword = ref('')

vi.mock('../composables/useCommissionAdmin', () => ({
  useCommissionAdmin: () => ({
    loading: ref(false),
    loadError: ref(false),
    filterStatus: ref(''),
    filterManager: ref(''),
    filterTeam: ref(''),
    filterKeyword,
    filterReviewDate: ref<string[] | null>(null),
    pagination,
    tableData: ref([]),
    managers: ref([]),
    teamOptions: ref([]),
    stats: reactive({ total: 0, pending: 0, approved: 0, pendingPayment: 0, settled: 0, rejected: 0 }),
    fetchData: vi.fn(),
    handleReset: vi.fn(),
    refreshAll: vi.fn(),
    exporting: ref(false),
    exportAll: vi.fn(),
  }),
}))

vi.mock('@promo/shared/composables/useIsMobile', () => ({
  useIsMobile: () => ({ isMobile: ref(false) }),
}))

vi.mock('@promo/shared/composables/usePullToRefresh', () => ({
  usePullToRefresh: () => ({ offset: ref(0), hintText: ref('') }),
}))

import CommissionAdminView from '../CommissionAdminView.vue'

const PassthroughStub = defineComponent({
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})

const mountView = () => mount(CommissionAdminView, {
  global: {
    stubs: {
      StatCards: true,
      FilterBar: true,
      OrderTable: true,
      OrderCardList: true,
      DeleteOrderDialog: true,
      StatDetailDialog: true,
      MergedOrdersDialog: true,
      LoadFailed: true,
      BottomActionBar: PassthroughStub,
    },
  },
})

describe('后台佣金管理筛选结果提示', () => {
  it('无筛选时显示列表总数', async () => {
    filterKeyword.value = ''
    pagination.total = 12

    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.filter-result-tip').text()).toBe('共 12 条订单')
    wrapper.unmount()
  })

  it('筛选无结果时明确提示为空并高亮', async () => {
    filterKeyword.value = '不存在的产品'
    pagination.total = 0

    const wrapper = mountView()
    await flushPromises()

    const tip = wrapper.find('.filter-result-tip')
    expect(tip.text()).toBe('筛选结果 0 条，当前筛选条件下没有订单')
    expect(tip.classes()).toContain('is-empty')
    wrapper.unmount()
  })
})
