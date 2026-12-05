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
  rawDate: false,
}))

vi.mock('@promo/shared/composables/useIsMobile', () => ({
  useIsMobile: () => ({ isMobile: ref(state.mobile) }),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
}))

vi.mock('element-plus', () => ({
  ElMessage: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
  ElMessageBox: {
    confirm: vi.fn(),
  },
}))

vi.mock('../utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils')>()
  return { ...actual, downloadDailyOrdersExcel: vi.fn(), downloadPrepayPaidExcel: vi.fn() }
})

import { ElMessage, ElMessageBox } from 'element-plus'
import { get, post, put } from '@promo/shared/utils/request'
import {
  DAILY_ORDER_MODE_STORAGE_KEY,
  downloadDailyOrdersExcel,
  downloadPrepayPaidExcel,
  prepayRatioView,
  todayDate,
} from '../utils'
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

const multiManagerResult = (date = '2026-11-17'): DailyOrderResult => ({
  date,
  timeField: 'createdAt',
  timeFieldLabel: '做单时间',
  groups: [
    {
      managerId: 'm_1',
      managerName: '经理甲',
      managerTeamName: '甲渠道',
      orderCount: 1,
      amount: 100,
      receivedCount: 1,
      prepayAmountCents: 3000,
      teams: [
        {
          teamName: '团队A',
          orderCount: 1,
          amount: 100,
          receivedCount: 1,
          prepayAmountCents: 3000,
          orders: [makeOrder({ id: 'a_1', received: true, receivedAt: '2026-11-17 10:00:00' })],
        },
      ],
    },
    {
      managerId: 'm_2',
      managerName: '经理乙',
      managerTeamName: '乙渠道',
      orderCount: 1,
      amount: 50,
      receivedCount: 0,
      prepayAmountCents: 1500,
      teams: [
        {
          teamName: '团队A',
          orderCount: 1,
          amount: 50,
          receivedCount: 0,
          prepayAmountCents: 1500,
          orders: [makeOrder({ id: 'b_1', productName: '产品B', managerId: 'm_2' })],
        },
      ],
    },
  ],
  total: { orderCount: 2, amount: 150, receivedCount: 1, prepayAmountCents: 4500 },
})

/** 团队A 两单已收单：一单预付待打款、一单已打款 */
const prepayPendingResult = (date = '2026-11-17'): DailyOrderResult => {
  const result = makeResult(date)
  const team = result.groups[0].teams[0]
  team.orders = [
    makeOrder({
      id: 'o_1',
      received: true,
      commission: {
        prepay: { settlementId: 'cs_1', amountCents: 3000, status: 'pending' },
        tail: null,
        settled: false,
        prepayRatio: 30,
      },
    }),
    makeOrder({
      id: 'o_2',
      received: true,
      commission: {
        prepay: { settlementId: 'cs_2', amountCents: 2000, status: 'paid' },
        tail: null,
        settled: false,
        prepayRatio: 30,
      },
    }),
  ]
  return result
}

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
        ElDialog: defineComponent({
          name: 'ElDialog',
          props: { modelValue: Boolean, title: { type: String, default: '' }, width: { type: String, default: '' } },
          setup(props, { slots }) {
            return () =>
              props.modelValue
                ? h('div', { class: 'el-dialog-stub' }, [
                    h('div', { class: 'el-dialog-title-stub' }, props.title),
                    slots.default?.(),
                    slots.footer?.(),
                  ])
                : null
          },
        }),
        ElCalendar: ElCalendarStub,
        ElPopover: ElPopoverStub,
        ElImage: defineComponent({ name: 'ElImage', setup: () => () => h('img') }),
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
  localStorage.clear()
  state.mobile = false
  state.response = null
  state.shouldFail = false
  state.rawDate = false

  vi.mocked(get).mockReset()
  vi.mocked(get).mockImplementation(async (_url: string, params?: object) => {
    if (state.shouldFail) throw new Error('network error')
    const date = String((params as { date?: string } | undefined)?.date || '2026-11-17')
    const base = (state.response as DailyOrderResult | null) || makeResult(date)
    // 默认让服务端回显日期与请求一致；rawDate=true 时用于验证日期不一致的防御逻辑
    return { code: 0, data: state.rawDate ? base : { ...base, date } } as never
  })

  vi.mocked(downloadPrepayPaidExcel).mockReset()
  vi.mocked(post).mockReset()
  vi.mocked(post).mockResolvedValue({
    code: 0,
    data: {
      date: '2026-11-17',
      teamName: '团队A',
      managerId: '',
      paidCount: 1,
      paidAmountCents: 3000,
      paid: [
        {
          settlementId: 'cs_1',
          orderId: 'o_1',
          amountCents: 3000,
          paidAt: '2026-11-22 10:00:00',
        },
      ],
      skipped: [],
    },
  } as never)
  vi.mocked(ElMessageBox.confirm).mockResolvedValue('confirm' as never)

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
  vi.restoreAllMocks()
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

  it('响应日期与所选日期不一致时不展示数据（2.9）', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-17T02:00:00.000Z'))
    state.rawDate = true
    state.response = makeResult('2026-11-10')

    await mountView()

    expect(ElMessage.error).toHaveBeenCalledWith('返回数据与所选日期不一致，请重新刷新')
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

  it('桌面表格提供已收单列、备注列与行内标记入口', async () => {
    const wrapper = await mountView()
    const labels = wrapper
      .findAllComponents(ElTableColumnStub)
      .map((column) => column.props('label'))

    expect(labels).toContain('备注')
    expect(labels).toContain('已收单')
    expect(labels).toContain('当天预付比例')
    expect(labels).toContain('操作')
  })

  it('当天预付比例使用快照值，并标注未开启与作废状态', () => {
    expect(prepayRatioView(makeOrder({ received: true, commission: { prepayRatio: 30, prepay: { settlementId: 'cs_1', amountCents: 3000, status: 'canceled' }, tail: null, settled: false } }))).toEqual({
      text: '30%',
      hint: '已作废',
      enabled: true,
    })
    expect(prepayRatioView(makeOrder({ received: true, commission: { prepayRatio: 33.33, prepay: { settlementId: 'cs_2', amountCents: 3333, status: 'pending' }, tail: null, settled: false } }))).toEqual({
      text: '33.33%',
      hint: '',
      enabled: true,
    })
    expect(prepayRatioView(makeOrder({ commission: { prepayRatio: null, prepay: null, tail: null, settled: false } })).text).toBe('未开启')
    expect(prepayRatioView(makeOrder({ commission: { prepayRatio: 0, prepay: null, tail: null, settled: false } })).text).toBe('未开启')
    expect(prepayRatioView(makeOrder({ received: false, commission: { prepayRatio: 30, prepay: null, tail: null, settled: false } }))).toEqual({
      text: '30%',
      hint: '未收单',
      enabled: true,
    })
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
    expect(wrapper.find('.order-card').text()).toContain('预付比例')
    expect(wrapper.find('.order-card').text()).toContain('未开启')
  })

  it('移动端左滑菜单标记已收单：弹窗填写备注后提交，并可再次取消', async () => {
    state.mobile = true
    const wrapper = await mountView()
    await wrapper.find('.collapse-header').trigger('click')
    await nextTick()

    const action = wrapper.findAll('.swipe-action')[0]
    expect(action.text()).toBe('标记已收单')
    expect(wrapper.findAll('.swipe-action')[0].classes()).toContain('is-received')

    // 标记已收单先弹出备注弹窗，不会直接提交
    await action.trigger('click')
    await flushPromises()
    expect(put).not.toHaveBeenCalled()
    expect(wrapper.find('.el-dialog-stub').exists()).toBe(true)

    await wrapper.find('textarea.remark-input').setValue('复合码子任务A')
    await wrapper.find('.remark-save-btn').trigger('click')
    await flushPromises()

    expect(put).toHaveBeenCalledWith('/admin/daily-orders/o_1/received', {
      received: true,
      remark: '复合码子任务A',
    })
    expect(wrapper.find('.el-dialog-stub').exists()).toBe(false)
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

  it('移动端卡片可单独编辑备注，走备注接口且不改变收单状态', async () => {
    state.mobile = true
    state.response = (() => {
      const result = makeResult()
      result.groups[0].teams[0].orders[0].remark = '旧备注'
      return result
    })()
    const wrapper = await mountView()
    await wrapper.find('.collapse-header').trigger('click')
    await nextTick()

    expect(wrapper.find('.card-remark-btn').text()).toBe('旧备注')
    await wrapper.find('.card-remark-btn').trigger('click')
    await flushPromises()

    const textarea = wrapper.find('textarea.remark-input')
    expect((textarea.element as HTMLTextAreaElement).value).toBe('旧备注')
    await textarea.setValue('新备注')
    await wrapper.find('.remark-save-btn').trigger('click')
    await flushPromises()

    expect(put).toHaveBeenCalledWith('/admin/daily-orders/o_1/remark', { remark: '新备注' })
    expect(wrapper.find('.card-remark-btn').text()).toBe('新备注')
    expect(wrapper.find('.summary-card').text()).toContain('0 / 2 单')
  })

  it('桌面团队筛选互斥切换且只影响列表行，不改变小计与应发合计', async () => {
    const result = makeResult()
    result.groups[0].teams[0].orders[0].received = true
    result.groups[0].teams[0].receivedCount = 1
    result.groups[0].receivedCount = 1
    result.total.receivedCount = 1
    state.response = result

    const wrapper = await mountView()
    const tableData = () => wrapper.findComponent({ name: 'ElTable' }).props('data') as Order[]

    expect(tableData()).toHaveLength(2)
    const buttons = wrapper.findAll('.team-filter-btn')
    expect(buttons.map((button) => button.text())).toEqual(['只看已收单', '只看未收单', '只看已交单', '只看未交单'])
    expect(buttons[0].classes()).not.toContain('active')
    expect(wrapper.find('.team-stat-hint').exists()).toBe(false)

    await buttons[0].trigger('click')
    await nextTick()

    expect(wrapper.findAll('.team-filter-btn')[0].classes()).toContain('active')
    expect(wrapper.findAll('.team-filter-btn')[1].classes()).not.toContain('active')
    expect(tableData()).toHaveLength(1)
    expect(tableData()[0].id).toBe('o_1')
    // 汇总始终按团队全部订单计算，不随筛选变化
    expect(wrapper.find('.team-subtotal').text()).toBe(
      '小计 2 单 · 已收单 1 单 · 应发预付款 ¥48.00 · 按全部订单统计'
    )
    expect(wrapper.find('.team-stat-hint').text()).toBe('· 按全部订单统计')

    // 互斥：切到未收单，已收单按钮自动取消
    await wrapper.findAll('.team-filter-btn')[1].trigger('click')
    await nextTick()
    expect(wrapper.findAll('.team-filter-btn')[1].classes()).toContain('active')
    expect(wrapper.findAll('.team-filter-btn')[0].classes()).not.toContain('active')
    expect(tableData()).toHaveLength(1)
    expect(tableData()[0].id).toBe('o_2')

    // 再点当前选中项回到全部
    await wrapper.findAll('.team-filter-btn')[1].trigger('click')
    await nextTick()
    expect(wrapper.findAll('.team-filter-btn')[1].classes()).not.toContain('active')
    expect(tableData()).toHaveLength(2)
    expect(wrapper.find('.team-stat-hint').exists()).toBe(false)
    expect(wrapper.find('.team-subtotal').text()).toBe('小计 2 单 · 已收单 1 单 · 应发预付款 ¥48.00')
  })

  it('桌面团队筛选无匹配订单时展示空态而非空白表格', async () => {
    const wrapper = await mountView()

    await wrapper.findAll('.team-filter-btn')[0].trigger('click')
    await nextTick()

    expect(wrapper.find('.el-table-stub').exists()).toBe(false)
    expect(wrapper.find('.team-empty').text()).toBe('该分组暂无已收单订单')

    // 按钮仍可点击，再点一次回到全部
    await wrapper.findAll('.team-filter-btn')[0].trigger('click')
    await nextTick()
    expect(wrapper.find('.team-empty').exists()).toBe(false)
    expect(wrapper.find('.el-table-stub').exists()).toBe(true)
  })

  it('移动端团队筛选可隐藏/显示卡片，并在无匹配时给出空态', async () => {
    state.mobile = true
    const wrapper = await mountView()
    await wrapper.find('.collapse-header').trigger('click')
    await nextTick()

    expect(wrapper.findAll('.order-card')).toHaveLength(2)
    expect(wrapper.findAll('.team-filter-btn')).toHaveLength(4)

    await wrapper.findAll('.team-filter-btn')[0].trigger('click')
    await nextTick()

    expect(wrapper.findAll('.order-card')).toHaveLength(0)
    expect(wrapper.find('.team-empty').text()).toBe('该分组暂无已收单订单')
    expect(wrapper.find('.mobile-team-header').text()).toContain('小计 2 单 · 已收单 0 单 · 应发预付款 ¥48.00')
    expect(wrapper.find('.mobile-team-header').text()).toContain('按全部订单统计')

    await wrapper.findAll('.team-filter-btn')[0].trigger('click')
    await nextTick()
    expect(wrapper.find('.team-empty').exists()).toBe(false)
    expect(wrapper.findAll('.order-card')).toHaveLength(2)
  })

  it('默认交单模式按渠道→团队分组，切到预付模式后反转为团队→渠道且不重新请求', async () => {
    state.response = multiManagerResult()
    const wrapper = await mountView()
    const calls = vi.mocked(get).mock.calls.length

    // 交单模式：一级为渠道经理，二级为团队
    const cards = wrapper.findAll('.manager-card')
    expect(cards).toHaveLength(2)
    expect(cards[0].find('.manager-name').text()).toBe('经理甲')
    expect(cards[0].find('.team-name').text()).toBe('团队：团队A')
    expect(wrapper.findAll('.mode-btn')[0].classes()).toContain('active')

    await wrapper.findAll('.mode-btn')[1].trigger('click')
    await nextTick()

    // 预付模式：同名团队跨渠道合并，一级为团队，二级为渠道
    expect(vi.mocked(get).mock.calls.length).toBe(calls)
    const prepayCards = wrapper.findAll('.manager-card')
    expect(prepayCards).toHaveLength(1)
    expect(prepayCards[0].find('.manager-name').text()).toBe('团队A')
    expect(prepayCards[0].findAll('.team-name').map((node) => node.text())).toEqual([
      '渠道：经理甲',
      '渠道：经理乙',
    ])
    // 团队合计按全部渠道汇总，金额口径不变
    expect(prepayCards[0].find('.manager-subtotal').text()).toContain('2 单')
    expect(prepayCards[0].find('.manager-subtotal').text()).toContain('已收单 1')
    expect(prepayCards[0].find('.manager-subtotal').text()).toContain('¥45.00')
    // 团队级筛选放在一级团队行，渠道行不再重复
    expect(prepayCards[0].find('.manager-header .team-filter').exists()).toBe(true)
    expect(prepayCards[0].find('.team-header .team-filter').exists()).toBe(false)

    await wrapper.findAll('.mode-btn')[0].trigger('click')
    await nextTick()
    expect(wrapper.findAll('.manager-card')).toHaveLength(2)
  })

  it('恢复上次排序视角，并在切换时写入本地记忆', async () => {
    localStorage.setItem(DAILY_ORDER_MODE_STORAGE_KEY, 'prepay')
    state.response = multiManagerResult()
    const wrapper = await mountView()

    // 直接以预付模式打开：一级为团队
    expect(wrapper.findAll('.mode-btn')[1].classes()).toContain('active')
    expect(wrapper.findAll('.manager-card')[0].find('.manager-name').text()).toBe('团队A')

    await wrapper.findAll('.mode-btn')[0].trigger('click')
    await nextTick()
    expect(localStorage.getItem(DAILY_ORDER_MODE_STORAGE_KEY)).toBe('submit')
  })

  it('非法记忆值不影响页面，按默认交单模式打开', async () => {
    localStorage.setItem(DAILY_ORDER_MODE_STORAGE_KEY, 'legacy-mode')
    state.response = multiManagerResult()
    const wrapper = await mountView()

    expect(wrapper.findAll('.mode-btn')[0].classes()).toContain('active')
    expect(wrapper.findAll('.manager-card')[0].find('.manager-name').text()).toBe('经理甲')
  })

  it('仅预付模式在团队头展示脱敏收款信息，交单模式不展示', async () => {
    const result = makeResult()
    result.groups[0].teams[0].teamUserId = 'u_team'
    result.groups[0].teams[0].payment = {
      teamUserId: 'u_team',
      contactName: '张三',
      payMethod: 'alipay',
      payMethodLabel: '支付宝',
      alipayAccountMasked: '138****8000',
      cardNoMasked: '**** **** **** 7890',
      hasAlipayQr: true,
      hasWechatQr: false,
    }
    state.response = result
    const wrapper = await mountView()

    // 交单模式只有渠道→团队，不出现收款信息
    expect(wrapper.find('.team-payment').exists()).toBe(false)

    await wrapper.findAll('.mode-btn')[1].trigger('click')
    await nextTick()

    const card = wrapper.find('.manager-card')
    const paymentText = card.find('.team-payment').text()
    expect(paymentText).toContain('张三')
    expect(paymentText).toContain('支付宝 138****8000')
    expect(paymentText).not.toContain('卡号/备注')
    expect(paymentText).toContain('查看完整')
    expect(paymentText).not.toContain('13800138000')
    // 团队筛选仍保留
    expect(card.find('.manager-header .team-filter').exists()).toBe(true)
  })

  it('移动端预付模式同样在团队头展示收款信息', async () => {
    state.mobile = true
    const result = makeResult()
    result.groups[0].teams[0].teamUserId = 'u_team'
    result.groups[0].teams[0].payment = {
      teamUserId: 'u_team',
      contactName: '张三',
      payMethod: 'alipay',
      payMethodLabel: '支付宝',
      alipayAccountMasked: '138****8000',
      cardNoMasked: '',
      hasAlipayQr: false,
      hasWechatQr: true,
    }
    state.response = result
    const wrapper = await mountView()

    await wrapper.findAll('.mode-btn')[1].trigger('click')
    await nextTick()

    const payment = wrapper.find('.mobile-section-filter .team-payment')
    expect(payment.exists()).toBe(true)
    expect(payment.text()).toContain('支付宝 138****8000')
    expect(payment.text()).toContain('微信码')
  })

  it('预付模式下团队筛选跨渠道生效，小计仍按全部订单统计', async () => {
    state.response = multiManagerResult()
    const wrapper = await mountView()

    await wrapper.findAll('.mode-btn')[1].trigger('click')
    await nextTick()

    const card = () => wrapper.findAll('.manager-card')[0]
    expect(card().findAll('.team-block')).toHaveLength(2)

    // 只看已收单：仅保留经理甲渠道，团队合计不变
    await card().findAll('.manager-header .team-filter-btn')[0].trigger('click')
    await nextTick()

    expect(card().findAll('.team-block')).toHaveLength(1)
    expect(card().findAll('.team-name')[0].text()).toBe('渠道：经理甲')
    expect(card().find('.manager-subtotal').text()).toContain('2 单')
    expect(card().find('.manager-subtotal').text()).toContain('已收单 1')
    expect(card().find('.manager-subtotal').text()).toContain('¥45.00')
    expect(card().find('.team-stat-hint').text()).toBe('· 按全部订单统计')

    // 只看未收单：切换到经理乙渠道
    await card().findAll('.manager-header .team-filter-btn')[1].trigger('click')
    await nextTick()
    expect(card().findAll('.team-name').map((node) => node.text())).toEqual(['渠道：经理乙'])

    // 再点一次回到全部
    await card().findAll('.manager-header .team-filter-btn')[1].trigger('click')
    await nextTick()
    expect(card().findAll('.team-block')).toHaveLength(2)
  })

  it('预付模式下团队无匹配订单时展示整组空态', async () => {
    const result = multiManagerResult()
    result.groups[0].teams[0].orders[0].received = false
    result.groups[0].teams[0].receivedCount = 0
    result.groups[0].receivedCount = 0
    result.total.receivedCount = 0
    state.response = result

    const wrapper = await mountView()
    await wrapper.findAll('.mode-btn')[1].trigger('click')
    await nextTick()

    await wrapper.findAll('.manager-card')[0].findAll('.manager-header .team-filter-btn')[0].trigger('click')
    await nextTick()

    expect(wrapper.find('.section-empty').text()).toBe('该分组暂无已收单订单')
    expect(wrapper.findAll('.team-block')).toHaveLength(0)
    expect(wrapper.find('.manager-subtotal').text()).toContain('2 单')
    expect(wrapper.find('.manager-subtotal').text()).toContain('¥45.00')
  })

  it('移动端展示视角切换，切换后折叠分组按新层级重排且不影响日期筛选', async () => {
    state.mobile = true
    state.response = multiManagerResult()
    const wrapper = await mountView()
    const calls = vi.mocked(get).mock.calls.length

    expect(wrapper.find('.mode-switch').exists()).toBe(true)
    expect(wrapper.find('.date-trigger').exists()).toBe(true)
    expect(wrapper.findAll('.mode-btn').map((button) => button.text())).toEqual(['交单模式', '预付模式'])
    expect(wrapper.findAll('.collapse-header')).toHaveLength(2)

    await wrapper.findAll('.mode-btn')[1].trigger('click')
    await nextTick()

    expect(vi.mocked(get).mock.calls.length).toBe(calls)
    const headers = wrapper.findAll('.collapse-header')
    expect(headers).toHaveLength(1)
    expect(headers[0].find('.manager-name').text()).toBe('团队A')

    await headers[0].trigger('click')
    await nextTick()
    expect(wrapper.findAll('.mobile-team-header .team-name').map((node) => node.text())).toEqual([
      '渠道：经理甲',
      '渠道：经理乙',
    ])
    // 移动端筛选位于团队一级分组，可正常使用
    expect(wrapper.findAll('.mobile-team-header .team-filter')).toHaveLength(0)
    await wrapper.findAll('.mobile-section-filter .team-filter-btn')[0].trigger('click')
    await nextTick()
    expect(wrapper.findAll('.mobile-team')).toHaveLength(1)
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
    expect(downloadDailyOrdersExcel).toHaveBeenLastCalledWith(expect.anything(), {
      scope: 'all',
      mode: 'submit',
      filters: {},
      filterLabel: undefined,
    })

    await wrapper.findAll('.el-dropdown-item-stub')[1].trigger('click')
    await flushPromises()
    expect(downloadDailyOrdersExcel).toHaveBeenLastCalledWith(expect.anything(), {
      scope: 'received',
      mode: 'submit',
      filters: {},
      filterLabel: undefined,
    })
  })

  it('导出传递当前排序视角、团队筛选与筛选说明', async () => {
    state.response = multiManagerResult()
    const wrapper = await mountView()

    await wrapper.findAll('.mode-btn')[1].trigger('click')
    await nextTick()
    await wrapper.findAll('.manager-card')[0].findAll('.manager-header .team-filter-btn')[0].trigger('click')
    await nextTick()

    await wrapper.findAll('.el-dropdown-item-stub')[0].trigger('click')
    await flushPromises()

    expect(downloadDailyOrdersExcel).toHaveBeenLastCalledWith(expect.anything(), {
      scope: 'all',
      mode: 'prepay',
      filters: { 'prepay:团队A': 'received' },
      filterLabel: '团队A：只看已收单',
    })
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

  it('移动端下拉刷新沿用当前日期、视角与团队筛选重新取数', async () => {
    state.mobile = true
    state.response = multiManagerResult()
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: true,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) as unknown as MediaQueryList
    )

    const wrapper = await mountView()
    // 切到预付模式并按团队筛选，等待下拉刷新后校验这些状态未被重置
    await wrapper.findAll('.mode-btn')[1].trigger('click')
    await nextTick()
    await wrapper.find('.collapse-header').trigger('click')
    await nextTick()
    await wrapper.findAll('.mobile-section-filter .team-filter-btn')[0].trigger('click')
    await nextTick()
    expect(wrapper.findAll('.mobile-team')).toHaveLength(1)
    expect(wrapper.findAll('.collapse-header')).toHaveLength(1)
    expect(wrapper.findAll('.mode-btn')[1].classes()).toContain('active')

    const callsBefore = vi.mocked(get).mock.calls
    const callBefore = callsBefore[callsBefore.length - 1]
    const root = wrapper.find('.daily-orders')
    await root.trigger('touchstart', { touches: [{ clientX: 0, clientY: 0 }] })
    await root.trigger('touchmove', { touches: [{ clientX: 0, clientY: 160 }] })
    expect(wrapper.find('.pull-refresh').text()).toBe('松开刷新')
    await root.trigger('touchend')
    await flushPromises()

    // 沿用当前日期重新取数
    const callsAfter = vi.mocked(get).mock.calls
    expect(callsAfter[callsAfter.length - 1]).toEqual(callBefore)
    // 视角、团队筛选与展开状态均保留
    expect(wrapper.findAll('.mode-btn')[1].classes()).toContain('active')
    expect(wrapper.findAll('.mobile-team')).toHaveLength(1)
    expect(wrapper.findAll('.collapse-header')).toHaveLength(1)
    expect(wrapper.find('.pull-refresh').text()).toBe('')
  })

  it('桌面端按团队展示批量预付打款，只统计待打款且带渠道经理', async () => {
    state.response = prepayPendingResult()
    const wrapper = await mountView()

    const btn = wrapper.find('.team-header .batch-pay-btn')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toBe('批量打款预付 1')

    await btn.trigger('click')
    await flushPromises()

    expect(ElMessageBox.confirm).toHaveBeenCalledWith(
      expect.any(String),
      '批量标记预付已打款',
      expect.objectContaining({ confirmButtonText: '确认打款并导出' })
    )
    expect(post).toHaveBeenCalledWith('/admin/daily-orders/prepay-batch-paid', {
      date: todayDate(),
      teamName: '团队A',
      managerId: 'm_1',
    })
    expect(ElMessage.success).toHaveBeenCalledWith('已标记 1 笔预付为已打款')
    // 只导出本次实际打款成功的明细，订单信息来自当前页面数据
    expect(downloadPrepayPaidExcel).toHaveBeenCalledWith(
      expect.objectContaining({
        date: todayDate(),
        teamName: '团队A',
        paid: [
          expect.objectContaining({ orderId: 'o_1', amountCents: 3000 }),
        ],
        orders: expect.arrayContaining([expect.objectContaining({ id: 'o_1' })]),
      })
    )
    // 成功后按当前筛选状态重新取数
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('导出失败不影响已完成的打款，仅提示导出未成功', async () => {
    state.response = prepayPendingResult()
    vi.mocked(downloadPrepayPaidExcel).mockRejectedValueOnce(new Error('export failed'))
    const wrapper = await mountView()

    await wrapper.find('.team-header .batch-pay-btn').trigger('click')
    await flushPromises()

    expect(ElMessage.success).toHaveBeenCalledWith('已标记 1 笔预付为已打款')
    expect(ElMessage.error).toHaveBeenCalledWith('打款已完成，但明细导出失败，请稍后重试')
    // 打款成功后仍刷新页面数据
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('移动端预付模式按团队批量打款，不限定渠道经理', async () => {
    state.mobile = true
    state.response = prepayPendingResult()
    const wrapper = await mountView()

    await wrapper.findAll('.mode-btn')[1].trigger('click')
    await nextTick()

    const btn = wrapper.find('.mobile-section-filter .batch-pay-btn')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toBe('批量打款预付 1')

    await btn.trigger('click')
    await flushPromises()

    expect(post).toHaveBeenCalledWith('/admin/daily-orders/prepay-batch-paid', {
      date: todayDate(),
      teamName: '团队A',
      managerId: '',
    })
  })

  it('没有待打款预付时不展示批量按钮', async () => {
    const wrapper = await mountView()

    expect(wrapper.find('.batch-pay-btn').exists()).toBe(false)
  })

  it('桌面端下拉手势不触发刷新', async () => {
    const wrapper = await mountView()
    const callsBefore = vi.mocked(get).mock.calls.length

    const root = wrapper.find('.daily-orders')
    await root.trigger('touchstart', { touches: [{ clientX: 0, clientY: 0 }] })
    await root.trigger('touchmove', { touches: [{ clientX: 0, clientY: 160 }] })
    await root.trigger('touchend')
    await flushPromises()

    expect(vi.mocked(get).mock.calls.length).toBe(callsBefore)
  })
})
