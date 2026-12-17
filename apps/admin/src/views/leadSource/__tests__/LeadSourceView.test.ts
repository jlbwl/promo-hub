/* eslint-disable vue/one-component-per-file -- 测试内联 Element Plus 桩组件，不是真实页面组件 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, inject, provide, type ComputedRef } from 'vue'
import { config, flushPromises, mount, type DOMWrapper } from '@vue/test-utils'

// 让 `ElCard: true` 这类自动桩保留默认插槽，否则整页内容都会被吞掉
config.global.renderStubDefaultSlot = true

/**
 * AI 获客线索页的跟进闭环：筛选、状态 Tag、抽屉时间轴、提交后刷新、修改状态。
 * 页面只消费 promo API，跟进状态与记录来自 growth（已在 api.ts 集中封装）。
 */

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

vi.mock('@promo/shared/utils/errors', () => ({
  getErrorMessage: (error: unknown, fallback: string) =>
    (error as Error)?.message || fallback,
}))

const FOLLOW_STATUS_OPTIONS = vi.hoisted(() => [
  { value: 0, label: '待跟进', tagType: 'danger' },
  { value: 1, label: '跟进中', tagType: 'primary' },
  { value: 2, label: '已转化', tagType: 'success' },
  { value: 3, label: '已流失', tagType: 'info' },
])

vi.mock('../api', () => ({
  FOLLOW_STATUS_OPTIONS,
  FOLLOW_TYPE_OPTIONS: ['电话', '微信', '其他'],
  fetchLeadSources: vi.fn(),
  fetchLeadFollowLogs: vi.fn(),
  submitLeadFollow: vi.fn(),
  updateLeadFollowStatus: vi.fn(),
  revealLeadPhone: vi.fn(),
  revokeLead: vi.fn(),
}))

import { ElMessage } from 'element-plus'
import {
  fetchLeadFollowLogs,
  fetchLeadSources,
  submitLeadFollow,
  updateLeadFollowStatus,
  type LeadSourceItem,
} from '../api'
import LeadSourceView from '../LeadSourceView.vue'

function makeRow(overrides: Partial<LeadSourceItem> = {}): LeadSourceItem {
  return {
    leadId: 'lead_1',
    phoneMasked: '138****4400',
    channel: 'douyin',
    campaignId: 'cmp_1',
    status: 'verified',
    firstTouch: true,
    registered: false,
    firstOrder: false,
    canReveal: true,
    followStatus: 0,
    lastFollowTime: '',
    consentAt: '2026-12-17 09:00:00',
    registeredAt: '',
    createdAt: '2026-12-17 09:00:00',
    ...overrides,
  }
}

const ROWS: LeadSourceItem[] = [
  makeRow({ leadId: 'lead_1', followStatus: 0, lastFollowTime: '' }),
  makeRow({
    leadId: 'lead_2',
    followStatus: 1,
    lastFollowTime: '2026-12-17 10:00:00',
    phoneMasked: '138****4401',
  }),
  makeRow({ leadId: 'lead_3', followStatus: 2, phoneMasked: '138****4402' }),
  makeRow({ leadId: 'lead_4', followStatus: 3, phoneMasked: '138****4403' }),
]

const LOGS = [
  {
    id: 'fwl_new',
    leadId: 'lead_1',
    followType: '微信',
    content: '第二次跟进：已加微信',
    nextFollowTime: '2026-12-20 10:30:00',
    createdBy: '渠道经理',
    createdAt: '2026-12-17 15:00:00',
  },
  {
    id: 'fwl_old',
    leadId: 'lead_1',
    followType: '电话',
    content: '第一次跟进：客户想了解结算周期',
    nextFollowTime: '',
    createdBy: '渠道经理',
    createdAt: '2026-12-16 09:00:00',
  },
]

const ElTableStub = defineComponent({
  props: { data: { type: Array, default: () => [] } },
  setup(props, { slots }) {
    provide(
      'tableRows',
      computed(() => props.data as LeadSourceItem[])
    )
    return () => h('div', { class: 'el-table-stub' }, slots.default?.())
  },
})

const ElTableColumnStub = defineComponent({
  props: { label: { type: String, default: '' } },
  setup(props, { slots }) {
    const rows = inject<ComputedRef<LeadSourceItem[]>>('tableRows', computed(() => []))
    return () =>
      h(
        'div',
        { class: 'el-table-column-stub', 'data-label': props.label },
        rows.value.flatMap((row) => (slots.default ? [slots.default({ row })] : []))
      )
  },
})

const ElTagStub = defineComponent({
  props: {
    type: { type: String, default: 'primary' },
    size: { type: String, default: '' },
    effect: { type: String, default: '' },
  },
  setup(props, { slots }) {
    return () =>
      h('span', { class: ['el-tag-stub', `el-tag--${props.type}`] }, slots.default?.())
  },
})

const ElButtonStub = defineComponent({
  props: { type: { type: String, default: '' }, loading: Boolean, disabled: Boolean },
  setup(_, { slots, attrs }) {
    return () => h('button', { class: 'el-button-stub', ...attrs }, slots.default?.())
  },
})

const ElInputStub = defineComponent({
  props: {
    modelValue: { type: String, default: '' },
    placeholder: { type: String, default: '' },
    type: { type: String, default: 'text' },
  },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () => {
      const onInput = (event: Event) =>
        emit('update:modelValue', (event.target as HTMLInputElement).value)
      return props.type === 'textarea'
        ? h('textarea', {
            class: 'el-input-stub',
            value: props.modelValue,
            placeholder: props.placeholder,
            onInput,
          })
        : h('input', {
            class: 'el-input-stub',
            value: props.modelValue,
            placeholder: props.placeholder,
            onInput,
          })
    }
  },
})

const ElOptionStub = defineComponent({
  props: { value: { type: [String, Number], required: true }, label: { type: String, default: '' } },
  setup(props) {
    return () => h('option', { value: JSON.stringify(props.value) }, props.label)
  },
})

/** 用 JSON 序列化 option 值，保证字符串 / 数字两种 v-model 都不串类型 */
const ElSelectStub = defineComponent({
  props: { modelValue: { type: [String, Number], default: '' } },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit, slots }) {
    return () =>
      h(
        'select',
        {
          class: 'el-select-stub',
          value: JSON.stringify(props.modelValue ?? ''),
          onChange: (event: Event) => {
            const raw = (event.target as HTMLSelectElement).value
            let parsed: unknown = raw
            try {
              parsed = JSON.parse(raw)
            } catch {
              parsed = raw
            }
            emit('update:modelValue', parsed)
            emit('change', parsed)
          },
        },
        slots.default?.()
      )
  },
})

const ElDrawerStub = defineComponent({
  props: { modelValue: Boolean, title: { type: String, default: '' } },
  setup(props, { slots }) {
    return () =>
      props.modelValue
        ? h('div', { class: 'el-drawer-stub' }, [
            h('div', { class: 'el-drawer-title' }, props.title),
            slots.default?.(),
          ])
        : null
  },
})

const ElDialogStub = defineComponent({
  props: { modelValue: Boolean, title: { type: String, default: '' } },
  setup(props, { slots }) {
    return () =>
      props.modelValue
        ? h('div', { class: 'el-dialog-stub' }, [
            h('div', { class: 'el-dialog-title' }, props.title),
            slots.default?.(),
            h('div', { class: 'el-dialog-footer' }, slots.footer?.()),
          ])
        : null
  },
})

const ElTimelineItemStub = defineComponent({
  props: { timestamp: { type: String, default: '' } },
  setup(props, { slots }) {
    return () =>
      h(
        'div',
        { class: 'el-timeline-item-stub', 'data-timestamp': props.timestamp },
        slots.default?.()
      )
  },
})

const stubs = {
  ElCard: true,
  ElDatePicker: true,
  ElButtonGroup: true,
  ElButton: ElButtonStub,
  ElInput: ElInputStub,
  ElSelect: ElSelectStub,
  ElOption: ElOptionStub,
  ElTable: ElTableStub,
  ElTableColumn: ElTableColumnStub,
  ElPagination: true,
  ElEmpty: true,
  ElTag: ElTagStub,
  ElDialog: ElDialogStub,
  ElForm: true,
  ElFormItem: true,
  ElDrawer: ElDrawerStub,
  ElTimeline: true,
  ElTimelineItem: ElTimelineItemStub,
  ElDivider: true,
}

async function mountView() {
  const wrapper = mount(LeadSourceView, {
    global: { stubs, directives: { loading: {} } },
  })
  await flushPromises()
  return wrapper
}

/** 操作列按行顺序渲染，每行 4 个按钮：查看完整号码 / 添加跟进 / 修改状态 / 撤回 */
function rowButtons(wrapper: ReturnType<typeof mount>, rowIndex: number) {
  const column = wrapper.find('[data-label="操作"]')
  const buttons = column.findAll('.el-button-stub')
  return buttons.slice(rowIndex * 4, rowIndex * 4 + 4)
}

function buttonByText(nodes: DOMWrapper<Element>[], text: string): DOMWrapper<Element> | undefined {
  return nodes.find((node) => node.text().trim() === text)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(fetchLeadSources).mockResolvedValue({ list: ROWS, total: ROWS.length } as never)
  vi.mocked(fetchLeadFollowLogs).mockResolvedValue({
    leadId: 'lead_1',
    followStatus: 1,
    lastFollowTime: '2026-12-17 15:00:00',
    revoked: false,
    logs: LOGS,
  } as never)
  vi.mocked(submitLeadFollow).mockResolvedValue({
    leadId: 'lead_1',
    followStatus: 1,
    lastFollowTime: '2026-12-17 16:00:00',
    revoked: false,
    log: {
      id: 'fwl_3',
      leadId: 'lead_1',
      followType: '电话',
      content: '第三次跟进',
      nextFollowTime: '',
      createdBy: '渠道经理',
      createdAt: '2026-12-17 16:00:00',
    },
  } as never)
  vi.mocked(updateLeadFollowStatus).mockResolvedValue({
    leadId: 'lead_1',
    followStatus: 3,
    lastFollowTime: '2026-12-17 16:00:00',
  } as never)
})

describe('LeadSourceView 跟进状态', () => {
  it('列表按状态渲染不同颜色的 Tag', async () => {
    const wrapper = await mountView()

    const tags = wrapper.findAll('.follow-status-tag')
    expect(tags.map((tag) => tag.text())).toEqual(['待跟进', '跟进中', '已转化', '已流失'])
    expect(tags[0].classes()).toContain('el-tag--danger')
    expect(tags[1].classes()).toContain('el-tag--primary')
    expect(tags[2].classes()).toContain('el-tag--success')
    expect(tags[3].classes()).toContain('el-tag--info')
  })

  it('切换跟进状态下拉后按 followStatus 重新查询', async () => {
    const wrapper = await mountView()
    expect(fetchLeadSources).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchLeadSources).mock.calls[0][0]).toMatchObject({ followStatus: undefined })

    const selects = wrapper.findAll('.filter-row .el-select-stub')
    await selects[0].setValue(JSON.stringify('1'))
    await flushPromises()

    expect(fetchLeadSources).toHaveBeenCalledTimes(2)
    const calls = vi.mocked(fetchLeadSources).mock.calls
    const lastCall = calls[calls.length - 1]?.[0]
    expect(lastCall).toMatchObject({ followStatus: 1, page: 1 })
  })
})

describe('LeadSourceView 跟进抽屉', () => {
  it('打开抽屉后按后端顺序展示历史时间轴', async () => {
    const wrapper = await mountView()

    await rowButtons(wrapper, 0)[1].trigger('click')
    await flushPromises()

    expect(fetchLeadFollowLogs).toHaveBeenCalledWith('lead_1')
    const drawer = wrapper.find('.el-drawer-stub')
    expect(drawer.exists()).toBe(true)
    expect(drawer.find('.el-drawer-title').text()).toBe('跟进 · lead_1')

    const items = drawer.findAll('.el-timeline-item-stub')
    expect(items.map((item) => item.attributes('data-timestamp'))).toEqual([
      '2026-12-17 15:00:00',
      '2026-12-16 09:00:00',
    ])
    expect(items[0].text()).toContain('第二次跟进：已加微信')
    expect(items[1].text()).toContain('第一次跟进：客户想了解结算周期')
  })

  it('提交跟进后刷新时间轴与列表', async () => {
    const wrapper = await mountView()
    await rowButtons(wrapper, 0)[1].trigger('click')
    await flushPromises()

    expect(fetchLeadSources).toHaveBeenCalledTimes(1)

    const content = wrapper.find('textarea.el-input-stub')
    await content.setValue('第三次跟进：客户确定下周签约')
    const submit = buttonByText(wrapper.findAll('.el-button-stub'), '提交跟进')
    expect(submit).toBeTruthy()
    await submit?.trigger('click')
    await flushPromises()

    expect(submitLeadFollow).toHaveBeenCalledWith('lead_1', {
      followType: '电话',
      content: '第三次跟进：客户确定下周签约',
      nextFollowTime: undefined,
    })
    // 提交成功后：时间轴重新拉取 + 列表刷新（状态 Tag 及时更新）
    expect(fetchLeadFollowLogs).toHaveBeenCalledTimes(2)
    expect(fetchLeadSources).toHaveBeenCalledTimes(2)
    expect(ElMessage.success).toHaveBeenCalled()
  })

  it('未填写跟进内容时给出提示且不提交', async () => {
    const wrapper = await mountView()
    await rowButtons(wrapper, 0)[1].trigger('click')
    await flushPromises()

    const submit = buttonByText(wrapper.findAll('.el-button-stub'), '提交跟进')
    await submit?.trigger('click')
    await flushPromises()

    expect(ElMessage.warning).toHaveBeenCalled()
    expect(submitLeadFollow).not.toHaveBeenCalled()
  })
})

describe('LeadSourceView 修改跟进状态', () => {
  it('选择已流失并保存后调用状态接口并刷新列表', async () => {
    const wrapper = await mountView()

    await rowButtons(wrapper, 1)[2].trigger('click')
    await flushPromises()

    const dialog = wrapper.find('.el-dialog-stub')
    expect(dialog.exists()).toBe(true)
    expect(dialog.find('.el-dialog-title').text()).toBe('修改跟进状态')

    const select = dialog.find('.el-select-stub')
    await select.setValue(JSON.stringify(3))
    const save = buttonByText(dialog.findAll('.el-button-stub'), '保存')
    await save?.trigger('click')
    await flushPromises()

    expect(updateLeadFollowStatus).toHaveBeenCalledWith('lead_2', 3)
    expect(fetchLeadSources).toHaveBeenCalledTimes(2)
  })
})
