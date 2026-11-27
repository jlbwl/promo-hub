/**
 * 待结算订单跨页勾选：翻页不得丢失已选订单，合计需覆盖所有已加载页面
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

const fetchCandidates = vi.fn()
const fetchBatches = vi.fn()

vi.mock('../api', () => ({
  fetchCandidates: (...args: unknown[]) => fetchCandidates(...args),
  fetchBatches: (...args: unknown[]) => fetchBatches(...args),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {}, path: '/settlements' }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}))

vi.mock('@promo/shared/composables/useIsMobile', () => ({
  useIsMobile: () => ({ isMobile: ref(false) }),
}))

import SettlementListView from '../SettlementListView.vue'

const rows = [
  { id: 'o1', productName: '产品一', payableAmountCents: 100 },
  { id: 'o2', productName: '产品二', payableAmountCents: 200 },
  { id: 'o3', productName: '产品三', payableAmountCents: 300 },
]

const CandidateTableStub = defineComponent({
  name: 'CandidateTable',
  props: {
    selected: { type: Array, default: () => [] },
    data: { type: Array, default: () => [] },
    total: { type: Number, default: 0 },
    page: { type: Number, default: 1 },
    pageSize: { type: Number, default: 10 },
    loading: Boolean,
    loadError: String,
  },
  emits: ['update:selected', 'update:page', 'update:pageSize', 'page-change'],
  setup(_, { expose }) {
    expose({ clearSelection: vi.fn() })
    return () => h('div', { class: 'candidate-table-stub' })
  },
})

const PassthroughStub = defineComponent({
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})

const ButtonStub = defineComponent({
  name: 'ElButton',
  props: { disabled: Boolean, link: Boolean, type: String },
  emits: ['click'],
  setup(props, { emit, slots }) {
    return () =>
      h(
        'button',
        { disabled: props.disabled, onClick: () => emit('click') },
        slots.default?.()
      )
  },
})

const mountView = async () => {
  const wrapper = mount(SettlementListView, {
    global: {
      stubs: {
        CandidateTable: CandidateTableStub,
        BatchTable: true,
        CreateBatchDialog: true,
        ReceiptList: true,
        'el-tabs': PassthroughStub,
        'el-tab-pane': PassthroughStub,
        'el-input': true,
        'el-button': ButtonStub,
        'el-select': true,
        'el-option': true,
        'el-date-picker': true,
      },
    },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  // total 必须大于单页条数，否则翻到第 2 页会触发越界回退，无法验证跨页保留
  fetchCandidates.mockImplementation(async ({ page }: { page: number }) => ({
    list: page === 1 ? rows.slice(0, 2) : rows.slice(2),
    total: 11,
  }))
})

describe('待结算订单跨页勾选', () => {
  it('翻页后保留已选订单，合计覆盖跨页金额', async () => {
    const wrapper = await mountView()
    const table = wrapper.findComponent(CandidateTableStub)

    table.vm.$emit('update:selected', ['o1', 'o2'])
    await flushPromises()
    expect(wrapper.find('.candidate-footer-text').text()).toContain('已选 2 笔')
    expect(wrapper.find('.candidate-footer-text').text()).toContain('¥3.00')

    table.vm.$emit('update:page', 2)
    await flushPromises()
    table.vm.$emit('page-change')
    await flushPromises()
    expect(fetchCandidates).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
    expect(wrapper.find('.candidate-footer-text').text()).toContain('已选 2 笔')
    expect(wrapper.find('.candidate-footer-text').text()).toContain('¥3.00')

    table.vm.$emit('update:selected', ['o1', 'o2', 'o3'])
    await flushPromises()
    expect(wrapper.find('.candidate-footer-text').text()).toContain('已选 3 笔')
    expect(wrapper.find('.candidate-footer-text').text()).toContain('¥6.00')
  })

  it('清空选择会同步清空跨页合计', async () => {
    const wrapper = await mountView()
    const table = wrapper.findComponent(CandidateTableStub)

    table.vm.$emit('update:selected', ['o1', 'o2'])
    await flushPromises()

    const clearButton = wrapper.findAll('button').find((button) => button.text() === '清空选择')
    expect(clearButton).toBeTruthy()
    await clearButton!.trigger('click')

    expect(wrapper.find('.candidate-footer-text').text()).toContain('已选 0 笔')
    expect(wrapper.find('.candidate-footer-text').text()).toContain('¥0.00')

    // 清空选择不应清掉金额缓存，当前页再次勾选时合计仍准确
    table.vm.$emit('update:selected', ['o1'])
    await flushPromises()
    expect(wrapper.find('.candidate-footer-text').text()).toContain('已选 1 笔')
    expect(wrapper.find('.candidate-footer-text').text()).toContain('¥1.00')
  })
})