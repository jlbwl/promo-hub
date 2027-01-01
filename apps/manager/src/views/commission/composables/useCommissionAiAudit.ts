/**
 * 佣金「AI 一键审单」状态与请求编排
 *
 * 主流程：上传截图 → 服务端识别 + 匹配 → 预览（逐条展示识别明细、匹配到的佣金记录、
 * 命中字段与原因）→ 操作者勾选 → 二次确认 → 批量通过审核。
 *
 * 勾选规则（与服务端结论一致，前端不自行放宽）：
 * - matched            默认勾选
 * - suggested/ambiguous/conflict  默认不勾选，需人工核对后手动勾选（可从候选中指定订单）
 * - not_found/already_reviewed/duplicate  不可勾选
 */
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'

export type AiAuditMatchStatus =
  | 'matched'
  | 'suggested'
  | 'ambiguous'
  | 'conflict'
  | 'not_found'
  | 'already_reviewed'
  | 'duplicate'
  | 'reject'

export interface AiAuditCandidate {
  orderId: string
  productName: string
  optionLabel: string
  userName: string
  fundAccount: string
  amount: number
  status: string
  createdAt: string
}

export interface AiAuditRow {
  rowKey: string
  imageIndex: number
  rowIndex: number
  seqNo: string
  brokerName: string
  brokerKey: string
  branchName: string
  customerName: string
  bankCardNo: string
  marginAccount: string
  openDate: string
  salespersonCode: string
  amount: number | null
  /** 渠道清单字段（截图或导入才会有） */
  phone?: string
  feedback?: string
  projectName?: string
  /** 数据来源：截图识别 / 粘贴 / CSV 导入 */
  source?: 'image' | 'paste' | 'csv'
  /** status='reject' 时的驳回原因（来自截图「数据反馈」，如「无数据」） */
  rejectReason?: string
  lowConfidenceFields: string[]
  /** 由相邻列还原的字段（如客户名称被 OCR 并进营业部名称列），前端标注来源 */
  recoveredFields?: string[]
  /** 续页列结构与表头页不一致时的说明（该页行禁止自动审核） */
  structureIssue?: string
  warnings: string[]
  rawText: string
  status: AiAuditMatchStatus
  orderId: string | null
  matchedFields: string[]
  reason: string
  candidates: AiAuditCandidate[]
  fallback: boolean
}

export interface AiAuditSummary {
  total: number
  matched: number
  suggested: number
  ambiguous: number
  conflict: number
  notFound: number
  alreadyReviewed: number
  duplicate: number
  /** 待驳回（数据反馈=无数据且唯一命中） */
  reject: number
}

export interface AiAuditPoolInfo {
  /** 匹配池上限（最近 N 单） */
  limit: number
  /** 该渠道经理名下参与匹配的订单总数 */
  total: number
  /** 是否有更早的订单未进入匹配池 */
  poolTruncated: boolean
  /** 本次按截图关键字段从池外精确补查补回的订单数 */
  supplemented: number
  /** 池外补查自身是否触顶 */
  supplementTruncated: boolean
}

export interface AiAuditAnalyzeResult {
  batchToken: string
  expiresAt: number
  summary: AiAuditSummary
  rows: AiAuditRow[]
  images: Array<{ fileName: string; width: number; height: number; tableFound: boolean; rowCount: number }>
  /** 实际使用的表头来源（0 起）；无表头为 null */
  headerImageIndex: number | null
  warnings: string[]
  /** 匹配池是否被上限截断：为 true 时预览必须显著提示「匹配范围受限」 */
  poolTruncated: boolean
  pool: AiAuditPoolInfo
}

export interface AiAuditCommitRowResult {
  rowKey: string
  orderId: string
  ok: boolean
  code: string
  message: string
  /** 本行执行的动作：通过 / 驳回 */
  action?: 'approve' | 'reject'
}

export interface AiAuditCommitResult {
  results: AiAuditCommitRowResult[]
  summary: { success: number; failed: number }
}

/** 结果状态中文文案 */
const STATUS_LABELS: Record<AiAuditMatchStatus, string> = {
  matched: '唯一命中',
  suggested: '待确认命中',
  ambiguous: '多条命中',
  conflict: '字段冲突',
  not_found: '未命中',
  already_reviewed: '已审核',
  duplicate: '重复数据',
  reject: '待驳回',
}

/** 结果状态标签类型 */
const STATUS_TYPES: Record<AiAuditMatchStatus, 'success' | 'warning' | 'danger' | 'info'> = {
  matched: 'success',
  suggested: 'warning',
  ambiguous: 'warning',
  conflict: 'danger',
  not_found: 'info',
  already_reviewed: 'info',
  duplicate: 'danger',
  reject: 'warning',
}

export const auditStatusLabel = (status: AiAuditMatchStatus): string => STATUS_LABELS[status] ?? status
export const auditStatusType = (status: AiAuditMatchStatus): 'success' | 'warning' | 'danger' | 'info' =>
  STATUS_TYPES[status] ?? 'info'

/** 允许勾选执行的状态：未命中/已审核/重复数据一律不允许（服务端同样会拒绝） */
const SELECTABLE: AiAuditMatchStatus[] = ['matched', 'suggested', 'ambiguous', 'conflict', 'reject']

/** 默认勾选的状态：唯一命中（通过）与待驳回（数据反馈无数据） */
const DEFAULT_SELECTED: AiAuditMatchStatus[] = ['matched', 'reject']

const MAX_IMAGES = 5

export function useCommissionAiAudit() {
  const files = ref<File[]>([])
  const analyzing = ref(false)
  const committing = ref(false)
  /** 粘贴/导入的文本与文件名（不经过 OCR 的录入通道） */
  const importText = ref('')
  const importFileName = ref('')
  /** 手工指定的表头来源（0 起）；null 表示自动取第一张带表头的图 */
  const headerImageIndex = ref<number | null>(null)
  const preview = ref<AiAuditAnalyzeResult | null>(null)
  const results = ref<AiAuditCommitResult | null>(null)
  /** 逐行勾选状态 */
  const selected = ref<Record<string, boolean>>({})
  /** 逐行人工指定的订单（多条命中/字段冲突时使用） */
  const chosenOrder = ref<Record<string, string>>({})

  /** 某行当前生效的订单：人工指定优先，其次服务端唯一命中 */
  const effectiveOrderId = (row: AiAuditRow): string => chosenOrder.value[row.rowKey] || row.orderId || ''

  const canSelect = (row: AiAuditRow): boolean =>
    SELECTABLE.includes(row.status) && Boolean(effectiveOrderId(row))

  const rows = computed(() => preview.value?.rows ?? [])

  const selectedRows = computed(() => rows.value.filter((row) => selected.value[row.rowKey]))

  const selectedPayload = computed(() =>
    selectedRows.value
      .map((row) => ({ rowKey: row.rowKey, orderId: effectiveOrderId(row) }))
      .filter((item) => item.orderId)
  )

  const selectableCount = computed(() => rows.value.filter((row) => canSelect(row)).length)

  /** 加图：单次最多 5 张，同一次选择里内容重复的交给服务端提示 */
  const addFiles = (incoming: File[]): void => {
    const images = incoming.filter((file) => file.type.startsWith('image/'))
    if (images.length === 0) {
      ElMessage.warning('请选择 JPG / PNG 格式的截图')
      return
    }
    const next = [...files.value]
    for (const file of images) {
      const exists = next.some(
        (item) => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified
      )
      if (!exists) next.push(file)
    }
    if (next.length > MAX_IMAGES) {
      ElMessage.warning(`单次最多上传 ${MAX_IMAGES} 张截图`)
      files.value = next.slice(0, MAX_IMAGES)
      clampHeaderIndex()
      return
    }
    files.value = next
    clampHeaderIndex()
  }

  /** 表头来源图序不能越界（删图后自动回落到「自动」） */
  const clampHeaderIndex = (): void => {
    if (headerImageIndex.value !== null && headerImageIndex.value >= files.value.length) {
      headerImageIndex.value = null
    }
  }

  const removeFile = (index: number): void => {
    files.value = files.value.filter((_, i) => i !== index)
    clampHeaderIndex()
  }

  const clearFiles = (): void => {
    files.value = []
    headerImageIndex.value = null
  }

  const analyze = async (): Promise<void> => {
    if (files.value.length === 0) {
      ElMessage.warning('请先上传佣金明细截图')
      return
    }
    analyzing.value = true
    results.value = null
    try {
      const form = new FormData()
      for (const file of files.value) form.append('images', file)
      // 续页（无表头）默认继承第一张带表头的图；手工指定时把图序带上去
      if (headerImageIndex.value !== null) form.append('headerImageIndex', String(headerImageIndex.value))
      const res = await post<AiAuditAnalyzeResult>('/commission-audit/analyze', form, {
        headers: { 'Content-Type': 'multipart/form-data' },
        // 多图 + 云端 OCR，放宽超时
        timeout: 180_000,
      })
      preview.value = res.data
      selected.value = {}
      chosenOrder.value = {}
      for (const row of res.data.rows) {
        // 只有「唯一命中且无低置信关键字段」的行默认勾选，其余一律人工确认
        selected.value[row.rowKey] = DEFAULT_SELECTED.includes(row.status)
      }
      if (res.data.rows.length === 0) {
        ElMessage.warning('未从截图中解析出明细行，请确认截图清晰且包含表头')
      } else {
        ElMessage.success(`识别完成：共 ${res.data.rows.length} 行，唯一命中 ${res.data.summary.matched} 行`)
      }
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '识别失败，请稍后重试'))
    } finally {
      analyzing.value = false
    }
  }

  /** 粘贴 / CSV 导入：不经过 OCR，服务端按列名或值形状解析后走同一套匹配与预览 */
  const runImport = async (): Promise<void> => {
    const text = importText.value.trim()
    if (!text) {
      ElMessage.warning('请先粘贴表格内容或选择 CSV 文件')
      return
    }
    analyzing.value = true
    results.value = null
    try {
      const res = await post<AiAuditAnalyzeResult>(
        '/commission-audit/import',
        { text, ...(importFileName.value ? { fileName: importFileName.value } : {}) },
        { timeout: 60_000 }
      )
      preview.value = res.data
      selected.value = {}
      chosenOrder.value = {}
      for (const row of res.data.rows) {
        selected.value[row.rowKey] = DEFAULT_SELECTED.includes(row.status)
      }
      if (res.data.rows.length === 0) {
        ElMessage.warning('没有解析出数据行，请确认已包含表头（证券名称/姓名/号码）')
      } else {
        ElMessage.success(`导入完成：共 ${res.data.rows.length} 行，唯一命中 ${res.data.summary.matched} 行`)
      }
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '导入失败，请检查表格格式'))
    } finally {
      analyzing.value = false
    }
  }

  const toggleRow = (row: AiAuditRow, value: boolean): void => {
    if (!canSelect(row)) {
      selected.value[row.rowKey] = false
      if (value) ElMessage.warning('该行未匹配到可审核的佣金记录，请先在佣金列表中人工核对')
      return
    }
    selected.value[row.rowKey] = value
  }

  /** 人工指定订单（多条命中时从候选中挑一条） */
  const pickOrder = (row: AiAuditRow, orderId: string): void => {
    chosenOrder.value = { ...chosenOrder.value, [row.rowKey]: orderId }
    selected.value[row.rowKey] = Boolean(orderId)
  }

  const commit = async (): Promise<AiAuditCommitResult | null> => {
    if (!preview.value) return null
    if (selectedPayload.value.length === 0) {
      ElMessage.warning('请先勾选要审核的记录')
      return null
    }
    committing.value = true
    try {
      const res = await post<AiAuditCommitResult>(
        '/commission-audit/commit',
        { batchToken: preview.value.batchToken, rows: selectedPayload.value },
        { timeout: 120_000 }
      )
      results.value = res.data
      const { success, failed } = res.data.summary
      // 提交后批次已被认领：清空勾选与预览，迫使重新识别后再操作
      preview.value = null
      selected.value = {}
      chosenOrder.value = {}
      if (failed > 0) ElMessage.warning(`已审核 ${success} 条，${failed} 条未通过，请查看原因`)
      else ElMessage.success(`已审核 ${success} 条`)
      return res.data
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '审核失败，请重试'))
      return null
    } finally {
      committing.value = false
    }
  }

  const reset = (): void => {
    files.value = []
    headerImageIndex.value = null
    preview.value = null
    results.value = null
    selected.value = {}
    chosenOrder.value = {}
    importText.value = ''
    importFileName.value = ''
  }

  return {
    files,
    analyzing,
    committing,
    importText,
    importFileName,
    headerImageIndex,
    preview,
    results,
    selected,
    chosenOrder,
    rows,
    selectedRows,
    selectedPayload,
    selectableCount,
    effectiveOrderId,
    canSelect,
    addFiles,
    removeFile,
    clearFiles,
    analyze,
    runImport,
    toggleRow,
    pickOrder,
    commit,
    reset,
  }
}
