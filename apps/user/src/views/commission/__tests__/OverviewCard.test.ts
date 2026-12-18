/**
 * 概览卡：工具条只保留回收站；四个统计项为可点击按钮，点击/再次点击联动结算状态。
 */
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

const emptyOverview = {
  total: 0,
  pending: 0,
  approved: 0,
  pendingPayment: 0,
  settled: 0,
  settledAmount: 0,
  rejected: 0,
}

const overview = {
  total: 49,
  pending: 0,
  approved: 0,
  pendingPayment: 0,
  settled: 49,
  settledAmount: 416.5,
  rejected: 3,
}

const mountCard = (props: Record<string, unknown> = {}) =>
  mount(OverviewCard, {
    props: { overview, ...props },
    global: {
      stubs: {
        PageMast: PageMastStub,
        UsageGuideButton: true,
      },
    },
  })

const statButtons = (wrapper: ReturnType<typeof mountCard>) => wrapper.findAll('.mast-stats__item')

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
})

describe('概览统计项点击筛选', () => {
  it('四个统计项均渲染为原生按钮，数值来自统计接口', () => {
    const wrapper = mountCard()
    const buttons = statButtons(wrapper)

    expect(buttons).toHaveLength(4)
    buttons.forEach((button) => {
      expect(button.element.tagName).toBe('BUTTON')
      expect(button.attributes('type')).toBe('button')
      expect(button.attributes('aria-pressed')).toBe('false')
    })
    expect(buttons.map((button) => button.find('.mast-stats__value').text())).toEqual([
      '0',
      '0',
      '0',
      '49',
    ])
    expect(buttons.map((button) => button.find('.mast-stats__label').text())).toEqual([
      '待审核',
      '已通过',
      '待发放',
      '已发放',
    ])
  })

  it('再次点击已选中的「已发放」回到全部', async () => {
    const wrapper = mountCard({ activeStatus: 'settled' })
    const buttons = statButtons(wrapper)

    expect(buttons[3].classes()).toContain('is-active')
    expect(buttons[3].attributes('aria-pressed')).toBe('true')

    await buttons[3].trigger('click')

    expect(wrapper.emitted('select-status')).toEqual([['all']])
  })

  it('点击未选中项切换到该结算状态', async () => {
    const wrapper = mountCard({ activeStatus: 'all' })

    await statButtons(wrapper)[2].trigger('click')

    expect(wrapper.emitted('select-status')).toEqual([['pending_payment']])
  })

  it('结算状态为已驳回时没有统计项高亮，点击仍可切换', async () => {
    const wrapper = mountCard({ activeStatus: 'rejected' })

    expect(wrapper.findAll('.mast-stats__item.is-active')).toHaveLength(0)

    await statButtons(wrapper)[0].trigger('click')

    expect(wrapper.emitted('select-status')).toEqual([['pending']])
  })

  it('统计全为 0 时仍可点击且不报错', async () => {
    const wrapper = mountCard({ overview: emptyOverview })

    await statButtons(wrapper)[1].trigger('click')

    expect(wrapper.emitted('select-status')).toEqual([['approved']])
  })
})
