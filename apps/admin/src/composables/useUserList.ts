import { reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get, post, put } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { PaginatedResponse } from '@promo/shared/types'
import { useSmsConfirm } from './useSmsConfirm'
import { useTeamNameEdit } from './useTeamNameEdit'

// 用户数据类型
export interface UserItem {
  id: string
  name: string
  phone: string
  teamName: string
  status: number
  createdAt: string
  lastLoginAt?: string | null
  /** 存在关联业务数据时删除被服务端拒绝，前端据此置灰并展示原因 */
  deleteBlocked?: boolean
  /** 不可删除的原因（含关联数据条数） */
  deleteBlockedReason?: string
}

export function useUserList() {
  // 搜索条件
  const searchKeyword = ref('')
  // 加载状态
  const loading = ref(false)
  // 是否加载失败：失败时展示失败态与重试入口，避免空白列表
  const loadError = ref(false)

  // 分页配置
  const pagination = reactive({
    page: 1,
    pageSize: 10,
    total: 0
  })

  // 表格数据
  const tableData = ref<UserItem[]>([])

  // 加载数据
  const loadData = async () => {
    loading.value = true
    loadError.value = false
    try {
      const res = await get<PaginatedResponse<UserItem>>('/users', {
        page: pagination.page,
        pageSize: pagination.pageSize,
        keyword: searchKeyword.value || undefined,
      })
      const { list, total } = res.data
      tableData.value = list || []
      pagination.total = total || 0
    } catch (error) {
      loadError.value = true
      ElMessage.error(getErrorMessage(error, '获取数据失败'))
    } finally {
      loading.value = false
    }
  }

  // 搜索处理
  const handleSearch = () => {
    pagination.page = 1
    loadData()
  }

  // 修改团队名称
  const {
    teamNameDialogVisible,
    teamNameLoading,
    teamNameForm,
    editRow,
    handleEditTeamName,
    handleSaveTeamName
  } = useTeamNameEdit<UserItem>({
    nameLabel: '团队名称',
    savePath: (id) => `/users/${id}/team-name`,
    onSaved: () => { void loadData() }
  })

  // 停用账号（短信二次确认）：不改删除文案，接口实际只停用账号并清空购物车
  const {
    deleteSmsDialogVisible,
    smsCode,
    smsLoading,
    smsCooldown,
    handleDelete,
    sendSmsCode,
    confirmDelete
  } = useSmsConfirm({
    entityLabel: '用户',
    deletePath: id => `/users/${id}`,
    onDeleted: () => { void loadData() },
    confirmTitle: '停用账号',
    confirmMessage: row =>
      `停用后该团队「${row.teamName || '--'}」将无法登录，购物车会被清空；订单、佣金等资金记录会保留，不会被删除。确定要停用该账号吗？`,
    confirmButtonText: '确定停用',
    successMessage: '已停用该账号，订单与佣金记录已保留',
    failedMessage: '停用失败'
  })

  /**
   * 一键开通放单资格：仅对已存在且启用的用户账号可用（服务端二次校验）。
   * 后台开通不走入驻表单，必须填写「核验备注」随审核记录留痕；
   * 重复开通由服务端 409 拦截。
   */
  const handleOpenPublisher = async (row: UserItem) => {
    try {
      const { value } = (await ElMessageBox.prompt(
        `将为用户「${row.teamName || row.phone}」开通放单资格：名额 1 个、产品需平台审核、订单不支持预付款。请填写本次线下核验备注，备注会随审核记录留痕。`,
        '开通放单资格',
        {
          confirmButtonText: '确定开通',
          cancelButtonText: '取消',
          inputType: 'textarea',
          inputPlaceholder: '请填写核验备注（如：已核验营业执照与法人身份，电话确认）',
          inputValidator: (input: string) => {
            const remark = String(input || '').trim()
            if (!remark) return '请填写核验备注'
            return remark.length > 200 ? '核验备注不能超过 200 个字符' : true
          },
          inputErrorMessage: '请填写核验备注',
        }
      )) as { value?: string }
      const remark = String(value || '').trim()
      if (!remark) return

      await post('/admin/publishers', { userId: row.id, remark })
      ElMessage.success('已开通放单资格，可通知用户在「我的 - 我要放单」进入')
    } catch (error) {
      if (error !== 'cancel') {
        ElMessage.error(getErrorMessage(error, '开通放单资格失败'))
      }
    }
  }

  // 切换用户状态
  const handleToggleUserStatus = async (row: UserItem, newStatus: number) => {    if (row.status === newStatus) return

    const action = newStatus === 1 ? '启用' : '禁用'
    try {
      await ElMessageBox.confirm(`确定要${action}团队「${row.teamName}」吗？`, '提示', {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning'
      })
      await put(`/users/${row.id}/status`, { status: newStatus })
      ElMessage.success(`${action}成功`)
      loadData()
    } catch (error) {
      if (error !== 'cancel') {
        ElMessage.error(getErrorMessage(error, '操作失败'))
      }
    }
  }

  return {
    searchKeyword,
    loading,
    loadError,
    pagination,
    tableData,
    teamNameDialogVisible,
    teamNameLoading,
    teamNameForm,
    editRow,
    deleteSmsDialogVisible,
    smsCode,
    smsLoading,
    smsCooldown,
    loadData,
    handleSearch,
    handleOpenPublisher,
    handleToggleUserStatus,
    handleEditTeamName,
    handleSaveTeamName,
    handleDelete,
    sendSmsCode,
    confirmDelete
  }
}
