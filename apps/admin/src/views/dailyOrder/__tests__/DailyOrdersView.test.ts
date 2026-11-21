import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, inject, nextTick, provide, ref } from 'vue'
import type { VNode } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { Order } from '@promo/shared/types'
import type { DailyOrderResult } from '../types'

const state = vi.hoisted(() => ({
  mobile: false,
  response: null as unknown,
  shouldFail: false,
}))

vi.mock('../../../composables/useIsMobile', () => ({
  useIsMobile: () => ({ isMobile: ref(state.mobile) }),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  put: vi.fn(),
}))

vi.mock('element-plus', () => ({
  ElMessage: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}))

vi.mock('../utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils')>()
  return { ...actual, downloadDailyOrdersExcel: vi.fn() }
})

import { ElMessage } from 'element-plus'
import { get, put } from '@promo/shared/utils/request'
import { downloadDailyOrdersExcel } from '../utils'
import DailyOrdersView from '../DailyOrdersView.vue'

const makeOrder = (overrides: Partial<Order> = {}): Order =>
  ({
    id: 'o_1',
    productId: 'p_1',
    userId: 'u_1',
    managerId: 'm_1',
    productName: '产品A',
    productPrice: 100,
    status: 'approved',
    createdAt: '2026-11-17T01:00:00.000Z',
    userName: '张三',
    userPhone: '13800138000',
    ...overrides,
  }) as Order

const makeResult = (date = '2026-11-17'): DailyOrderResult => ({
  date,
  timeField: 'createdAt',
  timeFieldLabel: '做单时间',
  groups: [
    {
      managerId: 'm_1',
      managerName: '经理甲',
      managerTeamName: '甲渠道',
      orderCount: 2,
      amount: 150,
      receivedCount: 0,
      prepayAmountCents: 4800,
      teams: [
        {
          teamName: '团队A',
          orderCount: 2,
          amount: 150,
          receivedCount: 0,
          prepayAmountCents: 4800,
          orders: [
            makeOrder(),
            makeOrder({
              id: 'o_2',
              productName: '产品B',
              productPrice: 50,
              status: 'rejected',
              userName: '李四',
              userPhone: '13900139000',
              createdAt: '2026-11-17T02:00:00.000Z',
            }),
          ],
        },
      ],
    },
  ],
  total: { orderCount: 2, amount: 150, receivedCount: 0, prepayAmountCents: 4800 },
})

const emptyResult = (date = '2026-11-17'): DailyOrderResult => ({
  date,
  timeField: 'createdAt',
  timeFieldLabel: '做单时间',
  groups: [],
  total: { orderCount: 0, amount: 0, receivedCount: 0, prepayAmountCents: 0 },
})

const ElDatePickerStub = defineComponent({
  name: 'ElDatePicker',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        class: 'date-picker-stub',
        value: props.modelValue,
        onInput: (event: Event) => {
          const value = (event.target as HTMLInputElement).value
          emit('update:modelValue', value)
          emit('change', value)
        },
      })
  },
})

const ElButtonStub = defineComponent({
  name: 'ElButton',
  props: { disabled: Boolean, loading: Boolean },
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

const ElEmptyStub = defineComponent({
  name: 'ElEmpty',
  props: { description: { type: String, default: '' } },
  setup(props) {
    return () => h('div', { class: 'el-empty-stub' }, props.description)
  },
})

const dropdownCommandKey = Symbol('dropdown-command')

const ElDropdownStub = defineComponent({
  name: 'ElDropdown',
  props: { disabled: Boolean },
  emits: ['command'],
  setup(_, { emit, slots }) {
    provide(dropdownCommandKey, (command: string) => emit('command', command))
    return () =>
      h('div', { class: 'el-dropdown-stub' }, [
        slots.default?.(),
        h('div', { class: 'el-dropdown-panel-stub' }, slots.dropdown?.()),
      ])
  },
})

const ElDropdownMenuStub = defineComponent({
  name: 'ElDropdownMenu',
  setup(_, { slots }) {
    return () => h('div', { class: 'el-dropdown-menu-stub' }, slots.default?.())
  },
})

const ElDropdownItemStub = defineComponent({
  name: 'ElDropdownItem',
  props: { command: { type: String, default: '' }, disabled: Boolean },
  setup(props, { slots }) {
    const run = inject<(command: string) => void>(dropdownCommandKey, () => undefined)
    return () =>
      h(
        'button',
        {
          type: 'button',
          class: 'el-dropdown-item-stub',
          'data-command': props.command,
          disabled: props.disabled,
          onClick: () => run(props.command),
        },
        slots.default?.()
      )
  },
})

const ElTableColumnStub = defineComponent({
  name: 'ElTableColumn',
  props: { label: { type: String, default: '' } },
  setup() {
    return () => h('div', { class: 'el-table-column-stub' })
  },
})

const ElDrawerStub = defineComponent({
  name: 'ElDrawer',
  props: {
    modelValue: Boolean,
    direction: { type: String, default: 'rtl' },
    size: { type: [String, Number], default: '30%' },
    withHeader: { type: Boolean, default: true },
    appendToBody: Boolean,
  },
  emits: ['update:modelValue'],
  setup(props, { slots }) {
    return () =>
      props.modelValue
        ? h('div', { class: 'el-drawer-stub' }, slots.default?.())
        : null
  },
})

const ElCalendarStub = defineComponent({
  name: 'ElCalendar',
  props: { modelValue: { type: Date, default: () => new Date() } },
  emits: ['update:modelValue'],
  setup(_, { slots }) {
    return () => {
      const cells: VNode[] = []
      for (const day of ['2026-11-17', '2026-11-18']) {
        const rendered = slots['date-cell']?.({ data: { day, type: 'current-month' } })
        if (rendered) cells.push(...rendered)
      }
      return h('div', { class: 'el-calendar-stub' }, cells)
    }
  },
})

const ElPopoverStub = defineComponent({
  name: 'ElPopover',
  props: {
    placement: { type: String, default: 'bottom' },
    width: { type: [String, Number], default: 150 },
    trigger: { type: String, default: 'click' },
    teleported: Boolean,
  },
  setup(_, { slots }) {
    const open = ref(false)
    return () =>
      h('div', { class: 'el-popover-stub' }, [
        h(
          'div',
          { class: 'el-popover-reference-stub', onClick: () => (open.value = !open.value) },
          slots.reference?.()
        ),
        open.value
          ? h('div', { class: 'el-popover-content-stub' }, slots.default?.())
          : null,
      ])
  },
})

const LoadFailedStub = defineComponent({
  name: 'LoadFailed',
  props: { message: String, retrying: Boolean },
  emits: ['retry'],
  setup(props) {
    return () => h('div', { class: 'load-failed-stub' }, props.message)
  },
})

const mountView = async () => {
  const wrapper = mount(DailyOrdersView, {
    global: {
      stubs: {
        ElDatePicker: ElDatePickerStub,
        ElButton: ElButtonStub,
        ElEmpty: ElEmptyStub,
        ElTag: defineComponent({ name: 'ElTag', setup: (_, { slots }) => () => h('span', slots.default?.()) }),
        ElIcon: defineComponent({ name: 'ElIcon', setup: (_, { slots }) => () => h('span', slots.default?.()) }),
        ElTable: defineComponent({
          name: 'ElTable',
          props: { data: { type: Array, default: () => [] } },
          setup(_, { slots }) {
            return () => h('div', { class: 'el-table-stub' }, slots.default?.())
          },
        }),
        ElTableColumn: ElTableColumnStub,
        ElDropdown: ElDropdownStub,
        ElDropdownMenu: ElDropdownMenuStub,
        ElDropdownItem: ElDropdownItemStub,
        ElDrawer: ElDrawerStub,
        ElCalendar: ElCalendarStub,
        ElPopover: ElPopoverStub,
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
  state.response = makeResult()
  state.shouldFail = false

  vi.mocked(get).mockReset()
  vi.mocked(get).mockImplementation(async (_url: string, params?: object) => {
    if (state.shouldFail) throw new Error('network error')
    const date = String((params as { date?: string } | undefined)?.date || '2026-11-17')
    return { code: 0, data: state.response || makeResult(date) } as never
  })

  vi.mocked(put).mockReset()
  vi.mocked(put).mockImplementation(async (url: string, body?: unknown) => ({
    code: 0,
    data: {
      orderId: url.split('/')[3],
      received: (body as { received?: boolean })?.received ?? false,
      receivedAt: '2026-11-17 10:00:00',
      receivedByName: '管理员甲',
    },
  }) as never)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('每日收单页面', () => {
  it('默认查询今天，切换日期后按新日期重新取数', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-17T02:00:00.000Z'))

    const wrapper = await mountView()
    expect(get).toHaveBeenCalledWith('/admin/daily-orders', { date: '2026-11-17' })

    state.response = makeResult('2026-11-10')
    await wrapper.find('.date-picker-stub').setValue('2026-11-10')
    await flushPromises()

    expect(get).toHaveBeenLastCalledWith('/admin/daily-orders', { date: '2026-11-10' })
    expect(wrapper.find('.summary-value').text()).toBe('2026-11-10')
    vi.useRealTimers()
  })

  it('移动端筛选区合并日期与导出，日期按钮直接展示当前日期', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-17T02:00:00.000Z'))
    state.mobile = true
    const wrapper = await mountView()

    expect(wrapper.find('.mobile-toolbar').exists()).toBe(true)
    // 移动端去掉「日期」标签，用日历图标 + 当前日期代替
    expect(wrapper.find('.toolbar-label').exists()).toBe(false)
    expect(wrapper.find('.date-picker-stub').exists()).toBe(false)
    expect(wrapper.find('.date-trigger').find('.date-trigger-icon').exists()).toBe(true)
    expect(wrapper.find('.date-trigger-text').text()).toBe('2026-11-17')
    // 导出按钮压缩为「图标 + 导出」，导出菜单口径不变
    expect(wrapper.find('.mobile-export-btn').text()).toContain('导出')
    expect(wrapper.findAll('.el-dropdown-item-stub').map((item) => item.text())).toEqual([
      '导出全部',
      '仅导出已收单',
    ])
    // 统计说明默认折叠，不在页面中占位
    expect(wrapper.find('.caliber-note').exists()).toBe(false)
    vi.useRealTimers()
  })

  it('移动端点击日期按钮弹出底部日期选择，选中后立即按新日期取数', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-17T02:00:00.000Z'))
    state.mobile = true
    const wrapper = await mountView()

    expect(wrapper.find('.el-drawer-stub').exists()).toBe(false)
    await wrapper.find('.date-trigger').trigger('click')

    const drawer = wrapper.find('.el-drawer-stub')
    expect(drawer.exists()).toBe(true)
    expect(drawer.find('.date-drawer-head').text()).toContain('选择日期')

    const days = drawer.findAll('.calendar-day')
    expect(days).toHaveLength(2)
    expect(days[0].classes()).toContain('is-active')

    state.response = makeResult('2026-11-18')
    await days[1].trigger('click')
    await flushPromises()

    expect(get).toHaveBeenLastCalledWith('/admin/daily-orders', { date: '2026-11-18' })
    expect(wrapper.find('.date-trigger-text').text()).toBe('2026-11-18')
    expect(wrapper.find('.summary-value').text()).toBe('2026-11-18')
    expect(wrapper.find('.el-drawer-stub').exists()).toBe(false)
  })

  it('移动端统计说明默认隐藏，点击后浮层展示原文案', async () => {
    state.mobile = true
    const wrapper = await mountView()

    expect(wrapper.find('.caliber-note').exists()).toBe(false)
    expect(wrapper.find('.note-trigger').text()).toContain('统计说明')

    await wrapper.find('.note-trigger').trigger('click')
    await nextTick()

    const content = wrapper.find('.el-popover-content-stub')
    expect(content.exists()).toBe(true)
    expect(content.text()).toContain('统计口径')
    expect(content.text()).toContain('createdAt，北京时间自然日')
    expect(content.text()).toContain('驳回单金额按 0 计')
  })

  it('渲染团队小计、经理小计与当日总计，并给出已收单数量', async () => {
    const wrapper = await mountView()

    expect(wrapper.find('.summary-card').text()).toContain('2 单')
    expect(wrapper.find('.summary-card').text()).toContain('总预付款')
    expect(wrapper.find('.summary-card').text()).toContain('¥48.00')
    expect(wrapper.find('.summary-card').text()).toContain('0 / 2 单')
    expect(wrapper.find('.manager-subtotal').text()).toContain('2 单')
    expect(wrapper.find('.manager-subtotal').text()).toContain('已收单 0')
    expect(wrapper.find('.manager-subtotal').text()).toContain('应发预付款')
    expect(wrapper.find('.manager-subtotal').text()).toContain('¥48.00')
    expect(wrapper.find('.team-subtotal').text()).toBe('小计 2 单 · 已收单 0 单 · 应发预付款 ¥48.00')
    expect(wrapper.find('.el-table-stub').exists()).toBe(true)
  })

  it('桌面表格提供已收单列与行内标记入口', async () => {
    const wrapper = await mountView()
    const labels = wrapper
      .findAllComponents(ElTableColumnStub)
      .map((column) => column.props('label'))

    expect(labels).toContain('已收单')
    expect(labels).toContain('操作')
  })

  it('无数据展示空态', async () => {
    state.response = emptyResult()
    const wrapper = await mountView()

    expect(wrapper.find('.el-empty-stub').text()).toBe('当日暂无做单数据')
    expect(wrapper.find('.summary-card').text()).toContain('总预付款')
    expect(wrapper.find('.summary-card').text()).toContain('¥0.00')
    expect(wrapper.find('.export-btn').attributes('disabled')).toBeDefined()
  })

  it('移动端用可折叠分组与卡片，展开后展示团队小计与明细', async () => {
    state.mobile = true
    const wrapper = await mountView()

    expect(wrapper.find('.el-table-stub').exists()).toBe(false)
    expect(wrapper.find('.collapse-header').exists()).toBe(true)
    expect(wrapper.findAll('.order-card')).toHaveLength(0)

    await wrapper.find('.collapse-header').trigger('click')
    await nextTick()

    expect(wrapper.find('.mobile-team-header').text()).toContain('团队：团队A')
    expect(wrapper.find('.mobile-team-header').text()).toContain('小计 2 单 · 已收单 0 单 · 应发预付款 ¥48.00')
    expect(wrapper.findAll('.order-card')).toHaveLength(2)
  })

  it('移动端左滑菜单标记已收单后即时刷新角标与计数，可再次取消', async () => {
    state.mobile = true
    const wrapper = await mountView()
    await wrapper.find('.collapse-header').trigger('click')
    await nextTick()

    const action = wrapper.findAll('.swipe-action')[0]
    expect(action.text()).toBe('标记已收单')
    expect(wrapper.findAll('.swipe-action')[0].classes()).toContain('is-received')

    await action.trigger('click')
    await flushPromises()

    expect(put).toHaveBeenCalledWith('/admin/daily-orders/o_1/received', { received: true })
    expect(wrapper.find('.summary-card').text()).toContain('1 / 2 单')
    expect(wrapper.find('.mobile-team-header').text()).toContain('已收单 1 单')
    expect(wrapper.find('.order-card').text()).toContain('已收单')
    expect(wrapper.findAll('.swipe-action')[0].text()).toBe('取消标记')

    await wrapper.findAll('.swipe-action')[0].trigger('click')
    await flushPromises()

    expect(put).toHaveBeenLastCalledWith('/admin/daily-orders/o_1/received', { received: false })
    expect(wrapper.find('.summary-card').text()).toContain('0 / 2 单')
    expect(wrapper.find('.mobile-team-header').text()).toContain('已收单 0 单')
    expect(wrapper.findAll('.swipe-action')[0].text()).toBe('标记已收单')
  })

  it('导出菜单提供「导出全部」与「仅导出已收单」，按所选口径导出', async () => {
    state.response = makeResult()
    const result = state.response as DailyOrderResult
    result.total.receivedCount = 1
    result.groups[0].receivedCount = 1
    result.groups[0].teams[0].receivedCount = 1
    result.groups[0].teams[0].orders[0].received = true

    const wrapper = await mountView()
    const items = wrapper.findAll('.el-dropdown-item-stub')
    expect(items.map((item) => item.text())).toEqual(['导出全部', '仅导出已收单'])

    await items[0].trigger('click')
    await flushPromises()
    expect(downloadDailyOrdersExcel).toHaveBeenLastCalledWith(expect.anything(), { scope: 'all' })

    await wrapper.findAll('.el-dropdown-item-stub')[1].trigger('click')
    await flushPromises()
    expect(downloadDailyOrdersExcel).toHaveBeenLastCalledWith(expect.anything(), { scope: 'received' })
  })

  it('仅已收单但当日无标记数据时给出空结果提示且不导出', async () => {
    const wrapper = await mountView()

    await wrapper.findAll('.el-dropdown-item-stub')[1].trigger('click')
    await flushPromises()

    expect(downloadDailyOrdersExcel).not.toHaveBeenCalled()
    expect(ElMessage.info).toHaveBeenCalledWith('当日暂无已收单数据，无法按已收单导出')
  })

  it('接口失败展示失败态', async () => {
    state.shouldFail = true
    const wrapper = await mountView()

    expect(wrapper.find('.load-failed-stub').text()).toBe('每日收单数据加载失败')
  })
})
