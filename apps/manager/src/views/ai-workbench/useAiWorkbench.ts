/**
 * AI 工作台状态与请求编排
 *
 * 分析链路：价格表截图 + 多个 .docx → 后端预览（逐行建议动作）。
 * 云端 OCR 不可用（未配置/无表格结构/解析不出行）时自动回退浏览器本地 tesseract 识别，
 * 把「词 + 包围盒」交给同一个解析接口，保证两条链路的行为一致。
 */
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { get, post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { logger } from '@promo/shared/utils/logger'
import type { ProductCategory, ProductOption } from '@promo/shared/types'
import { recognizeSheetLocally } from './sheetOcr'

export type AiAction = 'create' | 'update_price' | 'update_file' | 'update_price_file' | 'republish' | 'offline' | 'skip' | 'manual'

export interface AiPreviewItem {
  itemKey: string
  orderNo: string
  /** 无编号渠道的业务键「券商|户类型|卡种」；编号渠道为空 */
  businessKey?: string
  /** 该行关联的资料份数 */
  docCount?: number
  /** 自动匹配到的分类（空串表示本次不写入） */
  categoryId: string
  categoryName: string
  categoryReason: string
  productName: string
  docxFileName: string
  optionLabel: string
  title: string
  titleSource: 'library' | 'parsed'
  action: AiAction
  code: string | null
  reasons: string[]
  warnings: string[]
  price: number | null
  libraryPrice: number | null
  sheetPrice: number | null
  priceChangePercent: number | null
  priceChangeLevel: 'none' | 'warn' | 'danger'
  status: string
  productId: string | null
  link: string
  linkDecoded: boolean
  /** 资料里的多个码（按文档顺序）；单码资料不返回，行为与旧版一致 */
  linkItems?: AiLinkItem[]
  /** 做单提交后展示的小程序码图片（无则空） */
  scanImageUrl?: string
  description: string
  options: ProductOption[]
  /** 下架产品本次更新后重新上架 */
  republish: boolean
  requiresPublishedConfirm: boolean
  noteTypes: string[]
  /** 无编号渠道未匹配时最接近的 1-3 个价格单行，供「指定为…」 */
  nearMisses?: Array<{ rowIndex: number; label: string; score: number }>
  /** 该预览行对应的资料文件名（人工指定时回传） */
  docFileNames?: string[]
}

/** 多码资料里单个码的展示项（服务端按文档顺序返回） */
export interface AiLinkItem {
  order: number
  /** 用途标签：下载幻影分身 / 去开户 / 链接1 */
  label: string
  /** 解出的网址；小程序码为空串 */
  url: string
  /** qr=标准二维码，miniprogram=微信小程序码 */
  kind: 'qr' | 'miniprogram' | 'unknown'
  /** task=主做单入口，aux=辅助前置步骤，unknown=判断不出 */
  role: 'task' | 'aux' | 'unknown'
  /** 来源展示文案：二维码 / 微信小程序码 / 未识别 */
  source: string
}

export interface AiSheetSummary {
  /** 价格表来源：client=本地 tesseract，aliyun=云端 OCR，text=文本直入（未经过 OCR） */
  source: 'client' | 'aliyun' | 'text' | 'none'
  headerFound: boolean
  rowCount: number
  noteCount: number
  dateHint: string
  /** 版式：standard=带表头编号格式，positional=无表头无编号格式，tagged=项目名称/交单格式/备注版式 */
  format: 'standard' | 'positional' | 'tagged'
  warnings: string[]
}

export interface AiAnalyzeResult {
  batchToken: string
  expiresAt: number
  sheet: AiSheetSummary
  items: AiPreviewItem[]
  unmatchedSheetRows: Array<{
    orderNo: string
    productName: string
    price: number | null
    requirement: string
    businessKey?: string
  }>
  summary: { total: number; create: number; update: number; offline: number; skip: number; manual: number }
  /** 本批统一扣减的单价金额（元/单） */
  priceDeduction: number
  warnings: string[]
}

export interface AiCommitRowResult {
  itemKey: string
  orderNo: string
  action: AiAction
  code: string
  message: string
  productId: string | null
}

export interface AiCommitResult {
  results: AiCommitRowResult[]
  summary: { success: number; skipped: number; failed: number; manual: number }
  /** 本次实际写库并应用了单价扣减的产品数与扣减金额（元） */
  deduction: { count: number; amount: number }
}

const ACTION_LABELS: Record<AiAction, string> = {
  create: '新建草稿',
  update_price: '改价',
  update_file: '换资料',
  update_price_file: '改价+换资料',
  republish: '重新上架',
  offline: '停单下架',
  skip: '跳过',
  manual: '需人工'
}

const CODE_LABELS: Record<string, string> = {
  OK_REPUBLISHED: '已重新上架',
  SKIP_USER: '已取消',
  SKIP_NOCHANGE: '无变化',
  SKIP_ALREADY_OFFLINE: '非上架状态',
  SKIP_NO_PRODUCT: '库内无此产品',
  MANUAL_NO_SHEET_ROW: '价格表无此编号',
  MANUAL_PRICE_INVALID: '单价无法识别',
  MANUAL_PRICE_DEDUCTION_INVALID: '扣减后单价异常',
  MANUAL_ADMIN_OFFLINE: '管理员下架，需管理员处理',
  MANUAL_TITLE_CONFLICT: '标题冲突',
  MANUAL_DOCX_INVALID: '资料文件无法解析',
  MANUAL_AMBIGUOUS_ROW: '匹配到多行，需人工确认',
  MANUAL_NO_MATCHED_ROW: '价格表无对应产品',
  MANUAL_OCR_ROW_UNRELIABLE: '价格表该行识别不可靠',
  MANUAL_OCR_LOW_QUALITY: '价格表截图识别质量过低',
  MANUAL_CATEGORY_AMBIGUOUS: '分类关键词冲突，请人工确认',
  MANUAL_DOC_CONVERT_UNAVAILABLE: '服务器缺少 .doc 转换组件，请转存 .docx',
  MANUAL_DOC_CONVERT_FAILED: '.doc 已损坏或格式不标准，请转存 .docx',
  FAIL_CONFIRM_REQUIRED: '未确认上架变更',
  FAIL_TITLE_EXISTS: '标题已存在',
  FAIL_TITLE_INVALID: '标题为空',
  FAIL_PRICE_INVALID: '价格不合法',
  FAIL_NOT_FOUND: '产品不存在',
  FAIL_FORBIDDEN: '无权操作',
  FAIL_ITEM_NOT_FOUND: '预览已失效',
  FAIL_QUOTA_EXCEEDED: '放单名额已用完',
  FAIL_WRITE: '写入失败'
}

export function actionLabel(action: AiAction): string {
  return ACTION_LABELS[action] ?? action
}

export function codeLabel(code: string | null): string {
  if (!code) return ''
  return CODE_LABELS[code] ?? code
}

export function useAiWorkbench() {
  const priceSheetFile = ref<File | null>(null)
  /** 价格表模式：image=截图识别（本地 tesseract），text=粘贴/上传文本（不走 OCR） */
  const sheetMode = ref<'image' | 'text'>('image')
  /** 价格表文本（markdown / TSV / CSV） */
  const sheetText = ref('')
  /** 预览里「指定为…」的人工归属：资料文件名 → 价格单行下标（仅本批次有效） */
  const sheetRowOverrides = ref<Record<string, number>>({})
  const docFiles = ref<File[]>([])
  const categoryId = ref('')
  const categories = ref<ProductCategory[]>([])
  const categoriesLoading = ref(false)

  const analyzing = ref(false)
  const progress = ref(0)
  const progressText = ref('')
  const committing = ref(false)

  const preview = ref<AiAnalyzeResult | null>(null)
  const results = ref<AiCommitResult | null>(null)
  /** 逐行「是否执行」勾选，key = itemKey */
  const selected = ref<Record<string, boolean>>({})

  const items = computed(() => preview.value?.items ?? [])
  const selectedItems = computed(() => items.value.filter((item) => selected.value[item.itemKey]))

  /** 选中行里是否有已上架产品（提交需二次确认） */
  const needsPublishedConfirm = computed(() => selectedItems.value.some((item) => item.requiresPublishedConfirm))
  /** 选中行里是否有价格变动超过 50%（红色高亮 + 二次确认） */
  const hasDangerPrice = computed(() => selectedItems.value.some((item) => item.priceChangeLevel === 'danger'))
  const executableCount = computed(
    () => selectedItems.value.filter((item) => item.action !== 'skip' && item.action !== 'manual').length
  )

  const fetchCategories = async (): Promise<void> => {
    categoriesLoading.value = true
    try {
      const res = await get<{ list: ProductCategory[] }>('/categories')
      categories.value = res.data?.list ?? []
    } catch (error) {
      logger.warn('[AI 工作台] 分类加载失败', error)
      categories.value = []
    } finally {
      categoriesLoading.value = false
    }
  }

  const applyPreview = (data: AiAnalyzeResult): void => {
    preview.value = data
    results.value = null
    const next: Record<string, boolean> = {}
    for (const item of data.items) {
      // 默认勾选可自动执行的行；跳过与需人工的行默认不勾选
      next[item.itemKey] = item.action !== 'skip' && item.action !== 'manual'
    }
    selected.value = next
  }

  const buildFormData = (sheetOcrJson?: string): FormData => {
    const form = new FormData()
    if (sheetMode.value === 'text') {
      if (sheetText.value.trim()) form.append('priceSheetText', sheetText.value)
    } else if (priceSheetFile.value) {
      form.append('priceSheet', priceSheetFile.value)
    }
    if (sheetOcrJson) form.append('priceSheetOcr', sheetOcrJson)
    for (const file of docFiles.value) form.append('docs', file)
    if (categoryId.value) form.append('defaultCategoryId', categoryId.value)
    // 预览里「指定为…」的人工归属，只在本次批次内有效
    if (Object.keys(sheetRowOverrides.value).length > 0) {
      form.append('sheetRowOverrides', JSON.stringify(sheetRowOverrides.value))
    }
    return form
  }

  const requestAnalyze = async (sheetOcrJson?: string): Promise<AiAnalyzeResult> => {
    const res = await post<AiAnalyzeResult>('/ai-workbench/analyze', buildFormData(sheetOcrJson), {
      headers: { 'Content-Type': 'multipart/form-data' },
      // 大文件 + 云端 OCR，放宽超时
      timeout: 180_000
    })
    return res.data
  }

  /** 云端 OCR 不可用/解析不出数据行时，用浏览器本地 OCR 重试一次 */
  const analyzeWithLocalOcr = async (): Promise<AiAnalyzeResult | null> => {
    if (!priceSheetFile.value) return null
    progress.value = 0
    progressText.value = '本地识别价格表'
    const payload = await recognizeSheetLocally(priceSheetFile.value, (percent, status) => {
      progress.value = percent
      progressText.value = status
    })
    return requestAnalyze(JSON.stringify(payload))
  }

  const analyze = async (options: { keepOverrides?: boolean } = {}): Promise<void> => {
    if (sheetMode.value === 'text') {
      if (!sheetText.value.trim()) {
        ElMessage.warning('请先粘贴价格表文本')
        return
      }
    } else if (!priceSheetFile.value) {
      ElMessage.warning('请先上传价格表截图')
      return
    }
    if (docFiles.value.length === 0) {
      ElMessage.warning('请上传至少一个资料文件（.docx）')
      return
    }
    // 换了价格表/资料后，上一批次的人工指定必须失效，避免串到新表上
    if (!options.keepOverrides) sheetRowOverrides.value = {}
    analyzing.value = true
    results.value = null
    progress.value = 0
    progressText.value = sheetMode.value === 'text' ? '解析价格表文本' : '上传并识别'
    try {
      let data: AiAnalyzeResult
      try {
        data = await requestAnalyze()
      } catch (error) {
        const code = (error as { code?: number }).code
        if (sheetMode.value === 'image' && (code === 503 || code === 502)) {
          const retried = await analyzeWithLocalOcr()
          if (!retried) throw error
          data = retried
        } else {
          throw error
        }
      }

      // 云端识别成功但没解析出数据行：同样用本地识别兜底（文本通道不兜底，文本本身已是最准的来源）
      if (sheetMode.value === 'image' && data.sheet.rowCount === 0 && priceSheetFile.value) {
        try {
          const retried = await analyzeWithLocalOcr()
          if (retried) data = retried
        } catch (error) {
          logger.warn('[AI 工作台] 本地 OCR 兜底失败', error)
        }
      }

      applyPreview(data)
      if (data.items.length === 0) {
        // 归因：价格表一行都没解析出来时，先说是价格表的问题，别让经理去改资料文件名
        if (data.sheet.rowCount === 0) {
          ElMessage.warning(
            sheetMode.value === 'text'
              ? '价格表文本未解析出数据行（需包含「项目名称」「单价」表头），请检查粘贴内容'
              : '价格表识别失败：请上传原始表格截图，或改用文本粘贴'
          )
        } else {
          ElMessage.warning('未匹配到可处理的产品，请检查文件命名与价格表')
        }
      } else {
        ElMessage.success(`识别完成：共 ${data.summary.total} 行`)
      }
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '识别失败，请重试'))
    } finally {
      analyzing.value = false
      progressText.value = ''
    }
  }

  /** 预览里「指定为…」：记下人工归属并重跑本批次，让该资料挂到指定价格单行 */
  const assignRow = async (fileName: string, rowIndex: number): Promise<void> => {
    if (!fileName) return
    sheetRowOverrides.value = { ...sheetRowOverrides.value, [fileName]: rowIndex }
    await analyze({ keepOverrides: true })
  }

  const toggleAll = (value: boolean): void => {
    const next: Record<string, boolean> = {}
    for (const item of items.value) {
      next[item.itemKey] = value && item.action !== 'skip' && item.action !== 'manual'
    }
    selected.value = next
  }

  const commit = async (confirmPublishedChanges: boolean): Promise<void> => {
    if (!preview.value) return
    if (selectedItems.value.length === 0) {
      ElMessage.warning('请至少勾选一行')
      return
    }
    committing.value = true
    try {
      const res = await post<AiCommitResult>(
        '/ai-workbench/commit',
        {
          batchToken: preview.value.batchToken,
          confirmPublishedChanges,
          defaultCategoryId: categoryId.value,
          items: selectedItems.value.map((item) => ({
            itemKey: item.itemKey,
            execute: true,
            title: item.title,
            price: item.price
          }))
        },
        { timeout: 120_000 }
      )
      results.value = res.data
      preview.value = null
      selected.value = {}
      const summary = res.data.summary
      const deduction = res.data.deduction
      const deductionText =
        deduction && deduction.count > 0
          ? `，已对 ${deduction.count} 个产品统一扣减 ${deduction.amount} 元`
          : ''
      if (summary.failed > 0) {
        ElMessage.warning(`提交完成：成功 ${summary.success} 行，失败 ${summary.failed} 行${deductionText}`)
      } else {
        ElMessage.success(`提交完成：成功 ${summary.success} 行${deductionText}`)
      }
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '提交失败，请重试'))
    } finally {
      committing.value = false
    }
  }

  const reset = (): void => {
    preview.value = null
    results.value = null
    selected.value = {}
    progress.value = 0
  }

  return {
    priceSheetFile,
    sheetMode,
    sheetText,
    docFiles,
    categoryId,
    categories,
    categoriesLoading,
    analyzing,
    committing,
    progress,
    progressText,
    preview,
    results,
    selected,
    items,
    selectedItems,
    needsPublishedConfirm,
    hasDangerPrice,
    executableCount,
    fetchCategories,
    analyze,
    assignRow,
    sheetRowOverrides,
    toggleAll,
    commit,
    reset
  }
}
