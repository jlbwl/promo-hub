/**
 * 管理端渠道列表：移动端卡片的改名入口必须接到与桌面相同的编辑弹窗流程。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, reactive, ref } from 'vue'
import { mount } from '@vue/test-utils'

const handlers = vi.hoisted(() => ({
  editTeamName: vi.fn(),
}))

const row = {
  id: 'm1',
  name: '渠道A',
  phone: '13800138000',
  status: 'active',
  teamName: '渠道A',
  createdAt: '2026-01-01T00:00:00Z',
}

vi.mock('@promo/shared/composables/useIsMobile', async () => {
  const { ref: toRef } = await import('vue')
  return { useIsMobile: () => ({ isMobile: toRef(true) }) }
})

vi.mock('../../../composables/useManagerList', () => ({
  useManagerList: () => ({
    searchKeyword: ref(''),
    loading: ref(false),
    loadError: ref(false),
    filteredData: ref([row]),
    addDialogVisible: ref(false),
    addLoading: ref(false),
    addFormRef: ref(null),
    addForm: reactive({ teamName: '', password: '', phone: '' }),
    addFormRules: {},
    teamNameDialogVisible: ref(false),
    teamNameLoading: ref(false),
    teamNameForm: reactive({ teamName: '' }),
    editRow: ref(null),
    phoneDialogVisible: ref(false),
    phoneLoading: ref(false),
    phoneForm: reactive({ phone: '' }),
    phoneEditRow: ref(null),
    deleteSmsDialogVisible: ref(false),
    smsCode: ref(''),
    smsLoading: ref(false),
    smsCooldown: ref(0),
    loadData: vi.fn(),
    handleSearch: vi.fn(),
    showAddDialog: vi.fn(),
    resetAddForm: vi.fn(),
    handleAdd: vi.fn(),
    handleToggleManagerStatus: vi.fn(),
    handleDelete: vi.fn(),
    sendSmsCode: vi.fn(),
    confirmDelete: vi.fn(),
    handleEditTeamName: handlers.editTeamName,
    handleSaveTeamName: vi.fn(),
    handleEditPhone: vi.fn(),
    handleSavePhone: vi.fn(),
  }),
}))

const CardListStub = defineComponent({
  name: 'ManagerCardList',
  props: { data: { type: Array, default: () => [] }, loading: Boolean },
  emits: ['edit-name', 'toggle-status', 'delete'],
  setup(props, { emit }) {
    return () =>
      h(
        'button',
        {
          class: 'stub-rename',
          onClick: () => emit('edit-name', (props.data as unknown[])[0]),
        },
        '改名',
      )
  },
})

const ElCardStub = defineComponent({
  name: 'ElCard',
  setup(_props, { slots }) {
    return () => h('div', slots.default?.())
  },
})

describe('渠道列表移动端改名入口', () => {
  it('点击卡片「改名」走与桌面相同的 handleEditTeamName（打开同一编辑弹窗）', async () => {
    const { default: ManagerListView } = await import('../ManagerListView.vue')
    const wrapper = mount(ManagerListView, {
      global: {
        directives: { loading: {} },
        stubs: {
          ElCard: ElCardStub,
          ElRow: true,
          ElCol: true,
          ElInput: true,
          ElButton: true,
          ElTable: true,
          ElTableColumn: true,
          ElDialog: true,
          ElForm: true,
          ElFormItem: true,
          LoadFailed: true,
          ManagerCardList: CardListStub,
        },
      },
    })

    await wrapper.find('.stub-rename').trigger('click')

    expect(handlers.editTeamName).toHaveBeenCalledTimes(1)
    expect(handlers.editTeamName).toHaveBeenCalledWith(row)
  })
})
