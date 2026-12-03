import { computed, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { get, post, put } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { PHONE_PATTERN } from '@promo/shared/utils/constants'
import type { Manager } from '@promo/shared/types'
import { useSmsConfirm } from './useSmsConfirm'
import { useTeamNameEdit } from './useTeamNameEdit'
import { buildManagerImpersonateUrl } from '../views/manager/impersonateUrl'

// 渠道数据类型：在共享 Manager 基础上附带删除可用性（由服务端判定）
export type ManagerItem = Manager & {
  /** 存在关联业务数据时删除被服务端拒绝，前端据此置灰并展示原因 */
  deleteBlocked?: boolean
  /** 不可删除的原因（含关联数据条数） */
  deleteBlockedReason?: string
}

export function useManagerList() {
  // 搜索关键词
  const searchKeyword = ref('')
  // 加载状态
  const loading = ref(false)
  // 是否加载失败：失败时展示失败态与重试入口
  const loadError = ref(false)

  // 表格数据
  const tableData = ref<ManagerItem[]>([])

  // 过滤后的数据
  const filteredData = computed(() => {
    if (!searchKeyword.value) return tableData.value
    const keyword = searchKeyword.value.toLowerCase()
    return tableData.value.filter(
      (item: Manager) =>
        (item.teamName || '').toLowerCase().includes(keyword) ||
        (item.phone || '').includes(keyword)
    )
  })

  // 添加弹窗
  const addDialogVisible = ref(false)
  const addLoading = ref(false)
  const addFormRef = ref<FormInstance>()
  const addForm = reactive({
    teamName: '',
    password: '',
    phone: ''
  })

  const addFormRules: FormRules = {
    teamName: [
      { required: true, message: '请输入渠道名称', trigger: 'blur' }
    ],
    password: [
      { required: true, message: '请输入密码', trigger: 'blur' },
      { min: 6, max: 20, message: '密码长度在 6 到 20 个字符', trigger: 'blur' }
    ],
    phone: [
      { required: true, message: '请输入手机号', trigger: 'blur' },
      { pattern: PHONE_PATTERN, message: '请输入正确的手机号', trigger: 'blur' }
    ]
  }

  // 加载数据
  const loadData = async () => {
    loading.value = true
    loadError.value = false
    try {
      const res = await get<ManagerItem[]>('/managers')
      tableData.value = res.data || []
    } catch (error) {
      loadError.value = true
      ElMessage.error(getErrorMessage(error, '获取数据失败'))
    } finally {
      loading.value = false
    }
  }

  // 搜索
  const handleSearch = () => {
    // 前端过滤，无需重新请求
  }

  // 显示添加弹窗
  const showAddDialog = () => {
    addDialogVisible.value = true
  }

  // 重置表单
  const resetAddForm = () => {
    addForm.teamName = ''
    addForm.password = ''
    addForm.phone = ''
    addFormRef.value?.resetFields()
  }

  // 添加经理
  const handleAdd = async () => {
    if (!addFormRef.value) return
    try {
      await addFormRef.value.validate()
      addLoading.value = true
      await post('/managers', {
        teamName: addForm.teamName,
        password: addForm.password,
        phone: addForm.phone,
      })
      ElMessage.success('添加成功')
      addDialogVisible.value = false
      loadData()
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '添加失败'))
    } finally {
      addLoading.value = false
    }
  }

  // 切换渠道状态
  const handleToggleManagerStatus = async (row: Manager, newStatus: string) => {
    if (row.status === newStatus) return

    const action = newStatus === 'active' ? '启用' : '禁用'
    try {
      await ElMessageBox.confirm(`确定要${action}渠道「${row.teamName}」吗？`, '提示', {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning'
      })
      await put(`/managers/${row.id}`, { status: newStatus === 'active' ? 'active' : 'inactive' })
      ElMessage.success(`${action}成功`)
      loadData()
    } catch (error) {
      if (error !== 'cancel') {
        ElMessage.error(getErrorMessage(error, '操作失败'))
      }
    }
  }

  // 修改渠道名称
  const {
    teamNameDialogVisible,
    teamNameLoading,
    teamNameForm,
    editRow,
    handleEditTeamName,
    handleSaveTeamName
  } = useTeamNameEdit<Manager>({
    nameLabel: '渠道名称',
    savePath: (id) => `/managers/${id}/team-name`,
    onSaved: () => { void loadData() }
  })

  // 修改渠道手机号（渠道未接入真实渠道，由管理端代维护）
  const phoneDialogVisible = ref(false)
  const phoneLoading = ref(false)
  const phoneForm = reactive({ phone: '' })
  const phoneEditRow = ref<ManagerItem | null>(null)

  const handleEditPhone = (row: ManagerItem) => {
    phoneEditRow.value = row
    phoneForm.phone = row.phone || ''
    phoneDialogVisible.value = true
  }

  const handleSavePhone = async () => {
    if (!phoneEditRow.value) return
    const phone = phoneForm.phone.trim()
    if (!phone) {
      ElMessage.warning('请输入手机号')
      return
    }
    if (!PHONE_PATTERN.test(phone)) {
      ElMessage.warning('请输入正确的手机号')
      return
    }

    phoneLoading.value = true
    try {
      await put(`/managers/${phoneEditRow.value.id}/phone`, { phone })
      ElMessage.success('修改成功')
      phoneDialogVisible.value = false
      loadData()
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '修改失败'))
    } finally {
      phoneLoading.value = false
    }
  }

  // 删除渠道（短信二次确认）
  const {
    deleteSmsDialogVisible,
    smsCode,
    smsLoading,
    smsCooldown,
    handleDelete,
    sendSmsCode,
    confirmDelete
  } = useSmsConfirm({
    entityLabel: '渠道',
    deletePath: id => `/managers/${id}`,
    onDeleted: () => { void loadData() }
  })

  // 代维护：验证渠道经理登录密码后，以该经理身份进入经理后台
  const impersonateDialogVisible = ref(false)
  const impersonateLoading = ref(false)
  const impersonatePassword = ref('')
  const impersonateRow = ref<ManagerItem | null>(null)

  const handleImpersonate = (row: ManagerItem) => {
    if (row.status !== 'active') {
      ElMessage.warning('该渠道已被禁用，无法进入经理后台')
      return
    }
    impersonateRow.value = row
    impersonatePassword.value = ''
    impersonateDialogVisible.value = true
  }

  const handleImpersonateSubmit = async () => {
    const row = impersonateRow.value
    if (!row) return
    const password = impersonatePassword.value
    if (!password) {
      ElMessage.warning('请输入渠道经理登录密码')
      return
    }

    // 先同步打开新标签页：密码校验是异步请求，点击后再打开会被浏览器当作弹窗拦截
    const targetWindow = typeof window !== 'undefined' ? window.open('', '_blank') : null
    impersonateLoading.value = true
    try {
      const res = await post<{ ticket: string }>(`/managers/${row.id}/impersonate`, { password })
      const ticket = res.data?.ticket
      if (!ticket) throw new Error('验证失败：未获取到代维护凭证')

      const url = buildManagerImpersonateUrl(ticket)
      if (targetWindow) {
        targetWindow.opener = null
        targetWindow.location.href = url
      } else {
        window.location.href = url
      }
      ElMessage.success('验证通过，正在进入渠道经理后台')
      impersonateDialogVisible.value = false
      impersonatePassword.value = ''
      impersonateRow.value = null
    } catch (error) {
      targetWindow?.close()
      ElMessage.error(getErrorMessage(error, '验证失败'))
    } finally {
      impersonateLoading.value = false
    }
  }

  return {
    searchKeyword,
    loading,
    loadError,
    filteredData,
    addDialogVisible,
    addLoading,
    addFormRef,
    addForm,
    addFormRules,
    teamNameDialogVisible,
    teamNameLoading,
    teamNameForm,
    editRow,
    phoneDialogVisible,
    phoneLoading,
    phoneForm,
    phoneEditRow,
    deleteSmsDialogVisible,
    smsCode,
    smsLoading,
    smsCooldown,
    impersonateDialogVisible,
    impersonateLoading,
    impersonatePassword,
    impersonateRow,
    loadData,
    handleSearch,
    showAddDialog,
    resetAddForm,
    handleAdd,
    handleToggleManagerStatus,
    handleDelete,
    sendSmsCode,
    confirmDelete,
    handleEditTeamName,
    handleSaveTeamName,
    handleEditPhone,
    handleSavePhone,
    handleImpersonate,
    handleImpersonateSubmit
  }
}
