import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowLeft } from '@element-plus/icons-vue'
import { formatCents, formatCentsWithSymbol, formatDate } from '@promo/shared/utils/helpers'
import type {
  SettlementBatch,
  SettlementBatchDetail,
  SettlementItem,
  TeamTailBackfillPreview,
  TeamTailCarryoverHealthAnomaly,
  TeamTailCarryoverHealthResult,
  TeamTailPreviewKind,
  TeamTailPreviewOrder,
  TeamTailPreviewResult,
  TeamTailSettlementDetail,
  TeamTailSettlementItemRecord,
  TeamTailSettlementRecord,
  TeamTailSettlementVoucherRecord,
} from '@promo/shared/types'
import {
  batchConfirmTeamTailSettlements,
  confirmItem,
  confirmTeamTailSettlement,
  downloadVoucher,
  exportBatchCsv,
  exportTeamTailPreviewCsv,
  exportTeamTailSettlementsCsv,
  fetchBatchDetail,
  fetchTeamTailBackfillPreview,
  fetchTeamTailCarryoverHealth,
  fetchTeamTailPreview,
  fetchTeamTailSettlementDetail,
  fetchTeamTailSettlements,
  generateTeamTailSettlements,
  recalculateTeamTailSettlement,
  reopenTeamTailSettlement,
  reviewFunding,
  saveBlob,
  uploadTeamTailVoucher,
} from '../api'
import {
  batchStatusTag,
  batchStatusText,
  canRegisterFunding,
  canRegisterPayout,
  canUploadVoucher,
  itemStatusTag,
  itemStatusText,
  maskPhoneText,
  remainingCents,
  resolveSettlementError,
  showSettlementError,
} from '../utils'

/**
 * SettlementAdminDetailView 的页面逻辑：只做搬迁，绑定名与行为保持不变，模板与样式留在 SFC 内。
 */
export function useSettlementAdminDetailView() {
  const route = useRoute()
  const router = useRouter()

  /** 时间展示统一走共享格式化：接口返回 ISO 瞬时，固定按北京时间展示 */
  const formatLedgerTime = (value: string | null | undefined): string =>
    value ? formatDate(value, 'YYYY-MM-DD HH:mm') : ''

  const batchId = String(route.params.id || '')
  const detail = ref<SettlementBatchDetail | null>(null)
  const loading = ref(false)
  const loadError = ref('')
  const exporting = ref(false)
  const uploadedVoucherId = ref('')
  const fundingVisible = ref(false)
  const payVisible = ref(false)
  const payingItem = ref<SettlementItem | null>(null)

  const teamPreview = ref<TeamTailPreviewResult | null>(null)
  const teamPreviewLoading = ref(false)
  const teamPreviewError = ref('')
  const exportingTeamPreview = ref(false)

  const teamSettlements = ref<TeamTailSettlementRecord[]>([])
  const teamSettlementsLoading = ref(false)
  const generatingSettlements = ref(false)
  const recalculatingId = ref('')
  const confirmingId = ref('')
  const reopeningId = ref('')
  const teamTailPayVisible = ref(false)
  const teamTailPayTarget = ref<TeamTailSettlementRecord | null>(null)
  const teamVoucherDownloadingId = ref('')
  const teamVoucherUploadingId = ref('')
  const teamSettlementTableRef = ref()
  const selectedSettlements = ref<TeamTailSettlementRecord[]>([])
  const batchConfirming = ref(false)
  const exportingTeamSettlements = ref(false)
  const batchPayVisible = ref(false)
  const batchPayTargets = ref<TeamTailSettlementRecord[]>([])
  const adjustVisible = ref(false)
  const adjustTarget = ref<TeamTailSettlementRecord | null>(null)
  const settlementDetailVisible = ref(false)
  const settlementDetailLoading = ref(false)
  const settlementDetail = ref<TeamTailSettlementDetail | null>(null)
  const exportingSettlementDetail = ref(false)
  const backfillVisible = ref(false)
  const backfillLoading = ref(false)
  const backfillGenerating = ref(false)
  const backfillPreview = ref<TeamTailBackfillPreview | null>(null)
  const carryoverHealth = ref<TeamTailCarryoverHealthResult | null>(null)
  const carryoverHealthLoading = ref(false)

  const batch = computed<SettlementBatch>(() => detail.value?.batch as SettlementBatch)
  const items = computed<SettlementItem[]>(() => detail.value?.items || [])
  const vouchers = computed(() => detail.value?.vouchers || [])
  const isManagerOnly = computed(() => batch.value?.settleMode === 'manager_only')
  /** 仅复核通过（completed）的经理结算批次可预览团队尾款 */
  const canPreviewTeamTail = computed(
    () => batch.value?.status === 'completed' && batch.value?.settleMode === 'manager_only'
  )

  const fetchDetail = async () => {
    loading.value = true
    try {
      detail.value = await fetchBatchDetail(batchId)
      loadError.value = ''
      if (canPreviewTeamTail.value) {
        void loadTeamPreview()
        void loadTeamTailSettlements()
      }
    } catch (error) {
      loadError.value = showSettlementError(error, '获取批次详情失败')
    } finally {
      loading.value = false
    }
  }

  /** 只读预览：纯查询，不落库、不生成结算单 */
  const loadTeamPreview = async () => {
    if (teamPreviewLoading.value || !canPreviewTeamTail.value) return
    teamPreviewLoading.value = true
    teamPreviewError.value = ''
    try {
      teamPreview.value = await fetchTeamTailPreview(batchId)
    } catch (error) {
      teamPreview.value = null
      teamPreviewError.value = resolveSettlementError(error, '获取团队尾款预览失败')
    } finally {
      teamPreviewLoading.value = false
    }
  }

  const ordersByTeam = (teamKey: string): TeamTailPreviewOrder[] =>
    (teamPreview.value?.orders || []).filter((order) => order.teamKey === teamKey)

  const ORDER_KIND_TEXT: Record<TeamTailPreviewKind, string> = {
    qualified: '合格',
    rejected: '驳回',
    pending: '未到期',
    exception: '异常',
  }
  const ORDER_KIND_TAG: Record<TeamTailPreviewKind, 'success' | 'danger' | 'warning' | 'info'> = {
    qualified: 'success',
    rejected: 'danger',
    pending: 'warning',
    exception: 'info',
  }
  const orderKindText = (kind: TeamTailPreviewKind): string => ORDER_KIND_TEXT[kind] || kind
  const orderKindTag = (kind: TeamTailPreviewKind) => ORDER_KIND_TAG[kind] || 'info'

  const TEAM_SETTLEMENT_STATUS_TEXT: Record<string, string> = {
    draft: '待确认',
    confirmed: '已确认',
    paid: '已打款',
    no_payment: '无需打款',
  }
  const teamSettlementStatusText = (status: string): string =>
    TEAM_SETTLEMENT_STATUS_TEXT[status] || status
  const teamSettlementStatusTag = (
    status: string
  ): 'info' | 'warning' | 'success' | 'danger' => {
    if (status === 'confirmed') return 'warning'
    if (status === 'paid') return 'success'
    if (status === 'no_payment') return 'success'
    return 'info'
  }

  /** 只读体检结果索引：用于在快照列表中定位具体单 */
  const carryoverAnomalyMap = computed(() => {
    const map = new Map<string, TeamTailCarryoverHealthAnomaly>()
    for (const item of carryoverHealth.value?.anomalies || []) {
      map.set(item.settlementId, item)
    }
    return map
  })
  const carryoverAnomalyOf = (id: string): TeamTailCarryoverHealthAnomaly | undefined =>
    carryoverAnomalyMap.value.get(id)
  const carryoverAnomalySourcesText = (item: TeamTailCarryoverHealthAnomaly): string =>
    item.sources
      .map((source) => `${source.settlementNo} ${formatCents(source.amountCents)}`)
      .join('、')
  const carryoverAnomalyTooltip = (id: string): string => {
    const item = carryoverAnomalyMap.value.get(id)
    return item ? `更早挂账未抵扣：${carryoverAnomalySourcesText(item)}` : ''
  }
  /** 文案区分草稿与已确认/已打款，强调只提示不自动回填 */
  const carryoverHealthActionText = (status: string): string =>
    status === 'draft'
      ? '草稿可重算自动抵扣'
      : '已确认/已打款不会自动修改，请人工判断是否用调整单处理'

  const parseExceptionLabels = (value: string): string => {
    if (!value) return '—'
    try {
      const parsed = JSON.parse(value) as unknown
      return Array.isArray(parsed) && parsed.length > 0 ? parsed.join('、') : '—'
    } catch {
      return value
    }
  }

  /** 本快照是否含复合码订单：仅此时展示「券商备注」列，非复合码团队不出现空列 */
  const hasCompoundItems = computed(
    () => settlementDetail.value?.items.some((item) => item.isCompoundCode) ?? false
  )

  /** 券商备注：仅复合码订单展示（后端按 orderId 回查 orders.remark），非复合码订单不占位 */
  const compoundOrderRemark = (item: TeamTailSettlementItemRecord): string =>
    item.isCompoundCode ? String(item.orderRemark || '').trim() || '—' : ''

  const handleExportTeamPreview = async () => {
    if (exportingTeamPreview.value) return
    exportingTeamPreview.value = true
    try {
      const blob = await exportTeamTailPreviewCsv(batchId)
      saveBlob(blob, `${batch.value.batchNo || '结算批次'}_团队尾款预览.csv`)
    } catch (error) {
      showSettlementError(error, '导出团队尾款预览失败')
    } finally {
      exportingTeamPreview.value = false
    }
  }

  /** 只读体检：刷新历史漏抵扣告警（失败不打断主流程） */
  const loadCarryoverHealth = async () => {
    if (!canPreviewTeamTail.value || carryoverHealthLoading.value) return
    carryoverHealthLoading.value = true
    try {
      carryoverHealth.value = await fetchTeamTailCarryoverHealth(batchId)
    } catch {
      carryoverHealth.value = null
    } finally {
      carryoverHealthLoading.value = false
    }
  }

  /** 已生成的 draft 快照列表 */
  const loadTeamTailSettlements = async () => {
    if (teamSettlementsLoading.value) return
    teamSettlementsLoading.value = true
    try {
      teamSettlements.value = await fetchTeamTailSettlements(batchId)
      void loadCarryoverHealth()
    } catch (error) {
      teamSettlements.value = []
      showSettlementError(error, '获取团队尾款快照失败')
    } finally {
      teamSettlementsLoading.value = false
    }
  }

  /** 把当前预览固化为 draft 快照；重复生成只返回已有快照 */
  const handleGenerateSettlements = async () => {
    if (generatingSettlements.value) return
    try {
      await ElMessageBox.confirm(
        '将按当前预览结果生成 draft 快照。生成后订单/退款/冲正变化不会自动重算，需在快照上手动重算并留痕。是否继续？',
        '生成团队尾款快照',
        { type: 'warning', confirmButtonText: '生成快照', cancelButtonText: '取消' }
      )
      generatingSettlements.value = true
      const result = await generateTeamTailSettlements(batchId)
      ElMessage.success(
        `生成完成：新建 ${result.createdCount} 张，已存在 ${result.existingCount} 张`
      )
      await loadTeamTailSettlements()
    } catch (error) {
      if (error !== 'cancel' && error !== 'close') {
        showSettlementError(error, '生成团队尾款快照失败')
      }
    } finally {
      generatingSettlements.value = false
    }
  }

  /** 历史批次补生成：先 dry-run 预览，确认后再生成；已存在团队跳过 */
  const openBackfillPreview = async () => {
    if (!canPreviewTeamTail.value || backfillLoading.value) return
    backfillVisible.value = true
    backfillLoading.value = true
    try {
      backfillPreview.value = await fetchTeamTailBackfillPreview(batchId)
    } catch (error) {
      backfillPreview.value = null
      showSettlementError(error, '获取补生成预览失败')
    } finally {
      backfillLoading.value = false
    }
  }

  const handleBackfillGenerate = async () => {
    if (backfillGenerating.value || !backfillPreview.value) return
    backfillGenerating.value = true
    try {
      const result = await generateTeamTailSettlements(batchId)
      ElMessage.success(
        `补生成完成：新建 ${result.createdCount} 张，跳过已存在 ${result.existingCount} 张`
      )
      backfillVisible.value = false
      await Promise.all([loadTeamTailSettlements(), loadTeamPreview()])
    } catch (error) {
      showSettlementError(error, '补生成团队尾款快照失败')
    } finally {
      backfillGenerating.value = false
    }
  }

  /** 预览行挂账来源文案：单号（金额） */
  const carryInSourceText = (row: TeamTailPreviewResult['teams'][number]) =>
    row.carryInSources?.length
      ? row.carryInSources
          .map((source) => `${source.settlementNo}（${formatCents(source.amountCents)}）`)
          .join('；')
      : '无'

  /** 重算 draft 快照，必须填写原因并写重算日志 */
  const handleRecalculateSettlement = async (row: TeamTailSettlementRecord) => {
    if (recalculatingId.value) return
    try {
      const { value } = await ElMessageBox.prompt(
        '重算会覆盖该 draft 快照的金额与明细，并记录重算人与原因。请填写重算原因：',
        '重算团队尾款快照',
        {
          confirmButtonText: '确认重算',
          cancelButtonText: '取消',
          inputPlaceholder: '例如：订单完成/退款登记后需要同步',
          inputValidator: (input: string) =>
            Boolean(input && input.trim()) || '请填写重算原因',
        }
      )
      recalculatingId.value = row.id
      await recalculateTeamTailSettlement(row.id, String(value || '').trim())
      ElMessage.success('重算完成')
      await loadTeamTailSettlements()
    } catch (error) {
      if (error !== 'cancel' && error !== 'close') {
        showSettlementError(error, '重算团队尾款快照失败', 'recompute')
      }
    } finally {
      recalculatingId.value = ''
    }
  }

  /** 确认快照：普通单冻结金额；净额 0 直接结案；负净额单填写挂账结转方式 */
  const handleConfirmSettlement = async (row: TeamTailSettlementRecord) => {
    if (confirmingId.value) return
    const carryover = row.settlementDirection === 'carryover' || row.netAmountCents < 0
    const noPayment = !carryover && row.netAmountCents === 0
    try {
      let carryoverMemo = ''
      if (carryover) {
        const { value } = await ElMessageBox.prompt(
          `净额为 ${formatCentsWithSymbol(row.netAmountCents)}，确认后走挂账、不产生打款。请填写结转方式：`,
          '确认挂账',
          {
            type: 'warning',
            confirmButtonText: '确认挂账',
            cancelButtonText: '取消',
            inputValue: '结转至下一期团队尾款结算抵扣',
            inputValidator: (input: string) =>
              Boolean(input && input.trim()) || '请填写结转方式',
          }
        )
        carryoverMemo = String(value || '').trim()
      } else if (noPayment) {
        await ElMessageBox.confirm(
          '该结算单净额为 0，确认后直接结案、无需打款、无需凭证。是否确认？',
          '确认结案',
          { type: 'warning', confirmButtonText: '确认结案', cancelButtonText: '取消' }
        )
      } else {
        await ElMessageBox.confirm(
          `确认后快照冻结、禁止重算；驳回扣减将统一在确认时结案。应打款净额 ${formatCentsWithSymbol(row.netAmountCents)}，是否确认？`,
          '确认团队尾款快照',
          { type: 'warning', confirmButtonText: '确认', cancelButtonText: '取消' }
        )
      }

      confirmingId.value = row.id
      const result = await confirmTeamTailSettlement(row.id, { carryoverMemo })
      ElMessage.success(
        result.idempotent
          ? '结算单已确认'
          : result.closedAsNoPayment
            ? '净额为 0，已直接结案，无需打款'
            : `确认完成${result.closedDeductionCount ? `，结案 ${result.closedDeductionCount} 个退款任务` : ''}`
      )
      await loadTeamTailSettlements()
      if (settlementDetailVisible.value && settlementDetail.value?.settlement.id === row.id) {
        settlementDetail.value = await fetchTeamTailSettlementDetail(row.id)
      }
    } catch (error) {
      if (error !== 'cancel' && error !== 'close') {
        showSettlementError(error, '确认团队尾款结算单失败', 'confirm')
      }
    } finally {
      confirmingId.value = ''
    }
  }

  /** 已确认/无需打款的结算单可退回 draft，重新生成或重算 */
  const canReopenSettlement = (row: TeamTailSettlementRecord): boolean =>
    row.status === 'confirmed' || row.status === 'no_payment'

  const handleReopenSettlement = async (row: TeamTailSettlementRecord) => {
    if (reopeningId.value) return
    try {
      const { value } = await ElMessageBox.prompt(
        '退回 draft 会解除快照冻结，可重新生成或重算，并记录操作人与原因。请填写退回原因：',
        '退回 draft',
        {
          type: 'warning',
          confirmButtonText: '确认退回',
          cancelButtonText: '取消',
          inputPlaceholder: '例如：发现订单完成/退款事实变化，需要重算',
          inputValidator: (input: string) =>
            Boolean(input && input.trim()) || '请填写退回原因',
        }
      )
      reopeningId.value = row.id
      await reopenTeamTailSettlement(row.id, String(value || '').trim())
      ElMessage.success('已退回 draft，可重新生成或重算')
      await loadTeamTailSettlements()
      if (settlementDetailVisible.value && settlementDetail.value?.settlement.id === row.id) {
        settlementDetail.value = await fetchTeamTailSettlementDetail(row.id)
      }
    } catch (error) {
      if (error !== 'cancel' && error !== 'close') {
        showSettlementError(error, '退回团队尾款结算单失败')
      }
    } finally {
      reopeningId.value = ''
    }
  }

  /** 仅已确认且有正净额的结算单可打款 */
  const canPayTeamSettlement = (row: TeamTailSettlementRecord): boolean =>
    row.status === 'confirmed' &&
    row.settlementDirection !== 'carryover' &&
    row.netAmountCents > 0

  const openTeamTailPay = (row: TeamTailSettlementRecord) => {
    teamTailPayTarget.value = row
    teamTailPayVisible.value = true
  }

  const handleTeamTailPaySuccess = async () => {
    await loadTeamTailSettlements()
    if (settlementDetailVisible.value && teamTailPayTarget.value) {
      settlementDetail.value = await fetchTeamTailSettlementDetail(teamTailPayTarget.value.id)
    }
  }

  /** 选中项中可打款的部分（已确认、正净额、非挂账） */
  const payableSelectedSettlements = computed<TeamTailSettlementRecord[]>(() =>
    selectedSettlements.value.filter((row) => canPayTeamSettlement(row))
  )

  const handleSettlementSelectionChange = (rows: TeamTailSettlementRecord[]) => {
    selectedSettlements.value = rows
  }

  /** 批量确认：已确认/已结案/已打款由后端跳过并回报原因；逐单失败不影响其他单 */
  const handleBatchConfirm = async () => {
    if (batchConfirming.value) return
    const targets = selectedSettlements.value
    if (targets.length === 0) {
      ElMessage.warning('请先选择需要确认的结算单')
      return
    }
    try {
      await ElMessageBox.confirm(
        `将批量确认 ${targets.length} 张结算单：普通单冻结快照，净额 0 直接结案，净额负走挂账。已确认/已结案/已打款的会自动跳过。是否继续？`,
        '批量确认',
        { type: 'warning', confirmButtonText: '批量确认', cancelButtonText: '取消' }
      )
      batchConfirming.value = true
      const result = await batchConfirmTeamTailSettlements(batchId, {
        ids: targets.map((row) => row.id),
      })
      const { summary, results } = result
      const failedItems = results.filter((row) => row.outcome === 'failed')
      if (failedItems.length > 0) {
        ElMessage.warning(
          `批量确认完成：成功 ${summary.confirmed + summary.closed}，跳过 ${summary.skipped}，失败 ${summary.failed}（${failedItems
            .map((item) => `${item.settlementNo || item.id}：${item.message || item.reason || '未知原因'}`)
            .join('；')}）`
        )
      } else {
        ElMessage.success(
          `批量确认完成：成功 ${summary.confirmed + summary.closed}，跳过 ${summary.skipped}`
        )
      }
      await loadTeamTailSettlements()
      if (settlementDetailVisible.value && settlementDetail.value) {
        settlementDetail.value = await fetchTeamTailSettlementDetail(
          settlementDetail.value.settlement.id
        )
      }
    } catch (error) {
      if (error !== 'cancel' && error !== 'close') {
        showSettlementError(error, '批量确认团队尾款结算单失败', 'confirm')
      }
    } finally {
      batchConfirming.value = false
    }
  }

  const openBatchPay = () => {
    const targets = payableSelectedSettlements.value
    if (targets.length === 0) {
      ElMessage.warning('请选择已确认且净额为正的结算单')
      return
    }
    batchPayTargets.value = targets
    batchPayVisible.value = true
  }

  const handleBatchPaySuccess = async () => {
    await loadTeamTailSettlements()
    if (settlementDetailVisible.value && settlementDetail.value) {
      settlementDetail.value = await fetchTeamTailSettlementDetail(
        settlementDetail.value.settlement.id
      )
    }
  }

  /** 导出订单明细：整批逐单 + 团队小计 + 全批合计 */
  const handleExportTeamSettlements = async () => {
    if (exportingTeamSettlements.value) return
    exportingTeamSettlements.value = true
    try {
      const blob = await exportTeamTailSettlementsCsv(batchId)
      saveBlob(blob, `${batch.value.batchNo || '结算批次'}_团队尾款结算明细.csv`)
    } catch (error) {
      showSettlementError(error, '导出团队尾款结算明细失败')
    } finally {
      exportingTeamSettlements.value = false
    }
  }

  /** 仅 draft/confirmed 可调整金额；已打款/已结案禁止 */
  const canAdjustSettlement = (row: TeamTailSettlementRecord): boolean =>
    row.status === 'draft' || row.status === 'confirmed'

  const openAdjustSettlement = (row: TeamTailSettlementRecord) => {
    adjustTarget.value = row
    adjustVisible.value = true
  }

  const handleAdjustSuccess = async () => {
    await loadTeamTailSettlements()
    if (settlementDetailVisible.value && settlementDetail.value) {
      settlementDetail.value = await fetchTeamTailSettlementDetail(
        settlementDetail.value.settlement.id
      )
    }
  }

  /** 当前生效凭证；兼容历史数据：voucherId 为空时退回最后一张 */
  const currentTeamVoucher = (
    row: TeamTailSettlementRecord
  ): TeamTailSettlementVoucherRecord | undefined =>
    row.vouchers?.find((voucher) => voucher.id === row.voucherId) ||
    row.vouchers?.[row.vouchers.length - 1]

  const currentTeamVoucherId = (row: TeamTailSettlementRecord): string =>
    currentTeamVoucher(row)?.id || ''

  /** 已打款/无需打款后不允许再上传；其余状态可上传或替换 */
  const canUploadTeamVoucher = (row: TeamTailSettlementRecord): boolean =>
    row.status !== 'paid' && row.status !== 'no_payment'

  const handleTeamVoucherUpload = async (row: TeamTailSettlementRecord, event: Event) => {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file || teamVoucherUploadingId.value) return
    if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.type)) {
      ElMessage.warning('仅支持 JPG / PNG / WEBP / PDF 格式')
      return
    }
    if (file.size > 10 * 1024 * 1024) {
      ElMessage.warning('凭证文件不能超过 10MB')
      return
    }
    teamVoucherUploadingId.value = row.id
    try {
      await uploadTeamTailVoucher(row.id, file)
      ElMessage.success(`${row.settlementNo} 凭证已${currentTeamVoucher(row) ? '替换' : '上传'}`)
      await loadTeamTailSettlements()
      if (settlementDetailVisible.value && settlementDetail.value?.settlement.id === row.id) {
        settlementDetail.value = await fetchTeamTailSettlementDetail(row.id)
      }
    } catch (error) {
      showSettlementError(error, '凭证上传失败', 'voucher')
    } finally {
      teamVoucherUploadingId.value = ''
    }
  }

  const handleTeamVoucherDownload = async (voucher: TeamTailSettlementVoucherRecord) => {
    if (teamVoucherDownloadingId.value) return
    teamVoucherDownloadingId.value = voucher.id
    try {
      const blob = await downloadVoucher(voucher.id)
      saveBlob(blob, voucher.fileName || '凭证')
    } catch (error) {
      showSettlementError(error, '凭证下载失败')
    } finally {
      teamVoucherDownloadingId.value = ''
    }
  }

  const handleViewSettlementDetail = async (row: TeamTailSettlementRecord) => {
    settlementDetailVisible.value = true
    settlementDetailLoading.value = true
    settlementDetail.value = null
    try {
      settlementDetail.value = await fetchTeamTailSettlementDetail(row.id)
    } catch (error) {
      showSettlementError(error, '获取快照明细失败')
    } finally {
      settlementDetailLoading.value = false
    }
  }

  /** 详情弹窗导出：复用批次订单级明细接口，按当前团队过滤（含团队小计、不含全批合计） */
  const handleExportSettlementDetail = async () => {
    if (exportingSettlementDetail.value || !settlementDetail.value) return
    exportingSettlementDetail.value = true
    try {
      const { id, settlementNo, teamNameSnapshot } = settlementDetail.value.settlement
      const blob = await exportTeamTailSettlementsCsv(batchId, id)
      const safeTeam = (teamNameSnapshot || '团队').replace(/[\\/:*?"<>|]/g, '_')
      saveBlob(blob, `${settlementNo || '团队尾款'}_${safeTeam}_明细.csv`)
    } catch (error) {
      showSettlementError(error, '导出团队尾款明细失败')
    } finally {
      exportingSettlementDetail.value = false
    }
  }

  const goBack = () => {
    router.push('/settlements')
  }

  const canPay = (item: SettlementItem): boolean =>
    !isManagerOnly.value &&
    ['pending', 'failed'].includes(item.status) &&
    canRegisterPayout(batch.value?.status || '') &&
    remainingCents(item) > 0

  const openPayDialog = (item: SettlementItem) => {
    payingItem.value = item
    payVisible.value = true
  }

  const handleVoucherUploaded = (voucherId: string) => {
    if (!voucherId) return
    fetchDetail()
  }

  const handleExport = async () => {
    if (exporting.value) return
    exporting.value = true
    try {
      const blob = await exportBatchCsv(batchId)
      saveBlob(blob, `${batch.value.batchNo || '结算批次'}_对账单.csv`)
    } catch (error) {
      showSettlementError(error, '导出对账单失败')
    } finally {
      exporting.value = false
    }
  }

  /** 复核收款：二次确认；驳回需填写原因 */
  const handleReview = async (action: 'approve' | 'reject') => {
    try {
      if (action === 'approve') {
        await ElMessageBox.confirm(
          isManagerOnly.value
            ? `确认已收到 ${batch.value.managerNameSnapshot || '该经理'} 的款项 ${formatCentsWithSymbol(batch.value.totalPayableCents)}？确认后批次完成。`
            : `确认已收到 ${batch.value.managerNameSnapshot || '该经理'} 的款项 ${formatCentsWithSymbol(batch.value.totalPayableCents)}？确认后批次进入「已收款」，可登记打款。`,
          '复核通过',
          { type: 'warning', confirmButtonText: '确认收款', cancelButtonText: '取消' }
        )
        await reviewFunding(batchId, 'approve', '')
        ElMessage.success('已确认收款')
      } else {
        const { value } = await ElMessageBox.prompt('请填写驳回原因（经理可在批次详情看到）', '驳回付款', {
          type: 'warning',
          confirmButtonText: '确认驳回',
          cancelButtonText: '取消',
          inputValidator: (input: string) => (input && input.trim().length >= 2 ? true : '请填写至少 2 个字的驳回原因'),
        })
        await reviewFunding(batchId, 'reject', String(value || '').trim())
        ElMessage.success('已驳回，批次退回待付款')
      }
      fetchDetail()
    } catch (error) {
      if (error === 'cancel' || error === 'close') return
      showSettlementError(error, '复核操作失败')
    }
  }

  /** 确认到账：二次确认后订单转 settled */
  const handleConfirmItem = async (item: SettlementItem) => {
    try {
      await ElMessageBox.confirm(
        `确认 ${item.payeeNameSnapshot || '该推广者'} 已收到 ${formatCentsWithSymbol(item.paidAmountCents)}？确认后该笔订单转为「已结算」，不可撤销。`,
        '确认到账',
        { type: 'warning', confirmButtonText: '确认到账', cancelButtonText: '取消' }
      )
      await confirmItem(item.id)
      ElMessage.success('到账确认成功')
      fetchDetail()
    } catch (error) {
      if (error === 'cancel' || error === 'close') return
      showSettlementError(error, '确认到账失败', 'confirm')
    }
  }

  onMounted(() => {
    if (!batchId) {
      ElMessage.error('缺少批次 ID')
      router.replace('/settlements')
      return
    }
    fetchDetail()
  })

  return {
    formatLedgerTime,
    batchId,
    detail,
    loading,
    loadError,
    exporting,
    uploadedVoucherId,
    fundingVisible,
    payVisible,
    payingItem,
    teamPreview,
    teamPreviewLoading,
    teamPreviewError,
    exportingTeamPreview,
    teamSettlements,
    teamSettlementsLoading,
    generatingSettlements,
    recalculatingId,
    confirmingId,
    reopeningId,
    teamTailPayVisible,
    teamTailPayTarget,
    teamVoucherDownloadingId,
    teamVoucherUploadingId,
    teamSettlementTableRef,
    selectedSettlements,
    batchConfirming,
    exportingTeamSettlements,
    batchPayVisible,
    batchPayTargets,
    adjustVisible,
    adjustTarget,
    settlementDetailVisible,
    settlementDetailLoading,
    settlementDetail,
    exportingSettlementDetail,
    backfillVisible,
    backfillLoading,
    backfillGenerating,
    backfillPreview,
    carryoverHealth,
    batch,
    items,
    vouchers,
    isManagerOnly,
    canPreviewTeamTail,
    fetchDetail,
    loadTeamPreview,
    ordersByTeam,
    orderKindText,
    orderKindTag,
    teamSettlementStatusText,
    teamSettlementStatusTag,
    carryoverAnomalyOf,
    carryoverAnomalySourcesText,
    carryoverAnomalyTooltip,
    carryoverHealthActionText,
    parseExceptionLabels,
    hasCompoundItems,
    compoundOrderRemark,
    handleExportTeamPreview,
    loadTeamTailSettlements,
    handleGenerateSettlements,
    openBackfillPreview,
    handleBackfillGenerate,
    carryInSourceText,
    handleRecalculateSettlement,
    handleConfirmSettlement,
    canReopenSettlement,
    handleReopenSettlement,
    canPayTeamSettlement,
    openTeamTailPay,
    handleTeamTailPaySuccess,
    payableSelectedSettlements,
    handleSettlementSelectionChange,
    handleBatchConfirm,
    openBatchPay,
    handleBatchPaySuccess,
    handleExportTeamSettlements,
    canAdjustSettlement,
    openAdjustSettlement,
    handleAdjustSuccess,
    currentTeamVoucher,
    currentTeamVoucherId,
    canUploadTeamVoucher,
    handleTeamVoucherUpload,
    handleTeamVoucherDownload,
    handleViewSettlementDetail,
    handleExportSettlementDetail,
    goBack,
    canPay,
    openPayDialog,
    handleVoucherUploaded,
    handleExport,
    handleReview,
    handleConfirmItem,
    ArrowLeft,
    formatCents,
    formatCentsWithSymbol,
    batchStatusTag,
    batchStatusText,
    canRegisterFunding,
    canUploadVoucher,
    itemStatusTag,
    itemStatusText,
    maskPhoneText,
    remainingCents,
  }
}
