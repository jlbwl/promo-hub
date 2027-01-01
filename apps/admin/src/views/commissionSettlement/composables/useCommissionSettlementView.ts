import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import MobileFilterDrawer from '../../../components/MobileFilterDrawer.vue'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import type {
  CommissionSettlementDetail,
  CommissionSettlementListItem,
  CommissionSettlementReport,
  CommissionSettlementVoucherView,
  PrepayRefundTask,
} from '@promo/shared/types'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatCentsAsYuan } from '@promo/shared/utils/money'
import { formatTime as formatBeijingTime } from '@promo/shared/utils/helpers'
import { VOUCHER_UPLOAD } from '@promo/shared/utils/constants'
import {
  cancelPrepay,
  downloadCommissionVoucher,
  fetchPrepayRefunds,
  fetchSettlementDetail,
  fetchSettlementReport,
  fetchSettlements,
  markSettlementPaid,
  offsetSettlement,
  registerPrepayRefund,
  reverseSettlement,
  restorePrepay,
  saveBlob,
  uploadSettlementVoucher,
} from '.././api'

/**
 * CommissionSettlementView 的页面逻辑：只做搬迁，绑定名与行为保持不变，模板与样式留在 SFC 内。
 */
export function useCommissionSettlementView() {
  const ACCEPTED_VOUCHER_TYPES: readonly string[] = VOUCHER_UPLOAD.mimeTypes
  const MAX_VOUCHER_SIZE = VOUCHER_UPLOAD.maxSize

  const STATUS_MAP: Record<string, { label: string; type: 'warning' | 'success' | 'info' | 'danger' }> = {
    pending: { label: '待打款', type: 'warning' },
    paid: { label: '已打款', type: 'success' },
    canceled: { label: '已作废', type: 'info' },
    reversed: { label: '已冲正', type: 'danger' },
    offset: { label: '已抵扣', type: 'info' },
  }

  const ACTION_MAP: Record<string, string> = {
    mark_paid: '标记已打款',
    cancel: '作废预付',
    restore: '恢复预付',
    reverse: '退款冲正',
    offset: '人工抵扣',
  }

  const filters = reactive({ stage: '', status: '', keyword: '' })
  const dateRange = ref<[string, string] | null>(null)
  // 移动端抽屉两个单日选择器与 dateRange 元组的双向映射；两端都清空时回到 null
  const updateRangePart = (index: 0 | 1, value: string): void => {
    const start = index === 0 ? value : dateRange.value?.[0] || ''
    const end = index === 1 ? value : dateRange.value?.[1] || ''
    dateRange.value = start || end ? [start, end] : null
  }
  const drawerStartDate = computed<string>({
    get: () => dateRange.value?.[0] || '',
    set: (value) => updateRangePart(0, value),
  })
  const drawerEndDate = computed<string>({
    get: () => dateRange.value?.[1] || '',
    set: (value) => updateRangePart(1, value),
  })
  const { isMobile } = useIsMobile()
  const filterDrawer = ref<InstanceType<typeof MobileFilterDrawer> | null>(null)
  const statsExpanded = ref(false)
  const expandedStage = ref('')
  const list = ref<CommissionSettlementListItem[]>([])
  const loading = ref(false)
  const pagination = reactive({ page: 1, pageSize: 20, total: 0 })
  const report = ref<CommissionSettlementReport | null>(null)
  const reportLoading = ref(false)

  const currentRow = ref<CommissionSettlementListItem | null>(null)
  const payVisible = ref(false)
  const paying = ref(false)
  const payForm = reactive({ remark: '', voucherId: '' })
  const voucherName = ref('')
  const uploading = ref(false)
  const fileInputRef = ref<HTMLInputElement | null>(null)

  const reverseVisible = ref(false)
  const reversing = ref(false)
  const reverseForm = reactive({ refundNo: '', amount: '', refundedAt: '', remark: '' })
  const isPendingTailRefund = computed(
    () => currentRow.value?.settleStage === 'tail' && currentRow.value?.status === 'pending'
  )
  const offsetVisible = ref(false)
  const offsetting = ref(false)
  const offsetForm = reactive({ offsetOrderId: '', remark: '' })

  const detailVisible = ref(false)
  const detailLoading = ref(false)
  const detail = ref<CommissionSettlementDetail | null>(null)

  // 预付款应退款（审核驳回自动生成）
  const refunds = ref<PrepayRefundTask[]>([])
  const refundLoading = ref(false)
  const refundFilters = reactive({ status: '', keyword: '' })
  const refundPagination = reactive({ page: 1, pageSize: 20, total: 0 })
  const refundVisible = ref(false)
  const refunding = ref(false)
  const currentRefund = ref<PrepayRefundTask | null>(null)
  const refundForm = reactive({ refundNo: '', refundedAt: '', remark: '' })

  /** 时间展示统一走共享格式化：接口已返回 ISO 瞬时，固定按北京时间展示 */
  const formatTime = (value?: string): string => formatBeijingTime(value, '—')

  const filterChips = computed(() => {
    const chips: string[] = []
    if (filters.stage) chips.push(filters.stage === 'prepay' ? '阶段：预付' : '阶段：尾款')
    if (filters.status) chips.push(`状态：${statusMeta(filters.status).label}`)
    if (filters.keyword.trim()) chips.push(`关键词：${filters.keyword.trim()}`)
    if (dateRange.value) chips.push(`${dateRange.value[0]} 至 ${dateRange.value[1]}`)
    return chips
  })
  const activeFilterCount = computed(() => filterChips.value.length)

  function openFilterDrawer(): void {
    filterDrawer.value?.open()
  }

  async function refreshAll(): Promise<void> {
    await Promise.all([fetchData(), fetchRefunds()])
  }

  // 移动端下拉刷新：与移动端「筛选」抽屉互补，回调复用 refreshAll（桌面端不注册手势）
  const pageRef = ref<HTMLElement | null>(null)
  const { offset, hintText } = usePullToRefresh(refreshAll, pageRef)

  function toggleStage(stage: string): void {
    expandedStage.value = expandedStage.value === stage ? '' : stage
  }

  /** 卡片「更多」菜单：按状态给出可执行动作，避免 5 个按钮挤在一行 */
  function hasRowActions(row: CommissionSettlementListItem): boolean {
    return (
      row.status === 'pending' ||
      row.status === 'paid' ||
      (row.settleStage === 'prepay' && row.status === 'canceled')
    )
  }

  function handleCardCommand(command: string, row: CommissionSettlementListItem): void {
    if (command === 'pay') openPay(row)
    else if (command === 'offset') openOffset(row)
    else if (command === 'reverse') openReverse(row)
    else if (command === 'cancel') handleCancelPrepay(row)
    else if (command === 'restore') handleRestorePrepay(row)
  }

  function currentDateTime(): string {
    const date = new Date()
    const pad = (value: number): string => String(value).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }

  function parseAmountToCents(value: string): number | null {
    const text = value.trim()
    if (!/^\d+(\.\d{1,2})?$/.test(text)) return null
    const cents = Math.round(Number(text) * 100)
    return Number.isSafeInteger(cents) && cents > 0 ? cents : null
  }

  function statusMeta(status: string): { label: string; type: 'warning' | 'success' | 'info' | 'danger' } {
    return STATUS_MAP[status] || { label: status || '-', type: 'info' }
  }

  function actionLabel(action: string, stage?: string): string {
    if (action === 'cancel' && stage === 'tail') return '退款作废尾款'
    return ACTION_MAP[action] || action
  }

  function formatSize(size: number): string {
    if (!size) return '0 B'
    if (size < 1024) return `${size} B`
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
    return `${(size / 1024 / 1024).toFixed(1)} MB`
  }

  async function fetchList(): Promise<void> {
    loading.value = true
    try {
      const result = await fetchSettlements({
        stage: filters.stage || undefined,
        status: filters.status || undefined,
        keyword: filters.keyword.trim() || undefined,
        startDate: dateRange.value?.[0],
        endDate: dateRange.value?.[1],
        page: pagination.page,
        pageSize: pagination.pageSize,
      })
      list.value = result.list || []
      pagination.total = result.total || 0
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '获取核销列表失败'))
    } finally {
      loading.value = false
    }
  }

  /** 报表与列表共用阶段/关键词/日期条件，状态筛选不参与报表口径 */
  async function fetchReport(): Promise<void> {
    reportLoading.value = true
    try {
      report.value = await fetchSettlementReport({
        stage: filters.stage || undefined,
        keyword: filters.keyword.trim() || undefined,
        startDate: dateRange.value?.[0],
        endDate: dateRange.value?.[1],
      })
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '获取结算报表失败'))
    } finally {
      reportLoading.value = false
    }
  }

  async function fetchData(): Promise<void> {
    await Promise.all([fetchList(), fetchReport()])
  }

  function handleSearch(): void {
    pagination.page = 1
    fetchData()
  }

  function handleReset(): void {
    filters.stage = ''
    filters.status = ''
    filters.keyword = ''
    dateRange.value = null
    pagination.page = 1
    fetchData()
  }

  function handleSizeChange(): void {
    pagination.page = 1
    fetchData()
  }

  async function fetchRefunds(): Promise<void> {
    refundLoading.value = true
    try {
      const result = await fetchPrepayRefunds({
        status: refundFilters.status || undefined,
        keyword: refundFilters.keyword.trim() || undefined,
        page: refundPagination.page,
        pageSize: refundPagination.pageSize,
      })
      refunds.value = result.list || []
      refundPagination.total = result.total || 0
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '获取预付款退款列表失败'))
    } finally {
      refundLoading.value = false
    }
  }

  function handleRefundSearch(): void {
    refundPagination.page = 1
    fetchRefunds()
  }

  function handleRefundSizeChange(): void {
    refundPagination.page = 1
    fetchRefunds()
  }

  function openRefund(row: PrepayRefundTask): void {
    currentRefund.value = row
    refundForm.refundNo = ''
    refundForm.refundedAt = ''
    refundForm.remark = ''
    refundVisible.value = true
  }

  async function submitRefund(): Promise<void> {
    if (!currentRefund.value || refunding.value) return
    if (!refundForm.refundNo.trim()) {
      ElMessage.warning('请填写退款单号')
      return
    }
    if (!refundForm.refundedAt) {
      ElMessage.warning('请选择退款时间')
      return
    }
    refunding.value = true
    try {
      await registerPrepayRefund(currentRefund.value.id, {
        refundNo: refundForm.refundNo.trim(),
        refundedAt: refundForm.refundedAt,
        remark: refundForm.remark.trim() || undefined,
      })
      ElMessage.success('退款已登记')
      refundVisible.value = false
      await fetchRefunds()
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '登记退款失败'))
    } finally {
      refunding.value = false
    }
  }

  function openPay(row: CommissionSettlementListItem): void {
    currentRow.value = row
    payForm.remark = ''
    payForm.voucherId = ''
    voucherName.value = ''
    payVisible.value = true
  }

  function pickVoucher(): void {
    if (uploading.value) return
    fileInputRef.value?.click()
  }

  async function handleVoucherChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file || !currentRow.value) return
    if (!ACCEPTED_VOUCHER_TYPES.includes(file.type)) {
      ElMessage.warning('仅支持 JPG / PNG / WEBP / PDF 格式')
      return
    }
    if (file.size > MAX_VOUCHER_SIZE) {
      ElMessage.warning(`凭证文件不能超过 ${MAX_VOUCHER_SIZE / 1024 / 1024}MB`)
      return
    }

    uploading.value = true
    try {
      const voucher = await uploadSettlementVoucher(currentRow.value.settlementId, file)
      payForm.voucherId = voucher.id
      voucherName.value = voucher.fileName
      ElMessage.success('凭证上传成功')
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '凭证上传失败'))
    } finally {
      uploading.value = false
    }
  }

  async function submitPay(): Promise<void> {
    if (!currentRow.value || paying.value) return
    paying.value = true
    try {
      const result = await markSettlementPaid(currentRow.value.settlementId, {
        remark: payForm.remark.trim() || undefined,
        voucherId: payForm.voucherId || undefined,
      })
      ElMessage.success(result.settled ? '已标记打款，订单已结算' : '已标记为已打款')
      payVisible.value = false
      await fetchData()
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '标记打款失败'))
    } finally {
      paying.value = false
    }
  }

  function openReverse(row: CommissionSettlementListItem): void {
    currentRow.value = row
    reverseForm.refundNo = ''
    reverseForm.amount = ''
    reverseForm.refundedAt = currentDateTime()
    reverseForm.remark = ''
    reverseVisible.value = true
  }

  async function submitReverse(): Promise<void> {
    if (!currentRow.value || reversing.value) return
    const refundNo = reverseForm.refundNo.trim()
    const amountCents = parseAmountToCents(reverseForm.amount)
    if (!refundNo) {
      ElMessage.warning('请输入退款单号')
      return
    }
    if (!amountCents) {
      ElMessage.warning('请输入正确的退款金额，最多保留两位小数')
      return
    }
    if (!reverseForm.refundedAt) {
      ElMessage.warning('请选择退款时间')
      return
    }

    reversing.value = true
    try {
      const result = await reverseSettlement(currentRow.value.settlementId, {
        refundNo,
        amountCents,
        refundedAt: reverseForm.refundedAt,
        remark: reverseForm.remark.trim() || undefined,
      })
      ElMessage.success(
        result.status === 'canceled' ? '退款已登记，待打款尾款已作废' : '退款已登记，佣金已冲正'
      )
      reverseVisible.value = false
      await fetchData()
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '人工退款失败'))
    } finally {
      reversing.value = false
    }
  }

  function openOffset(row: CommissionSettlementListItem): void {
    currentRow.value = row
    offsetForm.offsetOrderId = ''
    offsetForm.remark = ''
    offsetVisible.value = true
  }

  async function submitOffset(): Promise<void> {
    if (!currentRow.value || offsetting.value) return
    const offsetOrderId = offsetForm.offsetOrderId.trim()
    if (!offsetOrderId) {
      ElMessage.warning('请输入欠款订单号')
      return
    }

    offsetting.value = true
    try {
      await offsetSettlement(currentRow.value.settlementId, {
        offsetOrderId,
        remark: offsetForm.remark.trim() || undefined,
      })
      ElMessage.success('佣金已完成人工抵扣')
      offsetVisible.value = false
      await fetchData()
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '人工抵扣失败'))
    } finally {
      offsetting.value = false
    }
  }

  async function handleCancelPrepay(row: CommissionSettlementListItem): Promise<void> {
    try {
      const { value } = await ElMessageBox.prompt(
        '作废后该笔预付不再参与结算，订单确认完成前可恢复。',
        '作废预付',
        {
          confirmButtonText: '确认作废',
          cancelButtonText: '取消',
          inputPlaceholder: '作废原因（可选）',
          inputValidator: (input) => (input && input.length > 200 ? '最多 200 个字符' : true),
        }
      )
      const result = await cancelPrepay(row.settlementId, value || '')
      ElMessage.success(result.changed ? '预付已作废' : '预付已处于作废状态')
      await fetchData()
    } catch (error) {
      if (error === 'cancel' || error === 'close') return
      ElMessage.error(getErrorMessage(error, '作废预付失败'))
    }
  }

  async function handleRestorePrepay(row: CommissionSettlementListItem): Promise<void> {
    try {
      const { value } = await ElMessageBox.prompt(
        '恢复后该笔预付重新进入待打款状态。',
        '恢复预付',
        {
          confirmButtonText: '确认恢复',
          cancelButtonText: '取消',
          inputPlaceholder: '恢复原因（可选）',
          inputValidator: (input) => (input && input.length > 200 ? '最多 200 个字符' : true),
        }
      )
      const result = await restorePrepay(row.settlementId, value || '')
      ElMessage.success(result.changed ? '预付已恢复' : '预付已处于待打款状态')
      await fetchData()
    } catch (error) {
      if (error === 'cancel' || error === 'close') return
      ElMessage.error(getErrorMessage(error, '恢复预付失败'))
    }
  }

  async function openDetail(row: CommissionSettlementListItem): Promise<void> {
    detailVisible.value = true
    detailLoading.value = true
    detail.value = null
    try {
      detail.value = await fetchSettlementDetail(row.settlementId)
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '获取核销详情失败'))
    } finally {
      detailLoading.value = false
    }
  }

  async function handleDownload(voucher: CommissionSettlementVoucherView): Promise<void> {
    try {
      const blob = await downloadCommissionVoucher(voucher.id)
      saveBlob(blob, voucher.fileName || '凭证')
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '下载凭证失败'))
    }
  }

  onMounted(() => {
    fetchData()
    fetchRefunds()
  })

  return {
    filters,
    dateRange,
    drawerStartDate,
    drawerEndDate,
    filterDrawer,
    statsExpanded,
    expandedStage,
    list,
    loading,
    pagination,
    report,
    reportLoading,
    currentRow,
    payVisible,
    paying,
    payForm,
    voucherName,
    uploading,
    fileInputRef,
    reverseVisible,
    reversing,
    reverseForm,
    isPendingTailRefund,
    offsetVisible,
    offsetting,
    offsetForm,
    detailVisible,
    detailLoading,
    detail,
    refunds,
    refundLoading,
    refundFilters,
    refundPagination,
    refundVisible,
    refunding,
    currentRefund,
    refundForm,
    formatTime,
    filterChips,
    activeFilterCount,
    openFilterDrawer,
    pageRef,
    toggleStage,
    hasRowActions,
    handleCardCommand,
    statusMeta,
    actionLabel,
    formatSize,
    fetchData,
    handleSearch,
    handleReset,
    handleSizeChange,
    fetchRefunds,
    handleRefundSearch,
    handleRefundSizeChange,
    openRefund,
    submitRefund,
    openPay,
    pickVoucher,
    handleVoucherChange,
    submitPay,
    openReverse,
    submitReverse,
    openOffset,
    submitOffset,
    handleCancelPrepay,
    handleRestorePrepay,
    openDetail,
    handleDownload,
    isMobile,
    offset,
    hintText,
    formatCentsAsYuan,
    VOUCHER_UPLOAD,
  }
}
