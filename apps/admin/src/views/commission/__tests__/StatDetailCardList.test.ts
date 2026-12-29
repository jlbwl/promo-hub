/**
 * 移动端佣金统计明细卡片：字段渲染、状态口径（驳回/合并视图）、列设置与空态。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import StatDetailCardList from '../components/StatDetailCardList.vue'
import type { Manager, Order } from '@promo/shared/types'

const ElTagStub = defineComponent({
  name: 'ElTag',
  props: {
    type: { type: String, default: '' },
    size: { type: String, default: '' },
    effect: { type: String, default: '' },
  },
  setup(_, { slots }) {
    return () => h('span', { class: 'tag-stub' }, slots.default?.())
  },
})

const SkeletonListStub = defineComponent({
  name: 'SkeletonList',
  setup: () => () => h('div', { class: 'skeleton-stub' }),
})

const managers = [
  { id: 'm_1', name: '张三', teamName: '团队A' },
  { id: 'm_2', name: '李四', teamName: '团队B' },
] as unknown as Manager[]

const allVisible = {
  productName: true,
  userName: true,
  managerName: true,
  teamName: true,
  userPhone: true,
  productPrice: true,
  createdAt: true,
  settledAt: true,
  reviewedAt: true,
  auditResult: true,
}

const makeOrder = (patch: Partial<Order> = {}): Order => ({
  id: 'ord_1',
  productName: '平安证券开户',
  optionLabel: '默认',
  userName: '王五',
  userPhone: '13800138000',
  managerId: 'm_1',
  teamName: '团队A',
  productPrice: 120.5,
  status: 'settled',
  createdAt: '2026-11-01 10:00:00',
  reviewedAt: '2026-11-02 09:00:00',
  settledAt: '2026-11-03 12:00:00',
  rejectReason: '',
  ...patch,
} as Order)

const mountList = (
  orders: Order[],
  options: { currentStatus?: string; visibleColumns?: Record<string, boolean>; loading?: boolean; startIndex?: number } = {},
) =>
  mount(StatDetailCardList, {
    props: {
      orders,
      managers,
      visibleColumns: options.visibleColumns || allVisible,
      currentStatus: options.currentStatus ?? 'settled',
      startIndex: options.startIndex ?? 0,
      loading: options.loading ?? false,
    },
    global: {
      stubs: { ElTag: ElTagStub, SkeletonList: SkeletonListStub },
    },
  })

const rowTexts = (wrapper: ReturnType<typeof mountList>) =>
  wrapper.findAll('.info-row').map(row => row.text().replace(/\s+/g, ' '))

describe('StatDetailCardList', () => {
  it('卡片展示产品、状态与全部明细字段', () => {
    const wrapper = mountList([makeOrder()])

    expect(wrapper.find('.card-index').text()).toBe('1')
    expect(wrapper.find('.card-title').text()).toBe('平安证券开户')
    expect(wrapper.find('.card-header .tag-stub').text()).toBe('已发放')

    const rows = rowTexts(wrapper)
    expect(rows[0]).toContain('推广费')
    expect(rows[0]).toContain('120.5')
    expect(rows[1]).toContain('用户姓名')
    expect(rows[1]).toContain('王五')
    expect(rows[2]).toContain('手机号')
    expect(rows[2]).toContain('138****8000')
    expect(rows[3]).toContain('渠道名称')
    expect(rows[3]).toContain('团队A')
    expect(rows[4]).toContain('团队名称')
    expect(rows[5]).toContain('做单时间')
    expect(rows[6]).toContain('结算时间')
    expect(rows[7]).toContain('审核结果')
    expect(rows[7]).toContain('合格')
  })

  it('序号按分页偏移量递增', () => {
    const wrapper = mountList([makeOrder(), makeOrder({ id: 'ord_2' })], { startIndex: 20 })
    const indexes = wrapper.findAll('.card-index').map(node => node.text())
    expect(indexes).toEqual(['21', '22'])
  })

  it('驳回明细不展示推广费与结算时间，改为展示审核时间与驳回原因', () => {
    const wrapper = mountList(
      [makeOrder({ status: 'rejected', rejectReason: '资料不全' })],
      { currentStatus: 'rejected' },
    )

    const rows = rowTexts(wrapper)
    expect(rows.some(text => text.includes('推广费'))).toBe(false)
    expect(rows.some(text => text.includes('结算时间'))).toBe(false)
    expect(rows.some(text => text.startsWith('审核时间'))).toBe(true)
    const auditRow = rows.find(text => text.startsWith('审核结果'))
    expect(auditRow).toContain('资料不全')
  })

  it('已发放合并视图补充审核时间，便于识别驳回单', () => {
    const wrapper = mountList([makeOrder()], { currentStatus: 'settled,rejected' })
    const rows = rowTexts(wrapper)
    expect(rows.some(text => text.startsWith('审核时间'))).toBe(true)
  })

  it('列设置关闭的字段不渲染', () => {
    const wrapper = mountList([makeOrder()], {
      visibleColumns: { ...allVisible, userName: false, productPrice: false },
    })
    const rows = rowTexts(wrapper)
    expect(rows.some(text => text.includes('用户姓名'))).toBe(false)
    expect(rows.some(text => text.includes('推广费'))).toBe(false)
  })

  it('加载中展示骨架屏，空数据显示明确空态', () => {
    const loadingWrapper = mountList([], { loading: true })
    expect(loadingWrapper.find('.skeleton-stub').exists()).toBe(true)
    expect(loadingWrapper.find('.card-grid-empty').exists()).toBe(false)

    const emptyWrapper = mountList([])
    expect(emptyWrapper.find('.card-grid-empty').text()).toBe('暂无记录')
  })
})
