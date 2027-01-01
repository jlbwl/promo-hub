import { computed, nextTick, onMounted, reactive, ref, type ComponentPublicInstance } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { get } from '@promo/shared/utils/request'
import { formatCents, formatCentsWithSymbol, formatDate, yuanToCents } from '@promo/shared/utils/helpers'
import { SETTLEMENT_BATCH_STATUS_OPTIONS } from '@promo/shared/utils/constants'
import type {
  CommissionPaidBatch,
  CommissionPaidBatchItem,
  Manager,
  PlatformLedgerOverview,
  PlatformReceipt,
  PlatformReceiptDetail,
  PlatformReceiptVoucher,
  SettlementBatch,
  SettlementReconciliation,
} from '@promo/shared/types'
import {
  adjustPlatformReceiptAmount,
  createPlatformReceipt,
  downloadPlatformReceiptVoucher,
  exportCommissionPaidBatchCsv,
  exportItemsCsv,
  exportPlatformLedgerCsv,
  exportPlatformReceiptsCsv,
  fetchBatches,
  fetchCommissionPaidBatchItems,
  fetchCommissionPaidBatches,
  fetchPlatformLedger,
  fetchPlatformReceiptDetail,
  fetchPlatformReceipts,
  fetchReconciliation,
  recalculatePlatformReceipt,
  registerPlatformReceiptPayment,
  reviewPlatformReceipt,
  saveBlob,
  uploadPlatformReceiptVoucher,
} from '../api'
import {
  batchStatusTag,
  batchStatusText,
  dateRangeQuery,
  isDateRangeReversed,
  showSettlementError,
  toDateRange,
} from '../utils'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import MobileFilterDrawer from '../../../components/MobileFilterDrawer.vue'

/**
 * SettlementAdminView 的页面逻辑：只做搬迁，绑定名与行为保持不变，模板与样式留在 SFC 内。
 */
export function useSettlementAdminView() {
  const router = useRouter()
  const { isMobile } = useIsMobile()
  const filterDrawer = ref<InstanceType<typeof MobileFilterDrawer> | null>(null)
  const ledgerTabsRef = ref<ComponentPublicInstance | null>(null)
  // 移动端隐藏每页条数，避免分页器超出视口
  const paginationLayout = computed(() =>
    isMobile.value ? 'prev, pager, next' : 'total, sizes, prev, pager, next',
  )

  const exporting = ref(false)
  const list = ref<SettlementBatch[]>([])
  const pagination = reactive({ page: 1, pageSize: 20 })
  const managers = ref<Manager[]>([])

  const filterManager = ref('')
  const filterStatus = ref('')
  const filterKeyword = ref('')
  const filterDateRange = ref<string[] | null>(null)

  // 平台资金台账：经理结算 / 团队结算 / 应收收款单 / 净额对账
  const activeTab = ref<'batch' | 'commission' | 'receipt' | 'ledger'>('batch')
  // 2.9：4 个 Tab 独立维护 loading/error/total，避免切换页签时串用彼此的加载态与总数
  const tabLoading = reactive({ batch: false, commission: false, receipt: false, ledger: false })
  const tabError = reactive({ batch: false, commission: false, receipt: false, ledger: false })
  const tabTotal = reactive({ batch: 0, commission: 0, receipt: 0, ledger: 0 })
  const loading = computed(() => tabLoading[activeTab.value])
  // 当前页签是否加载失败：失败时展示失败态与重试入口
  const loadError = computed(() => tabError[activeTab.value])
  const currentTotal = computed(() => tabTotal[activeTab.value])
  // 请求序号：只接受各 Tab 最后一次请求的响应，防止慢响应覆盖新页签/新筛选的数据
  const fetchSeq: Record<'batch' | 'commission' | 'receipt' | 'ledger', number> = {
    batch: 0,
    commission: 0,
    receipt: 0,
    ledger: 0,
  }
  const filterStage = ref('')
  const filterReceiptStatus = ref('')
  const commissionList = ref<CommissionPaidBatch[]>([])
  const receiptList = ref<PlatformReceipt[]>([])
  const ledgerOverview = ref<PlatformLedgerOverview | null>(null)
  const ledgerExporting = ref<'receivable' | 'payable' | ''>('')
  const ledgerEntries = computed(() => ledgerOverview.value?.entries || [])
  const ledgerSummary = computed(
    () =>
      ledgerOverview.value?.summary || {
        receivable: { receiptCount: 0, dueCents: 0, receivedCents: 0, pendingCents: 0 },
        payable: { itemCount: 0, amountCents: 0, prepayCents: 0, tailCents: 0 },
        netCents: 0,
      }
  )
  const RECEIPT_STATUS_OPTIONS = [
    { value: 'unregistered', label: '应缴未登记' },
    { value: 'registered', label: '已登记待确认' },
    { value: 'confirmed', label: '已确认到账' },
  ]
  const filterKeywordPlaceholder = computed(() => {
    if (activeTab.value === 'batch') return '批次号 / 经理'
    if (activeTab.value === 'commission') return '批次号 / 经理 / 团队'
    if (activeTab.value === 'ledger') return '经理 / 团队'
    return '收款单号 / 经理 / 团队'
  })
  const currentList = computed(() => {
    if (activeTab.value === 'batch') return list.value
    if (activeTab.value === 'commission') return commissionList.value
    if (activeTab.value === 'ledger') return ledgerEntries.value
    return receiptList.value
  })

  const receiptStatusTag = (status: string) => {
    if (status === 'confirmed') return 'success'
    if (status === 'registered') return 'warning'
    return 'info'
  }

  /** 时间统一格式化：接口返回 ISO，卡片与表格展示到分钟 */
  const formatLedgerTime = (value: string | null | undefined) =>
    value ? formatDate(value, 'YYYY-MM-DD HH:mm') : '—'

  const paidDetailVisible = ref(false)
  const paidDetailLoading = ref(false)
  const paidDetailRows = ref<CommissionPaidBatchItem[]>([])
  const paidDetailTitle = ref('打款明细')
  const paidExporting = ref(false)

  // ============ 平台应收（经理 → 平台） ============
  const receiptExporting = ref(false)
  const createReceiptVisible = ref(false)
  const createReceiptSubmitting = ref(false)
  const createReceiptForm = reactive({
    managerId: '',
    periodRange: null as string[] | null,
    remark: '',
  })
  const receiptDetailVisible = ref(false)
  const receiptDetailLoading = ref(false)
  const receiptDetail = ref<PlatformReceiptDetail | null>(null)
  const receiptActionLoading = ref(false)
  const adjustFormVisible = ref(false)
  const adjustForm = reactive({ amount: '', remark: '' })
  const payFormVisible = ref(false)
  const payForm = reactive({ amount: '', paidAccount: '', paidVoucherNo: '' })
  const receiptVoucherFile = ref<File | null>(null)
  const rejectFormVisible = ref(false)
  const rejectForm = reactive({ remark: '' })

  // 元 → 整数分统一使用 shared 实现

  const resetReceiptForms = () => {
    adjustFormVisible.value = false
    payFormVisible.value = false
    rejectFormVisible.value = false
    adjustForm.amount = ''
    adjustForm.remark = ''
    payForm.amount = ''
    payForm.paidAccount = ''
    payForm.paidVoucherNo = ''
    receiptVoucherFile.value = null
    rejectForm.remark = ''
  }

  const applyReceiptDetail = (detail: PlatformReceiptDetail) => {
    receiptDetail.value = detail
    const index = receiptList.value.findIndex((item) => item.id === detail.receipt.id)
    if (index >= 0) {
      receiptList.value[index] = detail.receipt
    }
  }

  const openCreateReceipt = () => {
    createReceiptForm.managerId = ''
    createReceiptForm.periodRange = null
    createReceiptForm.remark = ''
    createReceiptVisible.value = true
  }

  const handleCreateReceipt = async () => {
    if (createReceiptSubmitting.value) return
    if (!createReceiptForm.managerId) {
      ElMessage.warning('请选择经理')
      return
    }
    if (!createReceiptForm.periodRange || createReceiptForm.periodRange.length !== 2) {
      ElMessage.warning('请选择应收周期')
      return
    }
    createReceiptSubmitting.value = true
    try {
      const result = await createPlatformReceipt({
        managerId: createReceiptForm.managerId,
        periodStart: createReceiptForm.periodRange[0],
        periodEnd: createReceiptForm.periodRange[1],
        remark: createReceiptForm.remark.trim() || undefined,
      })
      ElMessage.success(result.replayed ? '该周期应收单已存在' : '应收单已创建')
      createReceiptVisible.value = false
      await fetchReceiptData()
      applyReceiptDetail(result)
    } catch (error) {
      showSettlementError(error, '创建应收单失败')
    } finally {
      createReceiptSubmitting.value = false
    }
  }

  const openReceiptDetail = async (row: PlatformReceipt, mode?: 'adjust') => {
    receiptDetailVisible.value = true
    receiptDetailLoading.value = true
    receiptDetail.value = null
    resetReceiptForms()
    try {
      const detail = await fetchPlatformReceiptDetail(row.id)
      applyReceiptDetail(detail)
      if (mode === 'adjust') {
        adjustFormVisible.value = true
        adjustForm.amount = (detail.receipt.dueAmountCents / 100).toFixed(2)
      }
    } catch (error) {
      showSettlementError(error, '加载应收详情失败')
    } finally {
      receiptDetailLoading.value = false
    }
  }

  const handleRecalculateReceipt = async () => {
    if (!receiptDetail.value || receiptActionLoading.value) return
    receiptActionLoading.value = true
    try {
      const detail = await recalculatePlatformReceipt(receiptDetail.value.receipt.id)
      applyReceiptDetail(detail)
      ElMessage.success(detail.changed ? '应缴金额已重算' : '应缴金额无变化')
    } catch (error) {
      showSettlementError(error, '重算应缴金额失败', 'recompute')
    } finally {
      receiptActionLoading.value = false
    }
  }

  const handleAdjustReceiptAmount = async () => {
    if (!receiptDetail.value || receiptActionLoading.value) return
    const amountCents = yuanToCents(adjustForm.amount)
    if (amountCents === null) {
      ElMessage.warning('请输入正确的应缴金额')
      return
    }
    receiptActionLoading.value = true
    try {
      const detail = await adjustPlatformReceiptAmount(receiptDetail.value.receipt.id, {
        amountCents,
        remark: adjustForm.remark.trim() || undefined,
      })
      applyReceiptDetail(detail)
      adjustFormVisible.value = false
      ElMessage.success(detail.changed === false ? '金额未变化' : '应缴金额已调整')
    } catch (error) {
      showSettlementError(error, '调整应缴金额失败', 'adjust')
    } finally {
      receiptActionLoading.value = false
    }
  }

  const handleReceiptFileChange = (event: Event) => {
    const input = event.target as HTMLInputElement
    receiptVoucherFile.value = input.files?.[0] || null
  }

  const handleRegisterReceiptPayment = async () => {
    if (!receiptDetail.value || receiptActionLoading.value) return
    const receipt = receiptDetail.value.receipt
    const amountCents = payForm.amount.trim()
      ? yuanToCents(payForm.amount)
      : receipt.dueAmountCents
    if (amountCents === null || amountCents <= 0) {
      ElMessage.warning('请输入正确的付款金额')
      return
    }
    if (!payForm.paidAccount.trim()) {
      ElMessage.warning('请填写付款账户摘要')
      return
    }
    receiptActionLoading.value = true
    try {
      let voucherId = ''
      if (receiptVoucherFile.value) {
        try {
          const voucher = await uploadPlatformReceiptVoucher(receipt.id, receiptVoucherFile.value)
          voucherId = voucher.id
        } catch (error) {
          showSettlementError(error, '凭证上传失败', 'voucher')
          return
        }
      }
      const detail = await registerPlatformReceiptPayment(receipt.id, {
        amountCents,
        paidAccount: payForm.paidAccount.trim(),
        paidVoucherNo: payForm.paidVoucherNo.trim() || undefined,
        voucherId: voucherId || undefined,
      })
      applyReceiptDetail(detail)
      payFormVisible.value = false
      await fetchReceiptData()
      ElMessage.success('付款登记成功，等待平台确认')
    } catch (error) {
      showSettlementError(error, '登记付款失败', 'register')
    } finally {
      receiptActionLoading.value = false
    }
  }

  const handleConfirmReceipt = async () => {
    if (!receiptDetail.value || receiptActionLoading.value) return
    receiptActionLoading.value = true
    try {
      const detail = await reviewPlatformReceipt(receiptDetail.value.receipt.id, 'approve', '')
      applyReceiptDetail(detail)
      await fetchReceiptData()
      ElMessage.success('已确认到账')
    } catch (error) {
      showSettlementError(error, '确认到账失败', 'review')
    } finally {
      receiptActionLoading.value = false
    }
  }

  const handleRejectReceipt = async () => {
    if (!receiptDetail.value || receiptActionLoading.value) return
    const remark = rejectForm.remark.trim()
    if (!remark) {
      ElMessage.warning('驳回时必须填写原因')
      return
    }
    receiptActionLoading.value = true
    try {
      const detail = await reviewPlatformReceipt(receiptDetail.value.receipt.id, 'reject', remark)
      applyReceiptDetail(detail)
      rejectFormVisible.value = false
      rejectForm.remark = ''
      await fetchReceiptData()
      ElMessage.success('已驳回，应收单退回「应缴未登记」')
    } catch (error) {
      showSettlementError(error, '驳回失败')
    } finally {
      receiptActionLoading.value = false
    }
  }

  const handleQuickConfirmReceipt = async (row: PlatformReceipt) => {
    if (receiptActionLoading.value) return
    receiptActionLoading.value = true
    try {
      await reviewPlatformReceipt(row.id, 'approve', '')
      await fetchReceiptData()
      ElMessage.success('已确认到账')
    } catch (error) {
      showSettlementError(error, '确认到账失败', 'review')
    } finally {
      receiptActionLoading.value = false
    }
  }

  const downloadReceiptVoucher = async (voucher: PlatformReceiptVoucher) => {
    try {
      const blob = await downloadPlatformReceiptVoucher(voucher.id)
      saveBlob(blob, voucher.fileName || `收款凭证_${voucher.id}`)
    } catch (error) {
      showSettlementError(error, '下载凭证失败')
    }
  }

  const handleExportReceipts = async () => {
    if (receiptExporting.value) return
    receiptExporting.value = true
    try {
      const blob = await exportPlatformReceiptsCsv({
        managerId: filterManager.value || undefined,
        status: filterReceiptStatus.value || undefined,
        keyword: filterKeyword.value.trim() || undefined,
        periodStart: filterDateRange.value?.[0] || undefined,
        periodEnd: filterDateRange.value?.[1] || undefined,
      })
      saveBlob(blob, `平台应收_${formatDate(new Date(), 'YYYY-MM-DD')}.csv`)
    } catch (error) {
      showSettlementError(error, '导出应收列表失败')
    } finally {
      receiptExporting.value = false
    }
  }

  const reconciliationVisible = ref(false)
  const reconLoading = ref(false)
  const reconDateRange = ref<string[] | null>(null)
  const reconManager = ref('')
  const summary = reactive({
    batchCount: 0,
    itemCount: 0,
    totalPayableCents: 0,
    fundingConfirmedCents: 0,
    paidCents: 0,
    confirmedCents: 0,
    failedCount: 0,
    canceledCount: 0,
  })
  const byManager = ref<SettlementReconciliation['byManager']>([])

  const fetchManagers = async () => {
    try {
      const res = await get<Manager[]>('/managers')
      managers.value = res.data || []
    } catch {
      managers.value = []
    }
  }

  const fetchBatchesData = async () => {
    const seq = ++fetchSeq.batch
    tabLoading.batch = true
    tabError.batch = false
    try {
      const result = await fetchBatches({
        managerId: filterManager.value || undefined,
        status: filterStatus.value || undefined,
        keyword: filterKeyword.value.trim() || undefined,
        ...dateRangeQuery(filterDateRange.value),
        page: pagination.page,
        pageSize: pagination.pageSize,
      })
      if (seq !== fetchSeq.batch) return
      list.value = result.list || []
      tabTotal.batch = result.total || 0
    } catch (error) {
      if (seq !== fetchSeq.batch) return
      tabError.batch = true
      showSettlementError(error, '获取结算批次失败')
    } finally {
      if (seq === fetchSeq.batch) tabLoading.batch = false
    }
  }

  const fetchCommissionPaidData = async () => {
    const seq = ++fetchSeq.commission
    tabLoading.commission = true
    tabError.commission = false
    try {
      const result = await fetchCommissionPaidBatches({
        managerId: filterManager.value || undefined,
        stage: filterStage.value || undefined,
        keyword: filterKeyword.value.trim() || undefined,
        ...dateRangeQuery(filterDateRange.value),
        page: pagination.page,
        pageSize: pagination.pageSize,
      })
      if (seq !== fetchSeq.commission) return
      commissionList.value = result.list || []
      tabTotal.commission = result.total || 0
    } catch (error) {
      if (seq !== fetchSeq.commission) return
      tabError.commission = true
      showSettlementError(error, '获取团队结算数据失败')
    } finally {
      if (seq === fetchSeq.commission) tabLoading.commission = false
    }
  }

  const fetchReceiptData = async () => {
    const seq = ++fetchSeq.receipt
    tabLoading.receipt = true
    tabError.receipt = false
    try {
      const result = await fetchPlatformReceipts({
        managerId: filterManager.value || undefined,
        status: filterReceiptStatus.value || undefined,
        keyword: filterKeyword.value.trim() || undefined,
        periodStart: filterDateRange.value?.[0] || undefined,
        periodEnd: filterDateRange.value?.[1] || undefined,
        page: pagination.page,
        pageSize: pagination.pageSize,
      })
      if (seq !== fetchSeq.receipt) return
      receiptList.value = result.list || []
      tabTotal.receipt = result.total || 0
    } catch (error) {
      if (seq !== fetchSeq.receipt) return
      tabError.receipt = true
      showSettlementError(error, '获取应收收款单失败')
    } finally {
      if (seq === fetchSeq.receipt) tabLoading.receipt = false
    }
  }

  const fetchLedgerData = async () => {
    const seq = ++fetchSeq.ledger
    tabLoading.ledger = true
    tabError.ledger = false
    try {
      const overview = await fetchPlatformLedger({
        managerId: filterManager.value || undefined,
        keyword: filterKeyword.value.trim() || undefined,
        startDate: filterDateRange.value?.[0] || undefined,
        endDate: filterDateRange.value?.[1] || undefined,
      })
      if (seq !== fetchSeq.ledger) return
      ledgerOverview.value = overview
    } catch (error) {
      if (seq !== fetchSeq.ledger) return
      tabError.ledger = true
      showSettlementError(error, '获取净额对账失败')
    } finally {
      if (seq === fetchSeq.ledger) tabLoading.ledger = false
    }
  }

  const handleExportLedger = async (source: 'receivable' | 'payable') => {
    if (ledgerExporting.value) return
    ledgerExporting.value = source
    try {
      const blob = await exportPlatformLedgerCsv({
        source,
        managerId: filterManager.value || undefined,
        keyword: filterKeyword.value.trim() || undefined,
        startDate: filterDateRange.value?.[0] || undefined,
        endDate: filterDateRange.value?.[1] || undefined,
      })
      saveBlob(blob, `净额对账_${source === 'receivable' ? '应收' : '应付'}.csv`)
    } catch (error) {
      showSettlementError(error, '导出净额对账失败')
    } finally {
      ledgerExporting.value = ''
    }
  }

  const refreshCurrent = () => {
    if (activeTab.value === 'batch') {
      fetchBatchesData()
      return
    }
    if (activeTab.value === 'commission') {
      fetchCommissionPaidData()
      return
    }
    if (activeTab.value === 'ledger') {
      fetchLedgerData()
      return
    }
    fetchReceiptData()
  }

  // 移动端下拉刷新：复用 refreshCurrent，保持与按钮刷新同一口径（桌面端不注册手势）
  const pageRef = ref<HTMLElement | null>(null)
  const { offset, hintText } = usePullToRefresh(() => refreshCurrent(), pageRef)

  const handleFilterChange = () => {
    pagination.page = 1
    refreshCurrent()
  }

  const handleTabChange = () => {
    pagination.page = 1
    refreshCurrent()
    // 移动端页签单行滚动：切换后把当前项滚到可视区
    if (!isMobile.value) return
    nextTick(() => {
      const root = ledgerTabsRef.value?.$el as HTMLElement | undefined
      const active = root?.querySelector('.el-radio-button.is-active')
      active?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })
    })
  }

  const handleReset = () => {
    filterManager.value = ''
    filterStatus.value = ''
    filterStage.value = ''
    filterReceiptStatus.value = ''
    filterKeyword.value = ''
    filterDateRange.value = null
    handleFilterChange()
  }

  // 移动端筛选抽屉：日期拆成起止两个单日选择，避免范围面板在窄屏被裁切
  const drawerStartDate = ref('')
  const drawerEndDate = ref('')

  const openFilterDrawer = () => {
    drawerStartDate.value = filterDateRange.value?.[0] || ''
    drawerEndDate.value = filterDateRange.value?.[1] || ''
    filterDrawer.value?.open()
  }

  const handleDrawerConfirm = () => {
    if (isDateRangeReversed(drawerStartDate.value, drawerEndDate.value)) {
      ElMessage.warning('开始日期不能晚于结束日期')
      return
    }
    // 只选一端时保留其位置：开始日期仍是下界、结束日期仍是上界，
    // 不能压缩数组，否则只选结束日期会被当成开始日期造成区间反转
    filterDateRange.value = toDateRange(drawerStartDate.value, drawerEndDate.value)
    handleFilterChange()
  }

  // 移动端筛选抽屉重置：清空条件后刷新并收起抽屉
  const handleDrawerReset = () => {
    drawerStartDate.value = ''
    drawerEndDate.value = ''
    handleReset()
    filterDrawer.value?.close()
  }

  const openDetail = (row: SettlementBatch) => {
    router.push(`/settlements/${row.id}`)
  }

  const handleExportItems = async () => {
    if (exporting.value) return
    exporting.value = true
    try {
      const blob = await exportItemsCsv({
        managerId: filterManager.value || undefined,
        status: filterStatus.value || undefined,
        keyword: filterKeyword.value.trim() || undefined,
        ...dateRangeQuery(filterDateRange.value),
      })
      saveBlob(blob, `结算明细_${formatDate(new Date(), 'YYYY-MM-DD')}.csv`)
    } catch (error) {
      showSettlementError(error, '导出明细失败')
    } finally {
      exporting.value = false
    }
  }

  const openCommissionDetail = async (row: CommissionPaidBatch) => {
    paidDetailVisible.value = true
    paidDetailLoading.value = true
    paidDetailRows.value = []
    paidDetailTitle.value = `${row.batchNo} · 打款明细`
    try {
      const result = await fetchCommissionPaidBatchItems({
        payDate: row.payDate,
        settleStage: row.settleStage,
        managerId: row.managerId,
        teamName: row.teamName,
      })
      paidDetailRows.value = result.list || []
    } catch (error) {
      showSettlementError(error, '获取打款明细失败')
    } finally {
      paidDetailLoading.value = false
    }
  }

  const handleExportCommissionBatch = async (row: CommissionPaidBatch) => {
    if (paidExporting.value) return
    paidExporting.value = true
    try {
      const blob = await exportCommissionPaidBatchCsv({
        payDate: row.payDate,
        settleStage: row.settleStage,
        managerId: row.managerId,
        teamName: row.teamName,
      })
      const typeText = row.settleStage === 'tail' ? '尾款' : '预付'
      saveBlob(blob, `${typeText}打款_${row.payDate}_${row.teamName || row.managerNameSnapshot}.csv`)
    } catch (error) {
      showSettlementError(error, '导出打款明细失败')
    } finally {
      paidExporting.value = false
    }
  }

  const openReconciliation = () => {
    reconciliationVisible.value = true
    if (!reconDateRange.value) {
      const now = new Date()
      const first = new Date(now.getFullYear(), now.getMonth(), 1)
      const fmt = (date: Date) =>
        `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      reconDateRange.value = [fmt(first), fmt(now)]
    }
    loadReconciliation()
  }

  const loadReconciliation = async () => {
    reconLoading.value = true
    try {
      const result = await fetchReconciliation({
        managerId: reconManager.value || undefined,
        startDate: reconDateRange.value?.[0],
        endDate: reconDateRange.value?.[1],
      })
      Object.assign(summary, result.summary || {})
      byManager.value = result.byManager || []
    } catch (error) {
      showSettlementError(error, '获取对账汇总失败')
    } finally {
      reconLoading.value = false
    }
  }

  /** 对账汇总导出（前端按当前汇总结果生成 CSV，金额用元且保留两位小数） */
  const handleExportReconciliation = () => {
    const header = ['经理/团队', '批次数', '明细数', '应付总额(元)', '经理已付到账(元)', '平台已打款(元)', '推广者已到账(元)']
    const escape = (value: unknown) => {
      let text = String(value ?? '')
      // 防 CSV 公式注入：Excel/Sheets 会执行以这些字符开头的单元格
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
      return `"${text.replace(/"/g, '""')}"`
    }
    const rows = byManager.value.map((row) => [
      row.managerNameSnapshot || row.managerId,
      row.batchCount,
      row.itemCount,
      formatCents(row.totalPayableCents),
      formatCents(row.fundingConfirmedCents),
      formatCents(row.paidCents),
      formatCents(row.confirmedCents),
    ])
    rows.push([
      '合计',
      summary.batchCount,
      summary.itemCount,
      formatCents(summary.totalPayableCents),
      formatCents(summary.fundingConfirmedCents),
      formatCents(summary.paidCents),
      formatCents(summary.confirmedCents),
    ])
    const csv = [header, ...rows].map((line) => line.map(escape).join(',')).join('\r\n')
    const range = reconDateRange.value?.length === 2 ? `${reconDateRange.value[0]}_${reconDateRange.value[1]}` : '全部'
    saveBlob(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' }), `结算对账汇总_${range}.csv`)
  }

  onMounted(() => {
    fetchManagers()
    fetchBatchesData()
  })

  return {
    filterDrawer,
    ledgerTabsRef,
    paginationLayout,
    exporting,
    list,
    pagination,
    managers,
    filterManager,
    filterStatus,
    filterKeyword,
    filterDateRange,
    activeTab,
    loading,
    loadError,
    currentTotal,
    filterStage,
    filterReceiptStatus,
    commissionList,
    receiptList,
    ledgerExporting,
    ledgerEntries,
    ledgerSummary,
    RECEIPT_STATUS_OPTIONS,
    filterKeywordPlaceholder,
    currentList,
    receiptStatusTag,
    formatLedgerTime,
    paidDetailVisible,
    paidDetailLoading,
    paidDetailRows,
    paidDetailTitle,
    receiptExporting,
    createReceiptVisible,
    createReceiptSubmitting,
    createReceiptForm,
    receiptDetailVisible,
    receiptDetailLoading,
    receiptDetail,
    receiptActionLoading,
    adjustFormVisible,
    adjustForm,
    payFormVisible,
    payForm,
    rejectFormVisible,
    rejectForm,
    openCreateReceipt,
    handleCreateReceipt,
    openReceiptDetail,
    handleRecalculateReceipt,
    handleAdjustReceiptAmount,
    handleReceiptFileChange,
    handleRegisterReceiptPayment,
    handleConfirmReceipt,
    handleRejectReceipt,
    handleQuickConfirmReceipt,
    downloadReceiptVoucher,
    handleExportReceipts,
    reconciliationVisible,
    reconLoading,
    reconDateRange,
    reconManager,
    summary,
    byManager,
    handleExportLedger,
    refreshCurrent,
    pageRef,
    handleFilterChange,
    handleTabChange,
    handleReset,
    drawerStartDate,
    drawerEndDate,
    openFilterDrawer,
    handleDrawerConfirm,
    handleDrawerReset,
    openDetail,
    handleExportItems,
    openCommissionDetail,
    handleExportCommissionBatch,
    openReconciliation,
    loadReconciliation,
    handleExportReconciliation,
    isMobile,
    offset,
    hintText,
    formatCents,
    formatCentsWithSymbol,
    SETTLEMENT_BATCH_STATUS_OPTIONS,
    batchStatusTag,
    batchStatusText,
  }
}
