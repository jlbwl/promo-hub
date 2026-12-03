/**
 * 管理端含输入框/验证码的弹窗表单：回车落到确认动作，且阻止原生提交导致的整页刷新。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, reactive, ref } from 'vue'
import { mount } from '@vue/test-utils'

const flags = vi.hoisted(() => ({
  userRenameVisible: true,
  userDeleteVisible: true,
  managerAddVisible: true,
  managerRenameVisible: true,
  managerDeleteVisible: true,
}))

const handlers = vi.hoisted(() => ({
  saveTeamName: vi.fn(),
  confirmDelete: vi.fn(),
  add: vi.fn(),
}))

vi.mock('@promo/shared/composables/useIsMobile', async () => {
  const { ref: toRef } = await import('vue')
  return { useIsMobile: () => ({ isMobile: toRef(false) }) }
})

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  ElMessageBox: { confirm: vi.fn() },
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(async () => ({ code: 0, data: { list: [], total: 0 } })),
  put: vi.fn(),
  del: vi.fn(),
  post: vi.fn(),
}))

vi.mock('../../composables/useUserList', () => ({
  useUserList: () => ({
    searchKeyword: ref(''),
    loading: ref(false),
    loadError: ref(false),
    pagination: reactive({ page: 1, pageSize: 10, total: 1 }),
    tableData: ref([]),
    teamNameDialogVisible: ref(flags.userRenameVisible),
    teamNameLoading: ref(false),
    teamNameForm: reactive({ teamName: '新团队名' }),
    editRow: ref({ id: 'u1', teamName: '旧团队名' }),
    deleteSmsDialogVisible: ref(flags.userDeleteVisible),
    smsCode: ref('123456'),
    smsLoading: ref(false),
    smsCooldown: ref(0),
    loadData: vi.fn(),
    handleSearch: vi.fn(),
    handleToggleUserStatus: vi.fn(),
    handleEditTeamName: vi.fn(),
    handleSaveTeamName: handlers.saveTeamName,
    handleDelete: vi.fn(),
    sendSmsCode: vi.fn(),
    confirmDelete: handlers.confirmDelete,
  }),
}))

vi.mock('../../composables/useManagerList', () => ({
  useManagerList: () => ({
    searchKeyword: ref(''),
    loading: ref(false),
    loadError: ref(false),
    filteredData: ref([]),
    addDialogVisible: ref(flags.managerAddVisible),
    addLoading: ref(false),
    addFormRef: ref(null),
    addForm: reactive({ teamName: '新渠道', password: '123456', phone: '13800138000' }),
    addFormRules: {},
    teamNameDialogVisible: ref(flags.managerRenameVisible),
    teamNameLoading: ref(false),
    teamNameForm: reactive({ teamName: '新渠道名' }),
    editRow: ref({ id: 'm1', teamName: '旧渠道名' }),
    phoneDialogVisible: ref(false),
    phoneLoading: ref(false),
    phoneForm: reactive({ phone: '' }),
    phoneEditRow: ref(null),
    deleteSmsDialogVisible: ref(flags.managerDeleteVisible),
    smsCode: ref('123456'),
    smsLoading: ref(false),
    smsCooldown: ref(0),
    impersonateDialogVisible: ref(false),
    impersonateLoading: ref(false),
    impersonatePassword: ref(''),
    impersonateRow: ref(null),
    loadData: vi.fn(),
    handleSearch: vi.fn(),
    showAddDialog: vi.fn(),
    resetAddForm: vi.fn(),
    handleAdd: handlers.add,
    handleToggleManagerStatus: vi.fn(),
    handleDelete: vi.fn(),
    sendSmsCode: vi.fn(),
    confirmDelete: handlers.confirmDelete,
    handleEditTeamName: vi.fn(),
    handleSaveTeamName: handlers.saveTeamName,
    handleEditPhone: vi.fn(),
    handleSavePhone: vi.fn(),
    handleImpersonate: vi.fn(),
    handleImpersonateSubmit: vi.fn(),
  }),
}))

// el-form 真实渲染为原生 form，这里保留原生 form 以验证 submit 行为
const ElFormStub = defineComponent({
  name: 'ElForm',
  setup(_, { slots, attrs }) {
    return () => h('form', attrs, slots.default?.())
  },
})

// el-input 渲染真实 input，转发 v-model 与 keyup，验证回车绑定
const ElInputStub = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'placeholder', 'disabled', 'type'],
  emits: ['update:modelValue'],
  setup(props, { emit, attrs }) {
    return () =>
      h('input', {
        ...attrs,
        value: props.modelValue,
        placeholder: props.placeholder,
        disabled: props.disabled,
        onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
      })
  },
})

const ElDialogStub = defineComponent({
  name: 'ElDialog',
  props: ['modelValue'],
  setup(_, { slots }) {
    return () => h('div', { class: 'dialog-stub' }, [slots.default?.(), slots.footer?.()])
  },
})

const globalOptions = {
  directives: { loading: {} },
  stubs: {
    ElForm: ElFormStub,
    ElInput: ElInputStub,
    ElDialog: ElDialogStub,
    ElTable: true,
    ElTableColumn: true,
    EllipsisTooltip: true,
    MobileFilterDrawer: true,
    TeamCardList: true,
    TeamPaymentCardSheet: true,
    ManagerCardList: true,
  },
}

const formOf = (wrapper: ReturnType<typeof mount>, placeholder: string): HTMLFormElement => {
  const input = wrapper.find(`input[placeholder="${placeholder}"]`)
  expect(input.exists()).toBe(true)
  const form = input.element.closest('form')
  expect(form).toBeTruthy()
  return form as HTMLFormElement
}

const submitAndAssert = async (
  form: HTMLFormElement,
  handler: ReturnType<typeof vi.fn>,
  expectedCalls: number,
) => {
  const event = new Event('submit', { cancelable: true, bubbles: true })
  form.dispatchEvent(event)
  await Promise.resolve()
  expect(event.defaultPrevented).toBe(true)
  expect(handler).toHaveBeenCalledTimes(expectedCalls)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('团队管理弹窗回车行为', () => {
  it('修改团队名称：回车触发保存，form 提交被阻止', async () => {
    const { default: UserListView } = await import('../user/UserListView.vue')
    const wrapper = mount(UserListView, { global: globalOptions })

    const form = formOf(wrapper, '请输入团队名称')
    await wrapper.find('input[placeholder="请输入团队名称"]').trigger('keyup', { key: 'Enter' })
    expect(handlers.saveTeamName).toHaveBeenCalledTimes(1)

    await submitAndAssert(form, handlers.saveTeamName, 2)
  })

  it('删除团队：验证码回车触发确认删除，form 提交被阻止', async () => {
    const { default: UserListView } = await import('../user/UserListView.vue')
    const wrapper = mount(UserListView, { global: globalOptions })

    const form = formOf(wrapper, '请输入验证码')
    await wrapper.find('input[placeholder="请输入验证码"]').trigger('keyup', { key: 'Enter' })
    expect(handlers.confirmDelete).toHaveBeenCalledTimes(1)

    await submitAndAssert(form, handlers.confirmDelete, 2)
  })
})

describe('渠道管理弹窗回车行为', () => {
  it('新增渠道：回车触发提交，form 提交被阻止', async () => {
    const { default: ManagerListView } = await import('../manager/ManagerListView.vue')
    const wrapper = mount(ManagerListView, { global: globalOptions })

    const form = formOf(wrapper, '渠道名称')
    await wrapper.find('input[placeholder="渠道名称"]').trigger('keyup', { key: 'Enter' })
    expect(handlers.add).toHaveBeenCalledTimes(1)

    await submitAndAssert(form, handlers.add, 2)
  })

  it('修改渠道名称：回车触发保存，form 提交被阻止', async () => {
    const { default: ManagerListView } = await import('../manager/ManagerListView.vue')
    const wrapper = mount(ManagerListView, { global: globalOptions })

    const form = formOf(wrapper, '请输入渠道名称')
    await wrapper.find('input[placeholder="请输入渠道名称"]').trigger('keyup', { key: 'Enter' })
    expect(handlers.saveTeamName).toHaveBeenCalledTimes(1)

    await submitAndAssert(form, handlers.saveTeamName, 2)
  })

  it('删除渠道：验证码回车触发确认删除，form 提交被阻止', async () => {
    const { default: ManagerListView } = await import('../manager/ManagerListView.vue')
    const wrapper = mount(ManagerListView, { global: globalOptions })

    const form = formOf(wrapper, '请输入验证码')
    await wrapper.find('input[placeholder="请输入验证码"]').trigger('keyup', { key: 'Enter' })
    expect(handlers.confirmDelete).toHaveBeenCalledTimes(1)

    await submitAndAssert(form, handlers.confirmDelete, 2)
  })
})
