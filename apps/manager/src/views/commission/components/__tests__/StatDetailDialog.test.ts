/**
 * 统计明细弹窗：分页只拉当前页，总数与统计卡片同源；「待审核」明细复用左滑审核入口
 */
/* eslint-disable vue/one-component-per-file */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { get } from '@promo/shared/utils/request'
import type { Order } from '@promo/shared/types'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
}))

vi.mock('@promo/shared/composables/useIsMobile', () => ({
  useIsMobile: () => ({ isMobile: ref(true) }),
}))

import StatDetailDialog from '../StatDetailDialog.vue'

const PassthroughStub = defineComponent({
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})

const TagStub = defineComponent({
  setup(_, { slots }) {
    return () => h('span', { class: 'tag' }, slots.default?.())
  },
})

const ButtonStub = defineComponent({
  props: { disabled: Boolean },
  emits: ['click'],
  setup(props, { emit, slots }) {
    return () => h('button', { disabled: props.disabled, onClick: () => emit('click') }, slots.default?.())
  },
})

// 固定两行明细：推广费 10 + 20，便于断言「本页合计」
const rows = [
  { id: 'o1', status: 'pending', productName: '产品一', productPrice: 10 },
  { id: 'o2', status: 'pending', productName: '产品二', productPrice: 20 },
] as unknown as Order[]

const PaginationStub = defineComponent({
  props: { currentPage: { type: Number, default: 1 } },
  emits: ['current-change', 'size-change'],
  setup(props, { emit }) {
    return () =>
      h(
        'button',
        { class: 'page-next', onClick: () => emit('current-change', props.currentPage + 1) },
        'next'
      )
  },
})

const SwipeActionCellStub = defineComponent({
  props: { open: Boolean, disabled: Boolean },
  emits: ['update:open'],
  setup(props, { slots }) {
    return () =>
      h('div', { class: ['swipe-cell', { 'is-disabled': props.disabled }] }, [
        slots.default?.(),
        h('div', { class: 'swipe-actions' }, slots.actions?.()),
      ])
  },
})

const mountDialog = () => mount(StatDetailDialog, {
  global: {
    directives: { loading: {} },
    stubs: {
      'el-dialog': PassthroughStub,
      'el-tag': TagStub,
      'el-button': ButtonStub,
      'el-alert': PassthroughStub,
      'el-select': true,
      'el-option': true,
      'el-pagination': PaginationStub,
      'el-table': true,
      'el-table-column': true,
      BottomActionBar: PassthroughStub,
      SwipeActionCell: SwipeActionCellStub,
    },
  },
})

const okResponse = (list: Order[], total: number) => ({
  code: 0,
  message: 'success',
  data: { list, total, page: 1, pageSize: 20 },
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('StatDetailDialog 分页', () => {
  it('打开「待审核」明细只请求当前页，总数取后端 total', async () => {
    vi.mocked(get).mockResolvedValue(okResponse(rows, 59) as never)

    const wrapper = mountDialog()
    await (wrapper.vm as unknown as { open: (status: string, title: string) => Promise<void> }).open('pending', '待审核')
    await flushPromises()

    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('/orders', expect.objectContaining({
      status: 'pending',
      page: 1,
      pageSize: 20,
    }))
    expect(wrapper.find('.stat-summary').text()).toContain('共 59 条记录')
    // 分页后合计只覆盖当前页
    expect(wrapper.find('.stat-summary').text()).toContain('30.00')
    expect(wrapper.findAll('.stat-item')).toHaveLength(2)

    wrapper.unmount()
  })

  it('翻页按新页码请求，不再一次性拉全量', async () => {
    vi.mocked(get).mockResolvedValue(okResponse(rows, 59) as never)

    const wrapper = mountDialog()
    await (wrapper.vm as unknown as { open: (status: string, title: string) => Promise<void> }).open('pending', '待审核')
    await flushPromises()

    await wrapper.find('.page-next').trigger('click')
    await flushPromises()

    expect(vi.mocked(get).mock.calls[1][1]).toMatchObject({ page: 2, pageSize: 20 })
    // 序号延续分页绝对位置
    expect(wrapper.find('.stat-item-index').text()).toBe('21')

    wrapper.unmount()
  })

  it('末页被审核后为空时回退到最后一个有效页', async () => {
    // total=20 时只有 1 页：第 2 页返回空后必须回退并重新请求第 1 页
    vi.mocked(get)
      .mockResolvedValueOnce(okResponse(rows, 20) as never)
      .mockResolvedValueOnce(okResponse([], 20) as never)
      .mockResolvedValueOnce(okResponse(rows, 20) as never)

    const wrapper = mountDialog()
    await (wrapper.vm as unknown as { open: (status: string, title: string) => Promise<void> }).open('pending', '待审核')
    await flushPromises()

    await wrapper.find('.page-next').trigger('click')
    await flushPromises()

    expect(vi.mocked(get).mock.calls[2][1]).toMatchObject({ page: 1 })

    wrapper.unmount()
  })

  it('「已发放」按 settled,rejected 多状态单次请求，总数与卡片口径一致', async () => {
    vi.mocked(get).mockResolvedValue(okResponse([], 82) as never)

    const wrapper = mountDialog()
    await (wrapper.vm as unknown as { open: (status: string, title: string) => Promise<void> }).open('settled,rejected', '已发放')
    await flushPromises()

    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('/orders', expect.objectContaining({ status: 'settled,rejected', page: 1 }))

    wrapper.unmount()
  })
})

describe('StatDetailDialog 待审核左滑审核', () => {
  it('待审核明细提供左滑审核入口，点击复用页面审核事件', async () => {
    vi.mocked(get).mockResolvedValue(okResponse(rows, 59) as never)

    const wrapper = mountDialog()
    await (wrapper.vm as unknown as { open: (status: string, title: string) => Promise<void> }).open('pending', '待审核')
    await flushPromises()

    const actions = wrapper.findAll('.swipe-actions button')
    expect(actions).toHaveLength(4)
    await actions[0].trigger('click')

    expect(wrapper.emitted('approve')?.[0]).toEqual([rows[0]])

    wrapper.unmount()
  })

  it('非待审核明细不挂载左滑操作，避免出现无效审核入口', async () => {
    vi.mocked(get).mockResolvedValue(okResponse(rows, 59) as never)

    const wrapper = mountDialog()
    await (wrapper.vm as unknown as { open: (status: string, title: string) => Promise<void> }).open('all', '总订单')
    await flushPromises()

    expect(wrapper.findAll('.swipe-actions button')).toHaveLength(0)

    wrapper.unmount()
  })
})
