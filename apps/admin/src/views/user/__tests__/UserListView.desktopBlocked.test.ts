/**
 * 桌面端用户列表：被关联业务数据拦截的「停用账号」需置灰并通过悬浮提示说明原因（与移动端一致）
 */
/* eslint-disable vue/one-component-per-file -- 单测内的最小桩组件，需要同文件声明多个 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Comment, cloneVNode, defineComponent, h, type VNode } from 'vue'
import { mount } from '@vue/test-utils'

const { rows, handleDelete, blockedReason } = vi.hoisted(() => {
  const blockedReason =
    '团队「团队A」存在 3 条关联业务数据（有效订单 2 条、佣金记录 1 条），暂不支持停用账号；如需停用，请使用列表中的「禁用」，订单与佣金等资金记录会保留'
  const rows = [
    {
      id: 'u1',
      name: '张三',
      phone: '13800138000',
      teamName: '团队A',
      status: 1,
      createdAt: '2026-01-01T00:00:00Z',
      deleteBlocked: true,
      deleteBlockedReason: blockedReason,
    },
    {
      id: 'u2',
      name: '李四',
      phone: '13900139000',
      teamName: '团队B',
      status: 1,
      createdAt: '2026-01-02T00:00:00Z',
      deleteBlocked: false,
      deleteBlockedReason: '',
    },
  ]
  return { rows, handleDelete: vi.fn(), blockedReason }
})

vi.mock('../../../composables/useUserList', async () => {
  const { ref } = await import('vue')
  return {
    useUserList: () => ({
      searchKeyword: ref(''),
      loading: ref(false),
      loadError: ref(false),
      tableData: ref(rows),
      pagination: { page: 1, pageSize: 10, total: rows.length },
      teamNameDialogVisible: ref(false),
      teamNameLoading: ref(false),
      teamNameForm: ref({ teamName: '' }),
      editRow: ref(null),
      deleteSmsDialogVisible: ref(false),
      smsCode: ref(''),
      smsLoading: ref(false),
      smsCooldown: ref(0),
      loadData: vi.fn(),
      handleSearch: vi.fn(),
      handleToggleUserStatus: vi.fn(),
      handleOpenPublisher: vi.fn(),
      handleEditTeamName: vi.fn(),
      handleSaveTeamName: vi.fn(),
      handleDelete,
      sendSmsCode: vi.fn(),
      confirmDelete: vi.fn(),
    }),
  }
})

vi.mock('@promo/shared/composables/useIsMobile', async () => {
  const { ref } = await import('vue')
  return { useIsMobile: () => ({ isMobile: ref(false) }) }
})

vi.mock('@promo/shared/composables/usePullToRefresh', async () => {
  const { ref } = await import('vue')
  return { usePullToRefresh: () => ({ offset: ref(0), hintText: ref('') }) }
})

// el-table 在单测里未注册：用最小桩把 data 逐行喂给列插槽，才能断言单元格内容
const ElTableStub = defineComponent({
  name: 'ElTable',
  props: { data: { type: Array, default: () => [] } },
  setup(props, { slots }) {
    return () =>
      h(
        'div',
        { class: 'el-table-stub' },
        (props.data as Record<string, unknown>[]).map((row, index) =>
          h(
            'div',
            { class: 'el-table-row-stub', 'data-row-index': String(index) },
            (slots.default?.() ?? [])
              .filter((node: VNode) => node.type !== Comment)
              .map((node: VNode) => cloneVNode(node, { row })),
          ),
        ),
      )
  },
})

const ElTableColumnStub = defineComponent({
  name: 'ElTableColumn',
  props: {
    label: { type: String, default: '' },
    prop: { type: String, default: '' },
    row: { type: Object, default: undefined },
  },
  setup(props, { slots }) {
    return () =>
      h(
        'div',
        { class: 'el-table-cell-stub', 'data-label': props.label },
        props.row ? slots.default?.({ row: props.row }) : undefined,
      )
  },
})

const ElTooltipStub = defineComponent({
  name: 'ElTooltip',
  props: { content: { type: String, default: '' } },
  setup(props, { slots }) {
    return () =>
      h('span', { class: 'tooltip-stub', 'data-content': props.content }, slots.default?.())
  },
})

const ElButtonStub = defineComponent({
  name: 'ElButton',
  props: {
    disabled: { type: Boolean, default: false },
    type: { type: String, default: '' },
    text: { type: Boolean, default: false },
    size: { type: String, default: '' },
  },
  emits: ['click'],
  setup(props, { slots, emit }) {
    return () =>
      h(
        'button',
        { disabled: props.disabled, type: 'button', onClick: () => emit('click') },
        slots.default?.(),
      )
  },
})

const mountView = async () => {
  const { default: UserListView } = await import('../UserListView.vue')
  return mount(UserListView, {
    global: {
      directives: { loading: {} },
      stubs: {
        ElTable: ElTableStub,
        ElTableColumn: ElTableColumnStub,
        ElTooltip: ElTooltipStub,
        ElButton: ElButtonStub,
        TeamCardList: true,
        TeamPaymentCardSheet: true,
      },
    },
  })
}

const operationCells = (wrapper: Awaited<ReturnType<typeof mountView>>) =>
  wrapper.findAll('.el-table-cell-stub[data-label="操作"]')

const buttonByText = (cell: ReturnType<typeof operationCells>[number], text: string) =>
  cell.findAll('button').find(button => button.text() === text)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('桌面端用户列表：停用账号的拦截态', () => {
  it('被拦截的行：操作置灰，并在悬浮提示中给出原因', async () => {
    const wrapper = await mountView()
    const cells = operationCells(wrapper)
    expect(cells).toHaveLength(2)

    const blockedCell = cells[0]
    const button = buttonByText(blockedCell, '停用账号')
    expect(button).toBeTruthy()
    expect(button!.attributes('disabled')).toBeDefined()

    // 原因随悬浮/聚焦提示展示，管理员无需先烧验证码才知道被拒
    expect(blockedCell.find('.tooltip-stub').attributes('data-content')).toBe(blockedReason)
    expect(blockedCell.find('.blocked-deactivate').attributes('aria-label')).toBe(blockedReason)
  })

  it('未被拦截的行：操作可点击并进入确认流程', async () => {
    const wrapper = await mountView()
    const cell = operationCells(wrapper)[1]

    expect(cell.find('.tooltip-stub').exists()).toBe(false)
    const button = buttonByText(cell, '停用账号')
    expect(button!.attributes('disabled')).toBeUndefined()

    await button!.trigger('click')
    expect(handleDelete).toHaveBeenCalledWith(rows[1])
  })
})
