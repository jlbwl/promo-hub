/**
 * 概览卡工具条：导出已移到检索行，这里只保留回收站，且统计数字保持只读。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect } from 'vitest'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import OverviewCard from '../components/OverviewCard.vue'

const PageMastStub = defineComponent({
  name: 'PageMast',
  template: `
    <div class="mast-stub">
      <div class="mast-actions"><slot name="actions" /></div>
      <slot name="title" />
      <slot name="stats" />
    </div>
  `,
})

const MastStatsStub = defineComponent({
  name: 'MastStats',
  props: { items: { type: Array, default: () => [] } },
  template: '<div class="stats-stub" />',
})

const overview = {
  total: 49,
  pending: 0,
  approved: 0,
  pendingPayment: 0,
  settled: 49,
  settledAmount: 416.5,
  rejected: 3,
}

const mountCard = () =>
  mount(OverviewCard, {
    props: { overview },
    global: {
      stubs: {
        PageMast: PageMastStub,
        MastStats: MastStatsStub,
        UsageGuideButton: true,
      },
    },
  })

describe('佣金概览卡工具条', () => {
  it('只保留回收站，不再渲染导出按钮', () => {
    const wrapper = mountCard()

    expect(wrapper.find('.recycle-link').text()).toBe('回收站')
    expect(wrapper.find('.mast-action').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('导出')
  })

  it('点击回收站仍能打开回收站弹窗', async () => {
    const wrapper = mountCard()

    await wrapper.find('.recycle-link').trigger('click')

    expect(wrapper.emitted('open-recycle')).toHaveLength(1)
  })

  it('四个状态统计数字保持只读展示', () => {
    const wrapper = mountCard()
    const items = wrapper.findComponent({ name: 'MastStats' }).props('items') as Array<{
      label: string
      value: number
    }>

    expect(items.map((item) => item.label)).toEqual(['待审核', '已通过', '待发放', '已发放'])
    expect(items.map((item) => item.value)).toEqual([0, 0, 0, 49])
    expect(wrapper.find('.stats-stub').attributes('interactive')).toBeUndefined()
  })
})
