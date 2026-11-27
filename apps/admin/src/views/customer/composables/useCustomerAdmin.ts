import { reactive, ref, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { del, get, post, put } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { PaginatedResponse } from '@promo/shared/types'
import {
  buildCustomerExportWorkbook,
  buildCustomerTemplateWorkbook,
  downloadWorkbook,
  todayStamp,
  CARD_PAGE_SIZE,
  CARD_PAGE_SIZES,
  type CustomerItem,
} from '../utils'

export interface CustomerFormPayload {
  groupName: string
  contactName: string
  payMethod: string
  cardNo: string
  searchCount: number
  status: string
}

/**
 * 团队收款信息页：列表筛选分页、新增/编辑、删除、导出与模板下载。
 * 导入（预览 + 提交）由 CustomerImportDialog 自行完成，成功后回调 loadData。
 */
export function useCustomerAdmin() {
  const searchKeyword = ref('')
  const loading = ref(false)
  // 是否加载失败：失败时展示失败态与重试入口
  const loadError = ref(false)

  // 视图固定为卡片：分页沿用卡片的页大小选项
  const pagination = reactive({
    page: 1,
    pageSize: CARD_PAGE_SIZE,
    total: 0,
  })

  const pageSizes = CARD_PAGE_SIZES

  const tableData = ref<CustomerItem[]>([])

  const buildFilters = () => ({
    keyword: searchKeyword.value || undefined,
  })

  const loadData = async () => {
    loading.value = true
    loadError.value = false
    try {
      const params: Record<string, string | number | undefined> = {
        ...buildFilters(),
        page: pagination.page,
        pageSize: pagination.pageSize,
      }
      const res = await get<PaginatedResponse<CustomerItem>>(
        '/admin/customers',
        params
      )
      tableData.value = res.data?.list || []
      pagination.total = res.data?.total || 0
    } catch (error) {
      loadError.value = true
      ElMessage.error(getErrorMessage(error, '获取客户列表失败'))
    } finally {
      loading.value = false
    }
  }

  const handleSearch = () => {
    pagination.page = 1
    loadData()
  }

  /**
   * 单客户换码：先上传拿地址，再回写客户记录。
   * 失败信息沿用后端分档文案（格式不支持 / 超 5MB / 存储不可用）。
   */
  const replaceQrcode = async (row: CustomerItem, file: File): Promise<void> => {
    try {
      const formData = new FormData()
      formData.append('file', file, file.name)
      const res = await post<{ url: string }>('/admin/customers/qrcode/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      const url = res.data?.url
      if (!url) {
        ElMessage.error('收款码上传失败：未返回图片地址')
        return
      }
      await put(`/admin/customers/${row.id}/qrcode`, { url })
      ElMessage.success('收款码已更新')
      await loadData()
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '收款码更新失败'))
    }
  }

  const saveCustomer = async (payload: CustomerFormPayload, id?: string) => {
    if (id) {
      await put(`/admin/customers/${id}`, payload)
    } else {
      await post('/admin/customers', payload)
    }
  }

  /**
   * 非临时收款卡：管理端只纠正收款方式、收款人姓名与收款账号，其余字段仍由团队自行维护。
   * 后端按缺省字段沿用原值合并，这里只提交这三个字段。
   */
  const updateCustomerPaymentInfo = async (
    id: string,
    payload: { payMethod: string; contactName: string; cardNo: string }
  ) => {
    await put(`/admin/customers/${id}`, payload)
  }

  const handleDelete = async (row: CustomerItem) => {
    try {
      await ElMessageBox.confirm(
        `确定删除客户「${row.groupName}」吗？删除后不影响既有订单。`,
        '提示',
        { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' }
      )
      await del(`/admin/customers/${row.id}`)
      ElMessage.success('删除成功')
      // 删除最后一条时回退一页，避免停留在空页
      if (tableData.value.length === 1 && pagination.page > 1) {
        pagination.page -= 1
      }
      loadData()
    } catch (error) {
      if (error !== 'cancel') {
        ElMessage.error(getErrorMessage(error, '删除失败'))
      }
    }
  }

  const exportCustomers = async () => {
    try {
      const res = await get<{ list: CustomerItem[]; total: number; truncated: boolean }>(
        '/admin/customers/export',
        buildFilters()
      )
      const list = res.data?.list || []
      if (list.length === 0) {
        ElMessage.info('没有可导出的客户')
        return
      }
      if (res.data?.truncated) {
        ElMessage.warning(`客户数量超过导出上限，本次仅导出前 ${list.length} 条`)
      }
      const workbook = await buildCustomerExportWorkbook(list)
      await downloadWorkbook(workbook, `客户预设_${todayStamp()}.xlsx`)
      ElMessage.success('导出成功')
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '导出失败'))
    }
  }

  const downloadTemplate = async () => {
    try {
      const workbook = await buildCustomerTemplateWorkbook()
      await downloadWorkbook(workbook, '客户预设导入模板.xlsx')
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '模板下载失败'))
    }
  }

  onMounted(() => {
    loadData()
  })

  return {
    searchKeyword,
    loading,
    loadError,
    pagination,
    pageSizes,
    tableData,
    loadData,
    handleSearch,
    replaceQrcode,
    saveCustomer,
    updateCustomerPaymentInfo,
    handleDelete,
    exportCustomers,
    downloadTemplate,
  }
}
