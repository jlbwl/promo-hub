/**
 * AI 工作台服务：价格表 + 资料文件 → 产品变更预览与提交
 *
 * 流程：
 * 1) analyze：解析价格表 OCR（前端本地识别或服务端阿里云）、解析 docx（段落 + 二维码链接）、
 *    按「编号」在库内定位同编号产品，走三方信号决策矩阵生成逐行预览；
 *    预览整体缓存（batchToken，30 分钟），提交只认缓存，避免客户端伪造价格/动作。
 * 2) commit：按 managerId 加 Redis 锁串行执行，逐行二次校验（标题唯一、状态、上架确认），
 *    写库后统一写 operation_logs（before/after）。
 *
 * 约束：产品表不新增表/字段、不写附件、不建短链；新建产品一律 draft，并在建品成功后
 * 复用「上架审核工单」进入管理后台审核；已上架产品的变更必须显式确认。
 */
import { randomUUID } from 'node:crypto'
import type { Product, ProductOption } from '@promo/shared'
import { AppError, getErrorMessage, throwBadRequest } from '@promo/shared'
import { readProduct } from '../data/index.js'
import { getCacheService } from './cache/index.js'
import { productService } from './ProductService.js'
import { assertPublisherProductQuota, isPublisherQuotaError } from './PublisherQuota.js'
import { productListingRequestService } from './ProductListingRequestService.js'
import { readWordContent, DocConvertError } from '../utils/docFile.js'
import { readDocxMedia, type DocxQrEntry } from '../utils/docx.js'
import { saveDocQrcodeImage } from '../utils/qrcodeStorage.js'
import { saveAutoCoverImage } from '../utils/autoCover.js'
import { sanitizeRichText } from '../utils/sanitize.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { buildAuditDetail } from '../utils/auditDetail.js'
import { withRedisLock } from '../utils/redisLock.js'
import { isAliyunOcrConfigured, recognizeSheetWords } from './AliyunOcrService.js'
import logger from '../utils/logger.js'
import {
  allocatePositionalTitle,
  buildMatchDicts,
  businessKeyOfText,
  composeDescription,
  decideItem,
  decidePositionalItem,
  extractQualifier,
  matchDocToRow,
  parseSheetText,
  noteNameMatchesTitle,
  normalizeTitleText,
  optionMatchKey,
  optionsEqual,
  parseDocxTitle,
  parsePriceSheet,
  planGroupOptions,
  planOptions,
  positionalBusinessKey,
  positionalTitle,
  resolveCategory,
  sheetDateHint,
  stripDuplicateSuffix,
  titleHasOrderNo,
  type AiWorkbenchAction,
  type CategoryMatch,
  type DescriptionLink,
  type DocxTitleParts,
  type ManualCode,
  type RowMatchCandidate,
  type SheetNoteType,
  type SheetFormat,
  type SheetOcrPayload,
  type SheetParseResult,
  type SheetRow,
  type SkipCode
} from '../utils/aiWorkbench/index.js'
import type { Request } from 'express'
import { query } from '../db.js'
import { readYuan } from '../utils/moneyDualWrite.js'
import { env } from '../config/env.js'

/** 预览缓存 TTL（与 batchToken 有效期一致） */
const PREVIEW_TTL_SECONDS = 1800
/** 单次最多处理的资料文件数 */
export const MAX_DOCS = 20

/** 价格表一行都没读出来时给经理的明确原因（沿用 manual code 的文案口径） */
const SHEET_UNREADABLE_REASON = '价格表识别失败：请上传原始表格截图，或改用文本粘贴'
const SHEET_TEXT_EMPTY_REASON = '价格表文本未解析出数据行（需包含「项目名称」「单价」表头），请检查粘贴内容'

export interface AnalyzeDocInput {
  fileName: string
  buffer: Buffer
}

export interface AnalyzeInput {
  managerId: string
  batchToken?: string
  defaultCategoryId?: string
  /** 价格表纯文本（粘贴 markdown/CSV 或上传 .md/.txt/.csv），优先级最高：不需要 OCR */
  sheetText?: string
  /** 前端本地 OCR 结果（优先） */
  sheetOcr?: SheetOcrPayload
  /** 价格表图片（服务端阿里云识别） */
  sheetImage?: Buffer
  /** 本批次内人工指定的「资料 → 价格单行」（key=资料文件名，value=价格单行下标） */
  sheetRowOverrides?: Record<string, number>
  docs: AnalyzeDocInput[]
}

export interface AiPreviewItem {
  itemKey: string
  orderNo: string
  /** 无编号渠道的业务键「券商|户类型|卡种」；编号渠道为空 */
  businessKey?: string
  /** 该行关联的资料份数（无编号渠道一行可挂多份资料） */
  docCount?: number
  /** 本次将写入的产品分类 id（空串表示不写：库内已有分类或未匹配到） */
  categoryId: string
  /** 分类名称（用于预览展示） */
  categoryName: string
  /** 分类命中依据（命中的关键词 + 来源字段） */
  categoryReason: string
  productName: string
  docxFileName: string
  optionLabel: string
  title: string
  titleSource: 'library' | 'parsed'
  action: AiWorkbenchAction
  code: SkipCode | ManualCode | null
  reasons: string[]
  warnings: string[]
  /** 入库单价（已扣减全局配置金额） */
  price: number | null
  libraryPrice: number | null
  /** 价格表原始单价（未扣减） */
  sheetPrice: number | null
  priceChangePercent: number | null
  priceChangeLevel: 'none' | 'warn' | 'danger'
  /** 库内状态；新建为 draft(new) */
  status: string
  productId: string | null
  link: string
  linkDecoded: boolean
  /** 多码资料里的各个码（按文档顺序）；单码资料不返回，保持旧响应形态 */
  linkItems?: AiLinkItem[]
  /** 本行要写入选项的小程序码图片地址（做单提交后展示，无则空） */
  scanImageUrl?: string
  description: string
  options: ProductOption[]
  /** 下架产品本次更新后重新上架 */
  republish: boolean
  requiresPublishedConfirm: boolean
  noteTypes: SheetNoteType[]
  /** 无编号渠道匹配失败时，最接近的 1-3 个价格单行（含行号），供「指定为…」 */
  nearMisses?: Array<{ rowIndex: number; label: string; score: number }>
  /** 本行对应的资料文件名（「指定为…」回传时作为 key） */
  docFileNames?: string[]
}

/** 多码资料里单个码的预览展示项 */
export interface AiLinkItem {
  /** 文档中的顺序（1 起） */
  order: number
  /** 用途标签：下载幻影分身 / 去开户 / 链接1 */
  label: string
  /** 解出的网址；小程序码为空串 */
  url: string
  /** qr=标准二维码，miniprogram=微信小程序码 */
  kind: DocxQrEntry['kind']
  /** task=主做单入口，aux=辅助前置步骤，unknown=判断不出 */
  role: DocxQrEntry['role']
  /** 来源展示文案：二维码 / 微信小程序码 / 未识别 */
  source: string
  /** 落盘后的小程序码图片地址（仅小程序码有） */
  imageUrl?: string
}

const LINK_SOURCE_LABELS: Record<DocxQrEntry['kind'], string> = {
  qr: '二维码',
  miniprogram: '微信小程序码',
  unknown: '未识别'
}

export interface AiAnalyzeResult {
  batchToken: string
  expiresAt: number
  sheet: {
    source: 'client' | 'aliyun' | 'text' | 'none'
    headerFound: boolean
    rowCount: number
    noteCount: number
    dateHint: string
    /** 版式：standard=带表头的编号格式，positional=无表头无编号格式，tagged=项目名称/交单格式/备注版式 */
    format: SheetFormat
    warnings: string[]
  }
  items: AiPreviewItem[]
  unmatchedSheetRows: Array<{
    orderNo: string
    productName: string
    price: number | null
    requirement: string
    /** 无编号渠道的业务键 */
    businessKey?: string
  }>
  summary: { total: number; create: number; update: number; offline: number; skip: number; manual: number }
  /** 本批统一扣减的单价金额（元/单） */
  priceDeduction: number
  warnings: string[]
}

export interface CommitItemInput {
  itemKey: string
  /** false 表示用户取消该行；缺省视为执行 */
  execute?: boolean
  title?: string
  price?: number | null
  optionLabel?: string
  description?: string
  redirectUrl?: string
}

export interface CommitInput {
  managerId: string
  batchToken: string
  confirmPublishedChanges: boolean
  defaultCategoryId?: string
  items: CommitItemInput[]
  /** 仅用于审计日志的操作人信息 */
  req: Request
}

export type CommitResultCode =
  | 'OK_CREATED'
  | 'OK_PRICE_UPDATED'
  | 'OK_FILE_REPLACED'
  | 'OK_PRICE_FILE_UPDATED'
  | 'OK_OFFLINE'
  | 'OK_REPUBLISHED'
  | SkipCode
  | ManualCode
  | 'FAIL_NOT_FOUND'
  | 'FAIL_FORBIDDEN'
  | 'FAIL_CONFIRM_REQUIRED'
  | 'FAIL_PRICE_INVALID'
  | 'FAIL_TITLE_EXISTS'
  | 'FAIL_TITLE_INVALID'
  | 'FAIL_STATE_CHANGED'
  | 'FAIL_WRITE'
  | 'FAIL_ITEM_NOT_FOUND'
  | 'FAIL_QUOTA_EXCEEDED'

export interface CommitRowResult {
  itemKey: string
  orderNo: string
  action: AiWorkbenchAction
  code: CommitResultCode
  message: string
  productId: string | null
}

export interface CommitResult {
  results: CommitRowResult[]
  summary: { success: number; skipped: number; failed: number; manual: number }
  /** 本次实际写库并应用了单价扣减的产品数与扣减金额（元） */
  deduction: { count: number; amount: number }
}

interface CachedPreview {
  managerId: string
  createdAt: number
  defaultCategoryId: string
  priceDeductionCents: number
  items: AiPreviewItem[]
}

interface LibraryRow {
  id: string
  title: string
  status: string
  price: number | string | null
  priceCents: number | string | null
  /** MySQL JSON 列：mysql2 返回数组；兼容历史 JSON 字符串 */
  options: unknown
  managerId: string
  /** 库内已设置的分类 */
  categoryId?: string | null
  category?: string | null
  categoryNameSnapshot?: string | null
}

/** 归一化后的库内产品（价格/options 已解析） */
interface LibraryEntry {
  id: string
  title: string
  status: string
  price: number
  options: ProductOption[]
  /** 库内已设置的分类（已设置时本次不覆盖） */
  categoryId?: string
  categoryName?: string
}

/** 无编号渠道：一份资料（文件名主体 + 二维码链接 + 正文） */
interface PositionalDocEntry {
  fileName: string
  /** 选项名：文件名主体，供经理识别是哪份资料 */
  label: string
  link: string
  /** 小程序码图片地址（做单提交后展示），单码/落盘失败为空 */
  scanImageUrl: string
  /** 资料里识别到的码（按文档顺序），单码资料只有 1 条 */
  qrEntries: DocxQrEntry[]
  /** 正文里的疑似二维码图片地址（仅提示，不入库） */
  linkHints: string[]
  /** 二维码相关的可读提示（外链图片/矢量图/未识别） */
  warnings: string[]
  paragraphs: string[]
}

/** 无编号渠道：一个价格单行及其下的多份资料 */
interface PositionalGroup {
  businessKey: string
  row: SheetRow
  docs: PositionalDocEntry[]
}

/** 无编号渠道：没挂上任何价格单行的资料（转人工的具体原因与结果码） */
interface PositionalUnmatchedDoc extends PositionalDocEntry {
  reason: string
  ambiguous: boolean
  code?: ManualCode
  /** 最接近的价格单行（1-3 条），供预览「指定为…」兜底 */
  nearMisses?: RowMatchCandidate[]
}

/** 预览行构造器：新分支统一走这里，避免几十个字段重复手写 */
function previewItem(partial: Partial<AiPreviewItem> & Pick<AiPreviewItem, 'itemKey' | 'action'>): AiPreviewItem {
  return {
    orderNo: '',
    categoryId: '',
    categoryName: '',
    categoryReason: '',
    productName: '',
    docxFileName: '',
    optionLabel: '',
    title: '',
    titleSource: 'parsed',
    code: null,
    reasons: [],
    warnings: [],
    price: null,
    libraryPrice: null,
    sheetPrice: null,
    priceChangePercent: null,
    priceChangeLevel: 'none',
    status: '',
    productId: null,
    link: '',
    linkDecoded: false,
    description: '',
    options: [],
    republish: false,
    requiresPublishedConfirm: false,
    noteTypes: [],
    ...partial
  }
}

function previewCacheKey(managerId: string, batchToken: string): string {
  return `aiworkbench:preview:${managerId}:${batchToken}`
}

/** 多码资料 → 预览展示项；单码返回 undefined，预览响应与旧版一致 */
function toLinkItems(
  entries: DocxQrEntry[] | undefined,
  imageUrlByMedia?: Map<string, string>
): AiLinkItem[] | undefined {
  if (!entries || entries.length < 2) return undefined
  return entries.map((entry) => {
    const imageUrl = imageUrlByMedia?.get(entry.mediaName)
    return {
      order: entry.order,
      label: entry.label,
      url: entry.url,
      kind: entry.kind,
      role: entry.role,
      source: LINK_SOURCE_LABELS[entry.kind] ?? '未识别',
      ...(imageUrl ? { imageUrl } : {})
    }
  })
}

/** 多码资料 → 描述里的入口列表（保持文档顺序） */
function toDescriptionLinks(entries: DocxQrEntry[] | undefined): DescriptionLink[] | undefined {
  if (!entries || entries.length < 2) return undefined
  return entries.map((entry) => ({ label: entry.label, url: entry.url, kind: entry.kind }))
}

/** 取第一个「做单入口」的小程序码（多码资料才有），用于选项的 scanImageUrl */
function pickMiniProgramEntry(entries: DocxQrEntry[] | undefined): DocxQrEntry | undefined {
  if (!entries || entries.length < 2) return undefined
  return entries.find((entry) => entry.kind === 'miniprogram' && entry.role === 'task')
    ?? entries.find((entry) => entry.kind === 'miniprogram')
}

function parseOptionsJson(raw: unknown): ProductOption[] {
  if (raw === null || raw === undefined || raw === '') return []
  // products.options 是 MySQL JSON 列：mysql2 会直接返回数组；历史/单测数据可能是 JSON 字符串
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(parsed)) return []
  return parsed.map((item) => {
    const record = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    return {
      label: String(record.label ?? '').trim(),
      limit: record.limit === undefined || record.limit === null ? undefined : String(record.limit),
      redirectUrl: record.redirectUrl === undefined || record.redirectUrl === null ? '' : String(record.redirectUrl),
      // 空值不落字段：历史选项结构（label/limit/redirectUrl/compoundCode）保持不变
      ...(record.scanImageUrl === undefined || record.scanImageUrl === null || String(record.scanImageUrl).trim() === ''
        ? {}
        : { scanImageUrl: String(record.scanImageUrl) }),
      compoundCode: record.compoundCode === true
    }
  })
}

/**
 * 读取产品库（标题全局唯一，因此标题查重需要全量标题；
 * 同编号匹配只在本经理范围内进行）。
 */
async function loadLibrary(): Promise<LibraryRow[]> {
  const rows = (await query(
    'SELECT id, title, status, price, priceCents, options, managerId, categoryId, category, categoryNameSnapshot FROM products',
    []
  )) as LibraryRow[]
  return rows
}

interface CategoryRow {
  id: string
  name: string
  value: string
}

/**
 * 读取可用产品分类（真实来源 product_categories 表）。
 * 读取失败返回空数组：此时既不写分类也不转人工，避免把平台故障变成人工积压。
 */
async function loadCategories(): Promise<CategoryRow[]> {
  try {
    const rows = (await query(
      "SELECT id, name, value FROM product_categories WHERE status = 'active' ORDER BY sort ASC, id ASC",
      []
    )) as CategoryRow[]
    return rows.filter((row) => Boolean(row?.id && row?.name))
  } catch (error) {
    logger.warn('[AI 工作台] 分类读取失败，本次不写入分类', { error: (error as Error)?.message })
    return []
  }
}

/**
 * 自动封面的配色种子：优先用分类 value（与经理端「新建产品自动生成封面」同一套模板，
 * 同分类配色一致）；分类缺失时退回标题，保证任何新建产品都有封面而不是空图。
 */
async function resolveCoverSeed(categoryId: string | undefined, title: string): Promise<string> {
  if (!categoryId) return title
  const category = (await loadCategories()).find((row) => row.id === categoryId)
  return category?.value || category?.name || title
}

/**
 * 分类冲突（限三 / 不限三 同时命中）时改判人工，其余动作原样返回。
 * 校验放在决策之后，保证分类只是「附加信号」，不影响价格/上下架主流程。
 */
function guardCategoryConflict(
  decision: ReturnType<typeof decideItem>,
  category: CategoryMatch | null
): ReturnType<typeof decideItem> {
  if (!category?.ambiguous) return decision
  if (decision.action === 'manual' || decision.action === 'skip' || decision.action === 'offline') {
    return decision
  }
  return {
    ...decision,
    action: 'manual',
    code: 'MANUAL_CATEGORY_AMBIGUOUS',
    reasons: [category.reason],
    republish: false,
    requiresPublishedConfirm: false
  }
}

function normalizePriceInput(value: unknown): { ok: boolean; value: number | null } {
  if (value === null || value === undefined || value === '') return { ok: true, value: null }
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0 || num > 10000) return { ok: false, value: null }
  if (Math.abs(num * 100 - Math.round(num * 100)) > 1e-6) return { ok: false, value: null }
  return { ok: true, value: num }
}

function normalizeLink(value: unknown): string {
  const link = String(value ?? '').trim()
  return /^https?:\/\//i.test(link) ? link : ''
}

function summarize(items: AiPreviewItem[]): AiAnalyzeResult['summary'] {
  return {
    total: items.length,
    create: items.filter((item) => item.action === 'create').length,
    update: items.filter((item) => item.action.startsWith('update_') || item.action === 'republish').length,
    offline: items.filter((item) => item.action === 'offline').length,
    skip: items.filter((item) => item.action === 'skip').length,
    manual: items.filter((item) => item.action === 'manual').length
  }
}

export class AiWorkbenchService {
  async analyze(input: AnalyzeInput): Promise<AiAnalyzeResult> {
    if (input.docs.length === 0) {
      throwBadRequest('请至少上传一个资料文件（.docx）')
    }
    if (input.docs.length > MAX_DOCS) {
      throwBadRequest(`单次最多处理 ${MAX_DOCS} 个资料文件`)
    }

    const warnings: string[] = []
    let sheet: SheetParseResult = { headerFound: false, rows: [], notes: [], warnings: [] }
    let sheetSource: 'client' | 'aliyun' | 'text' | 'none' = 'none'

    if (input.sheetText) {
      // 文本价格表（粘贴 markdown/CSV 或上传 .md/.txt/.csv）：不经过 OCR，直接按 tagged 语义解析
      sheet = parseSheetText(input.sheetText)
      sheetSource = 'text'
    } else if (input.sheetOcr) {
      sheet = parsePriceSheet(input.sheetOcr)
      sheetSource = 'client'
    } else if (input.sheetImage) {
      if (!isAliyunOcrConfigured()) {
        // 503 + reason：前端据此回退本地 tesseract 识别后带 priceSheetOcr 重试
        throw new AppError('OCR 服务未配置，请使用本地识别', 503, 503)
      }
      const ocr = await recognizeSheetWords(input.sheetImage)
      sheet = parsePriceSheet({ width: ocr.width, height: ocr.height, words: ocr.words })
      sheetSource = ocr.mode === 'none' ? 'none' : 'aliyun'
      if (ocr.mode === 'block') warnings.push('云端识别未返回表格结构，列对齐可能不准，请核对预览')
    }

    if (sheetSource !== 'none') {
      warnings.push(...sheet.warnings)
    }

    const libraryRows = await loadLibrary()
    // 产品分类真实来源：product_categories 表（分类管理维护，非硬编码）
    const categories = await loadCategories()
    const libraryByOrderNo = new Map<string, LibraryEntry>()
    const libraryByTitle = new Map<string, LibraryEntry>()
    const libraryByProductKey = new Map<string, LibraryEntry[]>()
    const libraryByBusinessKey = new Map<string, LibraryEntry>()
    const libraryEntries: LibraryEntry[] = []
    const titleSet = new Set<string>()
    /** 全局标题占用（归一化后，含其它渠道经理） */
    const globalTitleSet = new Set<string>()
    /** 本渠道经理自己的标题 → 库内产品（同名即同一产品，不改名） */
    const ownTitleIndex = new Map<string, LibraryEntry>()
    // 无编号渠道的词典只取本轮价格表出现过的写法，避免与编号渠道串味
    const matchDicts = buildMatchDicts(sheet.rows)
    for (const row of libraryRows) {
      const rawTitle = String(row.title ?? '').trim()
      titleSet.add(rawTitle)
      const normalizedTitle = normalizeTitleText(rawTitle)
      if (normalizedTitle) globalTitleSet.add(normalizedTitle)
      // 同编号匹配只认本经理的产品，标题查重则是全局（products.title 全局唯一）
      if (row.managerId !== input.managerId) continue
      const price = Number(readYuan(row.priceCents, row.price)) || 0
      const entry: LibraryEntry = {
        id: row.id,
        title: String(row.title ?? ''),
        status: String(row.status ?? ''),
        price,
        options: parseOptionsJson(row.options),
        categoryId: String(row.categoryId ?? ''),
        categoryName: String(row.categoryNameSnapshot ?? row.category ?? '')
      }
      libraryEntries.push(entry)
      libraryByTitle.set(normalizeTitleText(entry.title), entry)
      // 本经理的同名产品：无编号渠道命中标题即视为同一产品
      if (normalizedTitle) ownTitleIndex.set(normalizedTitle, entry)
      const productKey = optionMatchKey(entry.title)
      if (productKey) {
        const list = libraryByProductKey.get(productKey) ?? []
        list.push(entry)
        libraryByProductKey.set(productKey, list)
      }
      // 新标题不含编号，编号落在选项标签（产品名-编号）上，两处都要索引才能续接下一批资料
      const orderNoCandidates = [row.title ?? '', ...entry.options.map((option) => option.label)]
      for (const candidate of orderNoCandidates) {
        const candidateOrderNo = parseDocxTitle(candidate).orderNo
        // 同编号多产品时取第一个（同一经理下标题唯一，正常只可能有一个）
        if (
          candidateOrderNo &&
          !libraryByOrderNo.has(candidateOrderNo) &&
          titleHasOrderNo(candidate, candidateOrderNo)
        ) {
          libraryByOrderNo.set(candidateOrderNo, entry)
        }
      }
      // 无编号渠道业务键：只收「自身标题/选项也没有编号」的产品，
      // 这样老渠道带有编号的产品永远不会被新键命中，两边互不干扰。
      if (orderNoCandidates.some((candidate) => parseDocxTitle(candidate).orderNo)) continue
      for (const candidate of orderNoCandidates) {
        const businessKey = businessKeyOfText(candidate, matchDicts)
        if (businessKey && !libraryByBusinessKey.has(businessKey)) {
          libraryByBusinessKey.set(businessKey, entry)
        }
      }
    }

    /**
     * 定位库内产品：编号 → 标题 → 产品名唯一命中。
     * 历史产品标题/选项里可能没有编号（手工创建），只按编号匹配会误判成新建并撞标题。
     */
    const resolveLibrary = (parsed: DocxTitleParts): LibraryEntry | null => {
      if (parsed.orderNo) {
        const byOrderNo = libraryByOrderNo.get(parsed.orderNo)
        if (byOrderNo) return byOrderNo
      }
      const byTitle = libraryByTitle.get(normalizeTitleText(parsed.title))
      if (byTitle) return byTitle
      const key = optionMatchKey(parsed.title)
      const sameName = key ? libraryByProductKey.get(key) ?? [] : []
      return sameName.length === 1 ? sameName[0] : null
    }

    const items: AiPreviewItem[] = []
    const usedKeys = new Set<string>()
    const docOrderNos = new Set<string>()
    // 无编号渠道：资料先按价格单行聚类，循环结束后一行一个产品
    const positionalGroups = new Map<string, PositionalGroup>()
    const positionalUnmatched: PositionalUnmatchedDoc[] = []
    // 全局扣减配置：原始单价 − 扣减值 才是入库/展示价
    const priceDeductionCents = env.aiWorkbench.priceDeductionCents
    // 价格表不可用：一行都没解析出来，或解析出来的行全被判不可靠且整表置信度偏低。
    // 这种情况一定要归因到「价格表」，不能报成资料文件名的问题。
    const sheetUnreadable =
      sheet.rows.length === 0 ||
      (sheet.ocrQuality === 'low' && sheet.rows.every((row) => row.unreliable))
    const sheetFailReason = sheetSource === 'text' ? SHEET_TEXT_EMPTY_REASON : SHEET_UNREADABLE_REASON
    if (sheetUnreadable) {
      warnings.push(sheetFailReason)
    }

    for (const doc of input.docs) {
      // 微信拖拽常带「(1)」重名后缀，先清掉再解析，避免编号命中而名称对不上
      const cleanedFileName = stripDuplicateSuffix(doc.fileName)
      if (cleanedFileName !== doc.fileName) {
        logger.info(`检测到系统重名后缀，已将文件名 [${doc.fileName}] 清洗为 [${cleanedFileName}]`)
      }
      const parsed: DocxTitleParts = parseDocxTitle(doc.fileName)
      let docx: {
        paragraphs: string[]
        link: string
        linkHints: string[]
        warnings: string[]
        qrEntries: DocxQrEntry[]
      }
      try {
        // .docx 直接解析；旧版 .doc（含 RTF/HTML 伪 .doc）先转 .docx 再解析，
        // 转换保留内嵌图片，二维码识别链路不变
        const word = await readWordContent(doc.buffer)
        docx = {
          paragraphs: word.paragraphs,
          link: word.link,
          linkHints: word.linkHints,
          warnings: word.warnings,
          qrEntries: word.qrEntries
        }
        if (word.convertedFromDoc) {
          logger.info('[AI 工作台] 旧版 Word 已转换为 .docx 后解析', {
            fileName: doc.fileName,
            format: word.format
          })
        }
      } catch (error) {
        const convertCode: ManualCode = error instanceof DocConvertError
          ? error.code === 'UNAVAILABLE'
            ? 'MANUAL_DOC_CONVERT_UNAVAILABLE'
            : 'MANUAL_DOC_CONVERT_FAILED'
          : 'MANUAL_DOCX_INVALID'
        const itemKey = parsed.orderNo || `doc:${parsed.baseName}`
        items.push({
          itemKey,
          orderNo: parsed.orderNo,
          categoryId: '',
          categoryName: '',
          categoryReason: '',
          productName: parsed.productName,
          docxFileName: doc.fileName,
          optionLabel: parsed.optionLabel,
          title: parsed.title,
          titleSource: 'parsed',
          action: 'manual',
          code: convertCode,
          reasons: [getErrorMessage(error, '资料文件解析失败')],
          warnings: [],
          price: null,
          libraryPrice: null,
          sheetPrice: null,
          priceChangePercent: null,
          priceChangeLevel: 'none',
          status: '',
          productId: null,
          link: '',
          linkDecoded: false,
          description: '',
          options: [],
          republish: false,
          requiresPublishedConfirm: false,
          noteTypes: []
        })
        warnings.push(`${doc.fileName} 解析失败：${getErrorMessage(error, '未知错误')}`)
        continue
      }

      if (parsed.orderNo) docOrderNos.add(parsed.orderNo)

      // 多码资料：把「开户小程序码」原图落盘，作为选项的 scanImageUrl（做单提交后展示）。
      // 单码资料 qrEntries 只有 1 个，下面的分支全部跳过，行为与旧版一致。
      // 已经解出做单链接的资料不落扫码图：外链才是入口，避免用户做单后被引导去扫另一个码。
      const scanImageUrlByMedia = new Map<string, string>()
      let scanImageUrl = ''
      const scanEntry = docx.link ? undefined : pickMiniProgramEntry(docx.qrEntries)
      if (scanEntry) {
        const media = await readDocxMedia(doc.buffer, scanEntry.mediaName)
        const saved = media ? await saveDocQrcodeImage(media) : null
        if (saved) {
          scanImageUrlByMedia.set(scanEntry.mediaName, saved.url)
          scanImageUrl = saved.url
        } else {
          docx.warnings.push('小程序码图片保存失败，做单后无法展示扫码图，请人工补充做单链接')
        }
      }

      // 无编号渠道（positional=无表头六列 / tagged=项目名称·交单格式·备注版式）：
      // 价格单没有编号、文件名也没有编号，改用「券商+户类型+卡种+限定语」把资料挂到价格单行，
      // 循环结束后按行合并成一个产品的多个选项。
      if ((sheet.format === 'positional' || sheet.format === 'tagged') && !parsed.orderNo) {
        // 本批次人工指定优先：经理在预览里点「指定为…」后重跑，直接采用该行
        const override = input.sheetRowOverrides?.[doc.fileName]
        const match =
          typeof override === 'number' && override >= 0 && override < sheet.rows.length
            ? null
            : matchDocToRow(
                [parsed.productName, parsed.baseName, ...docx.paragraphs.slice(0, 2)].join(' '),
                sheet.rows,
                // 限定语只从文件名取：正文是渠道通用模板（真实样本正文里就写了「尤其是兴业」）
                { qualifier: extractQualifier(parsed.productName) }
              )
        const matchedIndex = match ? match.rowIndex : (override as number)
        const entry: PositionalDocEntry = {
          fileName: doc.fileName,
          label: parsed.productName || parsed.baseName,
          link: docx.link,
          scanImageUrl,
          qrEntries: docx.qrEntries,
          linkHints: docx.linkHints,
          warnings: docx.warnings,
          paragraphs: docx.paragraphs
        }
        if (matchedIndex === null || matchedIndex === undefined) {
          positionalUnmatched.push({
            ...entry,
            reason: match?.reason ?? '未能匹配到价格单行',
            ambiguous: match?.ambiguous ?? false,
            nearMisses: match?.nearMisses,
            // 整张价格表没解析出任何行、且 OCR 质量过低：给明确原因，避免经理以为是自己传错资料
            ...(sheetUnreadable
              ? { code: 'MANUAL_OCR_LOW_QUALITY' as ManualCode, reason: sheetFailReason }
              : {})
          })
        } else {
          const row = sheet.rows[matchedIndex]
          if (row.unreliable) {
            // 宁可不出行也不写错：名称/单价不可靠的行一律转人工，不带入产品
            positionalUnmatched.push({
              ...entry,
              ambiguous: false,
              code: 'MANUAL_OCR_ROW_UNRELIABLE',
              reason: `价格表中「${row.rawName || row.productName}」识别不可靠：${row.unreliableReason ?? '请人工核对'}`
            })
          } else {
            const businessKey = row.businessKey || positionalBusinessKey(row)
            const group = positionalGroups.get(businessKey) ?? { businessKey, row, docs: [] }
            group.docs.push(entry)
            positionalGroups.set(businessKey, group)
          }
        }
        continue
      }

      const sheetRow = parsed.orderNo
        ? sheet.rows.find((row) => row.orderNo === parsed.orderNo) ?? null
        : null
      const notes = parsed.orderNo
        ? sheet.notes.filter((note) => note.orderNos.includes(parsed.orderNo))
        : []
      const noteTypes = Array.from(new Set(notes.map((note) => note.type)))
      const library = resolveLibrary(parsed)

      let decision = decideItem({
        baseName: parsed.baseName,
        parsedTitle: parsed.title,
        orderNo: parsed.orderNo,
        productName: parsed.productName,
        link: docx.link,
        sheetRow,
        noteTypes,
        library,
        titleTaken: !library && titleSet.has(parsed.title),
        priceDeductionCents
      })

      // 整张价格表没解析出任何行、且截图识别质量过低：把「价格表无此编号」换成明确原因，
      // 否则经理会以为是价格表真的缺这条产品，而不是截图看不清。
      if (sheetUnreadable && decision.code === 'MANUAL_NO_SHEET_ROW') {
        decision = { ...decision, code: 'MANUAL_OCR_LOW_QUALITY', reasons: [sheetFailReason] }
      }

      if (decision.code === 'MANUAL_PRICE_DEDUCTION_INVALID') {
        logger.warn(`[AI 工作台] ${decision.reasons.join('；')}`, {
          managerId: input.managerId,
          orderNo: parsed.orderNo,
          sheetPrice: sheetRow?.price ?? null,
          priceDeductionCents
        })
      }

      const title = decision.finalTitle || parsed.title
      const docDescriptionLinks = toDescriptionLinks(docx.qrEntries)
      const linkItems = toLinkItems(docx.qrEntries, scanImageUrlByMedia)
      const description = composeDescription({
        requirement: sheetRow?.requirement,
        settlement: sheetRow?.settlement,
        paragraphs: docx.paragraphs,
        // docx 正文里的标题段落是文件名原文，用 baseName 才能正确剔除
        title: parsed.baseName,
        ...(docDescriptionLinks ? { links: docDescriptionLinks } : {})
      })
      const options = library
        ? planOptions(library.options, parsed.optionLabel, docx.link, scanImageUrl)
        : [
            {
              label: parsed.optionLabel,
              ...(docx.link ? { redirectUrl: docx.link } : {}),
              ...(scanImageUrl ? { scanImageUrl } : {})
            }
          ]

      // 分类：库内已有分类则保持不动（不改写经理手工维护的分类）；否则按关键词自动匹配
      const category = resolveCategory(
        [
          { source: '价格单订单名称', text: sheetRow?.productName ?? '', weight: 3 },
          { source: '价格单要求列', text: sheetRow?.requirement ?? '', weight: 2 },
          { source: '产品名', text: parsed.productName, weight: 2 },
          { source: '资料正文', text: docx.paragraphs.slice(0, 2).join(' '), weight: 1 }
        ],
        categories
      )
      const guardedDecision = guardCategoryConflict(decision, category)
      const categoryId = library?.categoryId ? '' : category?.categoryId ?? ''
      const categoryName = library?.categoryId ? library.categoryName || '库内分类' : category?.categoryName ?? ''
      const categoryReason = library?.categoryId
        ? '库内已有分类，本次不覆盖'
        : category?.reason ?? '未读取到产品分类，本次不写入'

      let itemKey = parsed.orderNo || `doc:${parsed.baseName}`
      if (usedKeys.has(itemKey)) itemKey = `${itemKey}#${items.length + 1}`
      usedKeys.add(itemKey)

      if (!parsed.orderNo) {
        warnings.push(`${doc.fileName} 未能解析出订单编号，已转人工`)
      } else if (!sheetRow && sheet.rows.length > 0) {
        warnings.push(`${doc.fileName} 的编号 ${parsed.orderNo} 未出现在价格表中`)
      }
      if (!docx.link && !scanImageUrl) {
        warnings.push(`${doc.fileName} 未识别到二维码链接，资料链接需人工补充`)
      }

      items.push({
        itemKey,
        orderNo: parsed.orderNo,
        categoryId,
        categoryName,
        categoryReason,
        productName: parsed.productName,
        docxFileName: doc.fileName,
        optionLabel: parsed.optionLabel,
        title,
        titleSource: guardedDecision.titleSource,
        action: guardedDecision.action,
        code: guardedDecision.code,
        reasons: guardedDecision.reasons,
        warnings: [...guardedDecision.warnings, ...docx.warnings],
        price: guardedDecision.price,
        libraryPrice: library ? library.price : null,
        sheetPrice: sheetRow?.price ?? null,
        priceChangePercent: guardedDecision.priceChangePercent,
        priceChangeLevel: guardedDecision.priceChangeLevel,
        status: library ? library.status : 'draft(new)',
        productId: library ? library.id : null,
        link: docx.link,
        linkDecoded: Boolean(docx.link),
        linkItems,
        scanImageUrl,
        description,
        options,
        republish: guardedDecision.republish,
        requiresPublishedConfirm: guardedDecision.requiresPublishedConfirm,
        noteTypes
      })
    }

    // ===== 无编号渠道：一个价格单行 = 一个产品（多份资料 = 多个选项）=====
    const knownPriceByKey = new Map<string, Set<number>>()
    for (const row of sheet.rows) {
      if (!row.businessKey || row.price === null) continue
      const prices = knownPriceByKey.get(row.businessKey) ?? new Set<number>()
      prices.add(row.price)
      knownPriceByKey.set(row.businessKey, prices)
    }
    const matchedRowKeys = new Set<string>()
    /** 本批次已分配的标题，避免同一批里两行撞名 */
    const reservedTitles = new Set<string>()
    for (const group of positionalGroups.values()) {
      const row = group.row
      const businessKey = group.businessKey
      matchedRowKeys.add(businessKey)
      // 同一业务键在价格单里出现多行且单价不一致：无法判断资料属于哪一行，整组转人工
      const priceConflict = (knownPriceByKey.get(businessKey)?.size ?? 0) > 1
      const baseTitle = positionalTitle(row, group.docs.map((item) => item.label).join(' '))
      // 归属：先按业务键，再按「本经理同名标题」——本经理已有同名产品即视为同一产品，不改名
      const library =
        libraryByBusinessKey.get(businessKey) ?? ownTitleIndex.get(normalizeTitleText(baseTitle)) ?? null
      let title = library ? library.title : baseTitle
      let renameNotice = ''
      let titleExhausted = false
      if (!library) {
        // products.title 是全局唯一（不带 managerId），所以在提交前就把重名规避算好，
        // 不依赖撞 409 再重试：被其它渠道经理占用时按 ~ ! # 依次换标识符。
        const allocated = allocatePositionalTitle(baseTitle, (candidate) => {
          const key = normalizeTitleText(candidate)
          return globalTitleSet.has(key) || reservedTitles.has(key)
        })
        if (allocated === null) {
          titleExhausted = true
        } else {
          title = allocated
          reservedTitles.add(normalizeTitleText(allocated))
          if (allocated !== baseTitle) {
            renameNotice = `标题「${baseTitle}」已被其它渠道的产品占用，本批使用「${allocated}」`
          }
        }
      }
      const link = group.docs.find((item) => item.link)?.link ?? ''
      const decision = decidePositionalItem({
        businessKey,
        title,
        sheetPrice: row.price,
        priceConflict,
        library,
        links: group.docs.map((item) => item.link),
        docCount: group.docs.length,
        titleTaken: titleExhausted,
        priceDeductionCents
      })

      const optionDocs = group.docs.map((item) => ({
        label: item.label,
        link: item.link,
        ...(item.scanImageUrl ? { scanImageUrl: item.scanImageUrl } : {})
      }))
      const options = library
        ? planGroupOptions(library.options, optionDocs)
        : optionDocs.map((item) => ({
            label: item.label,
            ...(item.link ? { redirectUrl: item.link } : {}),
            ...(item.scanImageUrl ? { scanImageUrl: item.scanImageUrl } : {})
          }))
      // 多码资料的入口说明（按文档顺序）：辅助链接写进描述，小程序码说明「提交后长按识别」
      const groupQrEntries = group.docs.flatMap((item) => item.qrEntries ?? [])
      const descriptionLinks = toDescriptionLinks(groupQrEntries)
      const linkItems = toLinkItems(groupQrEntries)
      const scanImageUrl = group.docs.find((item) => item.scanImageUrl)?.scanImageUrl ?? ''
      const description = composeDescription({
        requirement: row.requirement,
        paragraphs: group.docs.flatMap((item) => item.paragraphs),
        title,
        ...(descriptionLinks ? { links: descriptionLinks } : {})
      })

      // 分类关键词覆盖：户类型 / 卡种 / 要求列 / 产品名 / 资料文件名 / 正文首段
      const category = resolveCategory(
        [
          { source: '户类型', text: row.limitType ?? '', weight: 3 },
          { source: '卡种', text: row.cardType ?? '', weight: 3 },
          { source: '要求列', text: row.requirement ?? '', weight: 2 },
          { source: '产品名', text: row.productName, weight: 1 },
          { source: '资料文件名', text: group.docs.map((item) => item.label).join(' '), weight: 1 },
          {
            source: '资料正文',
            text: group.docs.flatMap((item) => item.paragraphs.slice(0, 2)).join(' '),
            weight: 1
          }
        ],
        categories
      )
      const guardedDecision = guardCategoryConflict(decision, category)
      if (guardedDecision.code === 'MANUAL_CATEGORY_AMBIGUOUS') {
        warnings.push(`「${title}」分类冲突：${category?.reason ?? ''}`)
      }
      const categoryId = library?.categoryId ? '' : category?.categoryId ?? ''
      const categoryName = library?.categoryId ? library.categoryName || '库内分类' : category?.categoryName ?? ''
      const categoryReason = library?.categoryId
        ? '库内已有分类，本次不覆盖'
        : category?.reason ?? '未读取到产品分类，本次不写入'

      const itemWarnings = [...decision.warnings]
      if (renameNotice) itemWarnings.push(renameNotice)
      // 只有既没有外链、也没有扫码图的资料才算「缺做单入口」
      const linkMissing = group.docs.filter((item) => !item.link && !item.scanImageUrl)
      if (linkMissing.length > 0) {
        itemWarnings.push('部分资料未识别到二维码链接，需人工补充做单链接')
        // 资料侧的精确提示（外链图片/矢量图/内嵌图未识别）直接透出，省掉经理自己猜原因
        for (const item of linkMissing) itemWarnings.push(...item.warnings)
      }
      if (scanImageUrl) {
        itemWarnings.push('已识别到开户小程序码：做单提交后展示扫码图，由用户长按识别')
      }
      const hintOnly = linkMissing.find((item) => item.linkHints.length > 0)
      if (hintOnly) {
        itemWarnings.push(
          `正文含疑似二维码图片地址（${hintOnly.linkHints[0]}），不是做单链接，请人工核对`
        )
      }
      if (priceConflict) {
        warnings.push(`「${title}」在价格表中出现多行且单价不一致，已整组转人工`)
      }

      const itemKey = `row:${businessKey}`
      items.push(
        previewItem({
          itemKey,
          businessKey,
          docCount: group.docs.length,
          orderNo: '',
          categoryId,
          categoryName,
          categoryReason,
          productName: row.productName,
          docxFileName: group.docs.map((item) => item.fileName).join('、'),
          optionLabel: optionDocs[0]?.label ?? '',
          title: guardedDecision.finalTitle,
          titleSource: guardedDecision.titleSource,
          action: guardedDecision.action,
          code: guardedDecision.code,
          reasons: guardedDecision.reasons,
          warnings: Array.from(new Set(itemWarnings)),
          price: guardedDecision.price,
          libraryPrice: library ? library.price : null,
          sheetPrice: row.price,
          priceChangePercent: guardedDecision.priceChangePercent,
          priceChangeLevel: guardedDecision.priceChangeLevel,
          status: library ? library.status : 'draft(new)',
          productId: library ? library.id : null,
          link,
          linkDecoded: Boolean(link),
          linkItems,
          scanImageUrl,
          description,
          options,
          republish: guardedDecision.republish,
          requiresPublishedConfirm: guardedDecision.requiresPublishedConfirm,
          noteTypes: []
        })
      )
    }

    // 没能挂到任何价格单行的资料：单独一行转人工，避免静默丢失
    for (const doc of positionalUnmatched) {
      const itemKey = `doc:${doc.label}`
      items.push(
        previewItem({
          itemKey,
          orderNo: '',
          productName: doc.label,
          docxFileName: doc.fileName,
          optionLabel: doc.label,
          title: doc.label,
          action: 'manual',
          code: doc.code ?? (doc.ambiguous ? 'MANUAL_AMBIGUOUS_ROW' : 'MANUAL_NO_MATCHED_ROW'),
          reasons: [doc.reason],
          nearMisses: doc.nearMisses,
          docFileNames: [doc.fileName],
          link: doc.link,
          linkDecoded: Boolean(doc.link),
          warnings: [
            ...doc.warnings,
            ...(doc.linkHints.length > 0
              ? [`正文含疑似二维码图片地址（${doc.linkHints[0]}），不是做单链接，请人工核对`]
              : [])
          ]
        })
      )
      warnings.push(`${doc.fileName} 未能匹配到价格单行：${doc.reason}`)
    }

    // 停单备注可能点名「不在本批价格表/资料里」的产品（如昨天已下架、今天未出单），
    // 这类产品没有 docx 行，需要按备注名称直接对库内产品生成下架行。
    const offlineNoteNames = Array.from(
      new Set(sheet.notes.filter((note) => note.type === 'offline').flatMap((note) => note.names))
    )
    const handledProductIds = new Set(
      items.map((item) => item.productId).filter((id): id is string => Boolean(id))
    )
    for (const entry of libraryEntries) {
      if (handledProductIds.has(entry.id)) continue
      if (!offlineNoteNames.some((name) => noteNameMatchesTitle(name, entry.title))) continue

      const status = entry.status.toLowerCase()
      if (status !== 'published' && status !== 'offline') continue

      const info = parseDocxTitle(entry.title)
      const orderNo =
        info.orderNo ||
        entry.options.map((option) => parseDocxTitle(option.label).orderNo).find(Boolean) ||
        ''
      handledProductIds.add(entry.id)
      items.push({
        itemKey: `offline:${entry.id}`,
        orderNo,
        categoryId: '',
        categoryName: entry.categoryName ?? '',
        categoryReason: '停单下架，不改动分类',
        productName: info.productName,
        docxFileName: '',
        optionLabel: entry.options[0]?.label ?? '',
        title: entry.title,
        titleSource: 'library',
        action: 'offline',
        code: null,
        reasons: ['价格表标记停单：下架产品'],
        warnings: [],
        price: entry.price,
        libraryPrice: entry.price,
        sheetPrice: null,
        priceChangePercent: null,
        priceChangeLevel: 'none',
        status: entry.status,
        productId: entry.id,
        link: '',
        linkDecoded: false,
        description: '',
        options: entry.options,
        republish: false,
        requiresPublishedConfirm: false,
        noteTypes: ['offline']
      })
    }

    const unmatchedSheetRows = sheet.rows
      .filter((row) => {
        // 编号渠道：有编号但没有对应资料；无编号渠道：业务键没有任何资料挂上来
        if (row.orderNo) return !docOrderNos.has(row.orderNo)
        if (row.businessKey) return !matchedRowKeys.has(row.businessKey)
        return false
      })
      .map((row) => ({
        orderNo: row.orderNo,
        productName: row.productName,
        price: row.price,
        requirement: row.requirement,
        ...(row.businessKey ? { businessKey: row.businessKey } : {})
      }))

    const batchToken = (input.batchToken || '').trim() || randomUUID()
    const summary = summarize(items)
    const result: AiAnalyzeResult = {
      batchToken,
      expiresAt: Date.now() + PREVIEW_TTL_SECONDS * 1000,
      sheet: {
        source: sheetSource,
        headerFound: sheet.headerFound,
        rowCount: sheet.rows.length,
        noteCount: sheet.notes.length,
        dateHint: sheet.dateHint || sheetDateHint(sheet.rows),
        format: sheet.format ?? 'standard',
        warnings: sheet.warnings
      },
      items,
      unmatchedSheetRows,
      summary,
      priceDeduction: priceDeductionCents / 100,
      warnings
    }

    const cached: CachedPreview = {
      managerId: input.managerId,
      createdAt: Date.now(),
      defaultCategoryId: (input.defaultCategoryId || '').trim(),
      priceDeductionCents,
      items
    }
    await getCacheService().set(previewCacheKey(input.managerId, batchToken), cached, PREVIEW_TTL_SECONDS)
    logger.info('[AI 工作台] 预览生成完成', {
      managerId: input.managerId,
      batchToken,
      docs: input.docs.length,
      sheetRows: sheet.rows.length,
      summary
    })
    return result
  }

  async commit(input: CommitInput): Promise<CommitResult> {
    const cache = getCacheService()
    const key = previewCacheKey(input.managerId, input.batchToken)
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throwBadRequest('请选择要执行的行')
    }

    const results: CommitRowResult[] = []
    let claimed = false
    let deductionCount = 0
    let deductionCents = 0

    // 同一经理的提交串行执行；锁内重新读取并立即删除预览（认领一次），
    // 避免并发/重复点击导致同一批次重复建品或重复改价。
    await withRedisLock(
      `aiworkbench:commit:${input.managerId}`,
      async () => {
        const cached = await cache.get<CachedPreview>(key)
        if (!cached || cached.managerId !== input.managerId) return

        // 批量建品配额整体预检：放单者「已有品数 + 本次 create 行数」超限时整体拒绝，
        // 不执行任何一行，也不消耗预览缓存（用户减少行数后可重新提交）。
        // 否则会「第 1 行成功占掉名额、其余全 FAIL_WRITE」，且草稿已进入上架审核。
        const previewByKey = new Map(cached.items.map((item) => [item.itemKey, item]))
        const plannedCreates = input.items.filter(
          (row) => row.execute !== false && previewByKey.get(row.itemKey)?.action === 'create'
        ).length
        await assertPublisherProductQuota(input.managerId, plannedCreates)

        await cache.delete(key)
        claimed = true

        const itemMap = previewByKey
        // 提交时未指定分类则沿用识别时的默认分类
        const effectiveInput: CommitInput = {
          ...input,
          defaultCategoryId: (input.defaultCategoryId || cached.defaultCategoryId || '').trim()
        }

        for (const row of input.items) {
          const preview = itemMap.get(row.itemKey)
          if (!preview) {
            results.push({
              itemKey: row.itemKey,
              orderNo: '',
              action: 'manual',
              code: 'FAIL_ITEM_NOT_FOUND',
              message: '预览中不存在该行，请重新识别',
              productId: null
            })
            continue
          }
          results.push(await this.executeRow(preview, row, effectiveInput))
        }

        // 仅统计真正写入了价格的行，避免把跳过/换资料也算作扣减
        if (cached.priceDeductionCents > 0) {
          deductionCents = cached.priceDeductionCents
          for (const result of results) {
            if (!['OK_CREATED', 'OK_PRICE_UPDATED', 'OK_PRICE_FILE_UPDATED'].includes(result.code)) continue
            const preview = itemMap.get(result.itemKey)
            if (preview && preview.sheetPrice !== null) deductionCount += 1
          }
        }
      },
      { ttlSeconds: 120 }
    )

    // 锁内已认领并删除预览；未认领说明批次已执行过或已过期
    if (!claimed) {
      throwBadRequest('预览已过期，请重新识别')
    }

    const summary = {
      success: results.filter((item) => item.code.startsWith('OK_')).length,
      skipped: results.filter((item) => item.code.startsWith('SKIP_')).length,
      failed: results.filter((item) => item.code.startsWith('FAIL_')).length,
      manual: results.filter((item) => item.code.startsWith('MANUAL_')).length
    }
    const deduction = { count: deductionCount, amount: deductionCents / 100 }
    if (deductionCount > 0) {
      logger.info(`[AI 工作台] 已对 ${deductionCount} 个产品统一扣减 ${deduction.amount} 元`)
    }
    logger.info('[AI 工作台] 提交完成', {
      managerId: input.managerId,
      batchToken: input.batchToken,
      summary,
      deduction
    })
    return { results, summary, deduction }
  }

  private async executeRow(
    preview: AiPreviewItem,
    row: CommitItemInput,
    input: CommitInput
  ): Promise<CommitRowResult> {
    const base = {
      itemKey: preview.itemKey,
      orderNo: preview.orderNo,
      action: preview.action,
      productId: preview.productId
    }

    if (row.execute === false) {
      return { ...base, code: 'SKIP_USER', message: '已取消执行' }
    }
    if (preview.action === 'skip' || preview.action === 'manual') {
      return {
        ...base,
        code: (preview.code ?? 'SKIP_NOCHANGE') as CommitResultCode,
        message: preview.reasons.join('；') || '未执行'
      }
    }

    const title = String(row.title ?? preview.title).trim()
    const optionLabel = String(row.optionLabel ?? preview.optionLabel).trim()
    const link = normalizeLink(row.redirectUrl ?? preview.link)
    // 小程序码图片由服务端在识别阶段落盘，客户端不可伪造，提交时沿用缓存值
    const scanImageUrl = String(preview.scanImageUrl ?? '').trim()
    const description = sanitizeRichText(String(row.description ?? preview.description))
    const parsedPrice = normalizePriceInput(row.price ?? preview.price)
    // 无编号渠道一行可挂多份资料：选项在预览阶段已算好（服务端缓存，客户端不可伪造），提交时直接沿用
    const options = preview.businessKey ? preview.options : undefined
    // 自动匹配到的分类；为空表示不改写（库内已有分类或未匹配到）
    const categoryId = preview.categoryId || ''

    if (!parsedPrice.ok) {
      return { ...base, code: 'FAIL_PRICE_INVALID', message: '价格需在 0-10000 之间且最多两位小数' }
    }

    try {
      if (preview.action === 'create') {
        return await this.createProduct(
          { title, price: parsedPrice.value, optionLabel, link, scanImageUrl, description, options, categoryId },
          input,
          base
        )
      }
      if (preview.action === 'offline') {
        return await this.offlineProduct(preview, input, base)
      }
      return await this.updateProduct(
        preview,
        { title, price: parsedPrice.value, optionLabel, link, scanImageUrl, description, options, categoryId },
        input,
        base
      )
    } catch (error) {
      logger.error('[AI 工作台] 行执行失败', {
        managerId: input.managerId,
        itemKey: preview.itemKey,
        error: getErrorMessage(error)
      })
      const code = (error as { code?: unknown }).code
      if (code === 409 && isPublisherQuotaError(error)) {
        // 未预检到的路径（如并发下另一个批次刚占掉名额）也要给可读结果，而不是「写入失败」
        return { ...base, code: 'FAIL_QUOTA_EXCEEDED', message: getErrorMessage(error) }
      }
      if (code === 409) {
        return { ...base, code: 'FAIL_TITLE_EXISTS', message: '产品标题已存在，请修改标题后重试' }
      }
      if (code === 403) {
        return { ...base, code: 'FAIL_FORBIDDEN', message: '无权操作该产品' }
      }
      if (code === 404) {
        return { ...base, code: 'FAIL_NOT_FOUND', message: '产品不存在' }
      }
      return { ...base, code: 'FAIL_WRITE', message: getErrorMessage(error, '写入失败') }
    }
  }

  private async createProduct(
    data: {
      title: string
      price: number | null
      optionLabel: string
      link: string
      /** 小程序码图片地址（没有外链时作为做单入口） */
      scanImageUrl?: string
      description: string
      options?: ProductOption[]
      categoryId?: string
    },
    input: CommitInput,
    base: { itemKey: string; orderNo: string; action: AiWorkbenchAction; productId: string | null }
  ): Promise<CommitRowResult> {
    if (!data.title) {
      return { ...base, code: 'FAIL_TITLE_INVALID', message: '产品标题不能为空' }
    }
    if (data.price === null) {
      return { ...base, code: 'FAIL_PRICE_INVALID', message: '缺少有效推广费' }
    }

    const options: ProductOption[] =
      data.options && data.options.length > 0
        ? data.options.map((option) => ({ ...option }))
        : [
            {
              label: data.optionLabel,
              ...(data.link ? { redirectUrl: data.link } : {}),
              ...(data.scanImageUrl ? { scanImageUrl: data.scanImageUrl } : {})
            }
          ]
    // 封面：批量导入没有「上传封面」这一步（经理端由前端按分类自动生成），
    // 不补就会把空 coverImage 写进库，产品列表 / 产品大厅卡片只剩破图占位
    const coverSeed = await resolveCoverSeed(data.categoryId || input.defaultCategoryId, data.title)
    const coverImage = await saveAutoCoverImage(coverSeed)

    const created: Product = await productService.createProduct(
      {
        title: data.title,
        description: data.description,
        price: data.price,
        status: 'draft',
        managerId: input.managerId,
        stock: -1,
        options,
        ...(coverImage ? { coverImage: coverImage.url } : {}),
        // 自动匹配到的分类优先，其次沿用经理在页面上选的默认分类
        ...(data.categoryId || input.defaultCategoryId
          ? { categoryId: data.categoryId || input.defaultCategoryId }
          : {})
      },
      'manager'
    )

    await logAdminOperation(input.req, {
      operationType: 'create',
      targetType: 'product',
      targetId: created.id,
      targetName: created.title,
      detail: buildAuditDetail({
        summary: 'AI 工作台新建产品草稿',
        meta: { orderNo: base.orderNo, batchToken: input.batchToken, source: 'ai-workbench' },
        changes: [
          { field: 'price', label: '推广费', to: data.price },
          { field: 'status', label: '状态', to: 'draft' },
          { field: 'optionLabel', label: '资料选项', to: data.optionLabel },
          { field: 'redirectUrl', label: '资料链接', to: data.link || '-' }
        ]
      })
    })

    // 草稿一律进入管理后台「上架审核」：复用既有工单链路，不另建第二套审核
    let reviewSubmitted = false
    try {
      await productListingRequestService.submitForProduct({
        productId: created.id,
        productTitle: created.title,
        managerId: input.managerId,
        requestNote: base.orderNo ? `AI 工作台生成草稿，编号 ${base.orderNo}` : 'AI 工作台生成草稿',
        source: 'ai_workbench'
      })
      reviewSubmitted = true
    } catch (error) {
      // 产品已建成功，工单失败不回滚；提示经理联系管理员补审，避免静默丢审核
      logger.error('[AI 工作台] 提交上架审核失败', {
        productId: created.id,
        error: getErrorMessage(error)
      })
    }

    return {
      ...base,
      action: 'create',
      code: 'OK_CREATED',
      message: reviewSubmitted
        ? `已创建草稿「${created.title}」，已提交上架审核`
        : `已创建草稿「${created.title}」，但提交上架审核失败，请联系管理员`,
      productId: created.id
    }
  }

  private async offlineProduct(
    preview: AiPreviewItem,
    input: CommitInput,
    base: { itemKey: string; orderNo: string; action: AiWorkbenchAction; productId: string | null }
  ): Promise<CommitRowResult> {
    if (!preview.productId) {
      return { ...base, code: 'FAIL_NOT_FOUND', message: '产品不存在' }
    }
    const current = await readProduct(preview.productId)
    if (!current) return { ...base, code: 'FAIL_NOT_FOUND', message: '产品不存在' }
    if (current.managerId && current.managerId !== input.managerId) {
      return { ...base, code: 'FAIL_FORBIDDEN', message: '无权操作该产品' }
    }
    if (String(current.status) === 'admin_offline') {
      return { ...base, code: 'MANUAL_ADMIN_OFFLINE', message: '产品已被管理员下架，经理无权修改' }
    }
    if (String(current.status) === 'published') {
      await productService.updateProduct(
        current.id,
        input.managerId,
        {
          status: 'offline',
          offlineReason: '价格表标记停单（AI 工作台）',
          offlineAt: new Date().toISOString()
        },
        'manager'
      )

      await logAdminOperation(input.req, {
        operationType: 'offline',
        targetType: 'product',
        targetId: current.id,
        targetName: current.title,
        reason: '价格表标记停单',
        detail: buildAuditDetail({
          summary: 'AI 工作台停单下架',
          meta: { orderNo: base.orderNo, batchToken: input.batchToken, source: 'ai-workbench' },
          changes: [{ field: 'status', label: '状态', from: 'published', to: 'offline' }]
        })
      })

      return { ...base, action: 'offline', code: 'OK_OFFLINE', message: `已下架「${current.title}」` }
    }
    if (String(current.status) === 'offline') {
      // 停单备注点名的产品可能昨天已下架：结果一致，按已执行返回，避免经理误以为漏处理
      return {
        ...base,
        action: 'offline',
        code: 'OK_OFFLINE',
        message: `「${current.title}」已是下架状态，无需重复下架`
      }
    }
    return { ...base, code: 'SKIP_ALREADY_OFFLINE', message: '产品当前非上架状态，无需下架' }
  }

  private async updateProduct(
    preview: AiPreviewItem,
    data: {
      title: string
      price: number | null
      optionLabel: string
      link: string
      /** 小程序码图片地址（没有外链时作为做单入口） */
      scanImageUrl?: string
      description: string
      options?: ProductOption[]
      categoryId?: string
    },
    input: CommitInput,
    base: { itemKey: string; orderNo: string; action: AiWorkbenchAction; productId: string | null }
  ): Promise<CommitRowResult> {
    if (!preview.productId) {
      return { ...base, code: 'FAIL_NOT_FOUND', message: '产品不存在' }
    }
    const current = await readProduct(preview.productId)
    if (!current) return { ...base, code: 'FAIL_NOT_FOUND', message: '产品不存在' }
    if (current.managerId && current.managerId !== input.managerId) {
      return { ...base, code: 'FAIL_FORBIDDEN', message: '无权操作该产品' }
    }
    const status = String(current.status ?? '')
    if (status === 'admin_offline') {
      return { ...base, code: 'MANUAL_ADMIN_OFFLINE', message: '产品已被管理员下架，经理无权修改' }
    }
    // 「重新上架」的意图就是让产品回到上架态，已经是上架态时直接算完成，不要求二次确认
    if (preview.action === 'republish' && status === 'published') {
      return { ...base, code: 'OK_REPUBLISHED', message: '产品已是上架状态，无需重复上架' }
    }
    if (status === 'published' && !input.confirmPublishedChanges) {
      return {
        ...base,
        code: 'FAIL_CONFIRM_REQUIRED',
        message: '产品已上架，请确认变更后再提交'
      }
    }

    const nextPrice = data.price
    if (nextPrice === null) {
      return { ...base, code: 'FAIL_PRICE_INVALID', message: '缺少有效推广费' }
    }

    const nextOptions =
      data.options && data.options.length > 0
        ? data.options.map((option) => ({ ...option }))
        : planOptions(current.options, data.optionLabel, data.link, data.scanImageUrl)
    const priceChanged = Math.abs(Number(current.price ?? 0) - nextPrice) > 1e-6
    const optionsChanged = !optionsEqual(current.options, nextOptions)
    // 仅在「换文件」语义下更新描述：纯改价不覆盖经理手工维护的描述
    const descriptionEligible = preview.action === 'update_file' || preview.action === 'update_price_file'
    const descriptionChanged =
      descriptionEligible && data.description !== '' && data.description !== String(current.description ?? '')

    // 下架产品的本次更新（换子产品/改价）按业务约定恢复上架；
    // 管理员下架已在上方转人工，草稿仍走上架审核，均不会走到这里。
    const republish = status === 'offline'

    if (!priceChanged && !optionsChanged && !descriptionChanged && !republish) {
      return { ...base, code: 'SKIP_NOCHANGE', message: '价格与资料文件均无变化' }
    }
    // 价格/资料都没变、只是把经理自己下架的产品重新上架（描述差异不算「有变化」）
    const republishOnly = republish && !priceChanged && !optionsChanged

    const writeResult = await productService.updateProduct(
      current.id,
      input.managerId,
      {
        ...(priceChanged ? { price: nextPrice } : {}),
        ...(descriptionChanged ? { description: data.description } : {}),
        ...(optionsChanged ? { options: nextOptions } : {}),
        // 库内原本没有分类时补写自动匹配结果；已有分类不覆盖
        ...(data.categoryId && !current.categoryId ? { categoryId: data.categoryId } : {}),
        ...(republish ? { status: 'published', offlineReason: '', offlineAt: null } : {})
      },
      'manager'
    )

    const changes: Array<{ field: string; label?: string; from?: string | number | null; to?: string | number | null }> = []
    if (republish) {
      changes.push({ field: 'status', label: '状态', from: 'offline', to: 'published' })
    }
    if (priceChanged) {
      changes.push({ field: 'price', label: '推广费', from: Number(current.price ?? 0), to: nextPrice })
    }
    if (optionsChanged) {
      const before = (current.options ?? []).map((option) => `${option.label}|${option.redirectUrl ?? ''}`).join(', ')
      const after = nextOptions.map((option) => `${option.label}|${option.redirectUrl ?? ''}`).join(', ')
      changes.push({ field: 'options', label: '资料选项', from: before, to: after })
    }
    if (descriptionChanged) {
      changes.push({ field: 'description', label: '产品描述', from: '（原描述）', to: '（AI 工作台更新）' })
    }

    await logAdminOperation(input.req, {
      operationType: 'update',
      targetType: 'product',
      targetId: current.id,
      targetName: current.title,
      detail: buildAuditDetail({
        summary: republishOnly
          ? 'AI 工作台重新上架产品'
          : republish
            ? 'AI 工作台更新产品并重新上架'
            : `AI 工作台更新产品（${status || 'unknown'}）`,
        meta: { orderNo: base.orderNo, batchToken: input.batchToken, source: 'ai-workbench', status, republish: republish ? 'true' : 'false' },
        changes
      })
    })

    const priceTrend = nextPrice > Number(current.price ?? 0) ? '涨价' : '降价'
    const code: CommitResultCode = priceChanged && optionsChanged
      ? 'OK_PRICE_FILE_UPDATED'
      : priceChanged
        ? 'OK_PRICE_UPDATED'
        : republishOnly
          ? 'OK_REPUBLISHED'
          : optionsChanged || descriptionChanged
            ? 'OK_FILE_REPLACED'
            : 'OK_REPUBLISHED'
    const republishSuffix = republish ? '，已重新上架' : ''
    const message = republishOnly
      ? '价格与资料未变化，已重新上架'
      : priceChanged && optionsChanged
        ? `已更新价格与资料（${Number(current.price ?? 0)} → ${nextPrice}，${priceTrend}）${republishSuffix}`
        : priceChanged
          ? `已更新价格（${Number(current.price ?? 0)} → ${nextPrice}，${priceTrend}）${republishSuffix}`
          : `已替换资料文件${republishSuffix}`
    // 同链接冲突提示（已自动下架低价二手单）由产品服务统一产出，这里原样透出
    const linkConflictNotice = (writeResult as (Product & { linkConflictNotice?: string }) | null)?.linkConflictNotice
    return { ...base, code, message: linkConflictNotice ? `${message}；${linkConflictNotice}` : message }
  }
}

export const aiWorkbenchService = new AiWorkbenchService()
