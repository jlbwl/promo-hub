/**
 * 佣金筛选面板：做单日期范围 + 交单状态的可选项交互，
 * 确认时一次性提交两个条件，清空时通知页面复位全部检索条件。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import CommissionFilterSheet from '../components/CommissionFilterSheet.vue'

vi.mock('vant', () => ({ showToast: vi.fn() }))

const VanPopupStub = defineComponent({
  name: 'VanPopup',
  props: { show: { type: Boolean, default: false } },
  emits: ['update:show'],
  setup(_, { slots }) {
    return () => h('div', { class: 'popup-stub' }, slots.default?.())
  },
})

const VanButtonStub = defineComponent({
  name: 'VanButton',
  emits: ['click'],
  setup(_, { slots, emit }) {
    return () => h('button', { onClick: () => emit('click') }, slots.default?.())
  },
})

const VanCalendarStub = defineComponent({
  name: 'VanCalendar',
  props: { show: { type: Boolean, default: false } },
  emits: ['confirm', 'update:show'],
  setup() {
    return () => h('div', { class: 'calendar-stub' })
  },
})

const mountSheet = (props: Record<string, unknown> = {}) =>
  mount(CommissionFilterSheet, {
    props: {
      show: true,
      status: 'all',
      startDate: '',
      endDate: '',
      submitted: 'all',
      ...props,
    },
    global: {
      stubs: {
        'van-popup': VanPopupStub,
        'van-button': VanButtonStub,
        'van-icon': true,
        'van-calendar': VanCalendarStub,
      },
    },
  })

const buttonByText = (wrapper: ReturnType<typeof mountSheet>, text: string) => {
  const button = wrapper.findAll('button').find((item) => item.text() === text)
  if (!button) throw new Error(`未找到按钮：${text}`)
  return button
}

describe('结算状态选项', () => {
  it('提供全部 / 待审核 / 已通过 / 待发放 / 已发放 / 已驳回', () => {
    const wrapper = mountSheet()

    ;['待审核', '已通过', '待发放', '已发放', '已驳回'].forEach((label) => {
      expect(wrapper.text()).toContain(label)
    })
    expect(wrapper.findAll('.filter-chips button').length).toBeGreaterThanOrEqual(6)
  })

  it('选择已发放后点确定，按 status 枚举提交并关闭面板', async () => {
    const wrapper = mountSheet()

    await buttonByText(wrapper, '已发放').trigger('click')
    await buttonByText(wrapper, '确定').trigger('click')

    expect(wrapper.emitted('apply')?.[0]).toEqual([
      { status: 'settled', startDate: '', endDate: '', submitted: 'all' },
    ])
    expect(wrapper.emitted('update:show')?.[0]).toEqual([false])
  })
})

describe('交单状态选项', () => {
  it('提供全部 / 已交单 / 未交单三个可选项', () => {
    const wrapper = mountSheet()

    expect(wrapper.text()).toContain('全部')
    expect(wrapper.text()).toContain('已交单')
    expect(wrapper.text()).toContain('未交单')
  })

  it('选择后点确定，按枚举值提交交单状态并关闭面板', async () => {
    const wrapper = mountSheet()

    await buttonByText(wrapper, '已交单').trigger('click')
    await buttonByText(wrapper, '确定').trigger('click')

    expect(wrapper.emitted('apply')?.[0]).toEqual([
      { status: 'all', startDate: '', endDate: '', submitted: 'submitted' },
    ])
    expect(wrapper.emitted('update:show')?.[0]).toEqual([false])
  })
})

describe('做单日期范围', () => {
  it('日历确认后按起止日期提交，单日选择起止一致', async () => {
    const wrapper = mountSheet()
    const calendar = wrapper.findComponent({ name: 'VanCalendar' })

    calendar.vm.$emit('confirm', [new Date(2026, 11, 1), new Date(2026, 11, 18)])
    await nextTick()
    await buttonByText(wrapper, '确定').trigger('click')

    expect(wrapper.emitted('apply')?.[0]).toEqual([
      { status: 'all', startDate: '2026-12-01', endDate: '2026-12-18', submitted: 'all' },
    ])
  })

  it('重新打开面板时回显已生效的结算状态、日期与交单状态', async () => {
    const wrapper = mountSheet({
      show: false,
      status: 'settled',
      startDate: '2026-12-01',
      endDate: '2026-12-05',
      submitted: 'unsubmitted',
    })
    await wrapper.setProps({ show: true })

    expect(wrapper.text()).toContain('2026-12-01 至 2026-12-05')
    await buttonByText(wrapper, '确定').trigger('click')

    expect(wrapper.emitted('apply')?.[0]).toEqual([
      {
        status: 'settled',
        startDate: '2026-12-01',
        endDate: '2026-12-05',
        submitted: 'unsubmitted',
      },
    ])
  })

  it('清除日期后提交空范围，表示不限日期', async () => {
    const wrapper = mountSheet({
      startDate: '2026-12-01',
      endDate: '2026-12-05',
    })
    await wrapper.setProps({ show: false })
    await wrapper.setProps({ show: true })

    await buttonByText(wrapper, '清除').trigger('click')
    await buttonByText(wrapper, '确定').trigger('click')

    expect(wrapper.emitted('apply')?.[0]).toEqual([
      { status: 'all', startDate: '', endDate: '', submitted: 'all' },
    ])
  })
})

describe('一键清空', () => {
  it('点清空条件通知页面复位并关闭面板', async () => {
    const wrapper = mountSheet({
      startDate: '2026-12-01',
      endDate: '2026-12-05',
      submitted: 'submitted',
    })
    await wrapper.setProps({ show: false })
    await wrapper.setProps({ show: true })

    await buttonByText(wrapper, '清空条件').trigger('click')

    expect(wrapper.emitted('clear')).toHaveLength(1)
    expect(wrapper.emitted('update:show')?.[0]).toEqual([false])
    expect(wrapper.emitted('apply')).toBeUndefined()
  })
})
