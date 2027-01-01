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
import type { ProductUpdateData } from './ProductService.js'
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
import type { MatchDicts } from '../utils/aiWorkbench/match.js'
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

/** 价格表解析结果与来源（文本粘贴 / 客户端 OCR / 服务端阿里云 OCR） */
interface SheetResolution {
  sheet: SheetParseResult
  sheetSource: 'client' | 'aliyun' | 'text' | 'none'
}

/**
 * 解析价格表：文本粘贴优先，其次客户端本地识别结果，最后才走服务端阿里云识别。
 * 云端未配置时抛 503，前端据此回退本地识别后带 sheetOcr 重试。
 */
async function resolveSheet(input: AnalyzeInput, warnings: string[]): Promise<SheetResolution> {
  if (input.sheetText) {
    // 文本价格表（粘贴 markdown/CSV 或上传 .md/.txt/.csv）：不经过 OCR，直接按 tagged 语义解析
    return { sheet: parseSheetText(input.sheetText), sheetSource: 'text' }
  }
  if (input.sheetOcr) {
    return { sheet: parsePriceSheet(input.sheetOcr), sheetSource: 'client' }
  }
  if (!input.sheetImage) {
    return { sheet: { headerFound: false, rows: [], notes: [], warnings: [] }, sheetSource: 'none' }
  }
  if (!isAliyunOcrConfigured()) {
    // 503 + reason：前端据此回退本地 tesseract 识别后带 priceSheetOcr 重试
    throw new AppError('OCR 服务未配置，请使用本地识别', 503, 503)
  }
  const ocr = await recognizeSheetWords(input.sheetImage)
  const sheet = parsePriceSheet({ width: ocr.width, height: ocr.height, words: ocr.words })
  if (ocr.mode === 'block') warnings.push('云端识别未返回表格结构，列对齐可能不准，请核对预览')
  return { sheet, sheetSource: ocr.mode === 'none' ? 'none' : 'aliyun' }
}

/** 库内产品索引：编号/标题/产品名/业务键 → 库内产品，外加标题全局查重集合 */
interface LibraryIndex {
  /** 本渠道经理名下的库内产品（下架行按备注点名时用） */
  entries: LibraryEntry[]
  /** 全部标题原文（含其它渠道经理），用于撞名判断 */
  titleSet: Set<string>
  /** 归一化后的全部标题（含其它渠道经理），用于无编号渠道的标题分配 */
  globalTitleSet: Set<string>
  /** 本渠道经理自己的标题 → 库内产品（同名即同一产品，不改名） */
  ownTitleIndex: Map<string, LibraryEntry>
  byOrderNo: Map<string, LibraryEntry>
  byTitle: Map<string, LibraryEntry>
  byProductKey: Map<string, LibraryEntry[]>
  byBusinessKey: Map<string, LibraryEntry>
  /** 无编号渠道的词典：只取本轮价格表出现过的写法，避免与编号渠道串味 */
  matchDicts: MatchDicts
}

/** 建索引（纯函数，便于单测）：同编号只认本经理，标题查重必须全局 */
function buildMatchIndexes(rows: LibraryRow[], managerId: string, sheet: SheetParseResult): LibraryIndex {
  const index: LibraryIndex = {
    entries: [],
    titleSet: new Set<string>(),
    globalTitleSet: new Set<string>(),
    ownTitleIndex: new Map<string, LibraryEntry>(),
    byOrderNo: new Map<string, LibraryEntry>(),
    byTitle: new Map<string, LibraryEntry>(),
    byProductKey: new Map<string, LibraryEntry[]>(),
    byBusinessKey: new Map<string, LibraryEntry>(),
    matchDicts: buildMatchDicts(sheet.rows)
  }
  // 标题占用是全局的（products.title 全局唯一），必须先于「只认本经理」的过滤统计
  for (const row of rows) {
    const rawTitle = String(row.title ?? '').trim()
    index.titleSet.add(rawTitle)
    const normalizedTitle = normalizeTitleText(rawTitle)
    if (normalizedTitle) index.globalTitleSet.add(normalizedTitle)
  }
  // 同编号匹配只认本经理的产品，标题查重则是全局（products.title 全局唯一）
  for (const row of rows) {
    if (row.managerId !== managerId) continue
    indexLibraryEntry(index, row)
  }
  return index
}

/** 单个库内产品入库：标题 / 产品名 / 编号 / 业务键四条索引 */
function indexLibraryEntry(index: LibraryIndex, row: LibraryRow): void {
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
  index.entries.push(entry)
  index.byTitle.set(normalizeTitleText(entry.title), entry)
  // 本经理的同名产品：无编号渠道命中标题即视为同一产品
  const normalizedTitle = normalizeTitleText(String(row.title ?? '').trim())
  if (normalizedTitle) index.ownTitleIndex.set(normalizedTitle, entry)
  const productKey = optionMatchKey(entry.title)
  if (productKey) {
    const list = index.byProductKey.get(productKey) ?? []
    list.push(entry)
    index.byProductKey.set(productKey, list)
  }
  // 新标题不含编号，编号落在选项标签（产品名-编号）上，两处都要索引才能续接下一批资料
  const orderNoCandidates = [row.title ?? '', ...entry.options.map((option) => option.label)]
  for (const candidate of orderNoCandidates) {
    const candidateOrderNo = parseDocxTitle(candidate).orderNo
    // 同编号多产品时取第一个（同一经理下标题唯一，正常只可能有一个）
    if (candidateOrderNo && !index.byOrderNo.has(candidateOrderNo) && titleHasOrderNo(candidate, candidateOrderNo)) {
      index.byOrderNo.set(candidateOrderNo, entry)
    }
  }
  // 无编号渠道业务键：只收「自身标题/选项也没有编号」的产品，
  // 这样老渠道带有编号的产品永远不会被新键命中，两边互不干扰。
  if (orderNoCandidates.some((candidate) => parseDocxTitle(candidate).orderNo)) return
  for (const candidate of orderNoCandidates) {
    const businessKey = businessKeyOfText(candidate, index.matchDicts)
    if (businessKey && !index.byBusinessKey.has(businessKey)) {
      index.byBusinessKey.set(businessKey, entry)
    }
  }
}

/** 读取产品库并建好匹配索引 */
async function loadLibraryIndex(managerId: string, sheet: SheetParseResult): Promise<LibraryIndex> {
  return buildMatchIndexes(await loadLibrary(), managerId, sheet)
}

/**
 * 定位库内产品：编号 → 标题 → 产品名唯一命中。
 * 历史产品标题/选项里可能没有编号（手工创建），只按编号匹配会误判成新建并撞标题。
 */
function resolveLibrary(index: LibraryIndex, parsed: DocxTitleParts): LibraryEntry | null {
  if (parsed.orderNo) {
    const byOrderNo = index.byOrderNo.get(parsed.orderNo)
    if (byOrderNo) return byOrderNo
  }
  const byTitle = index.byTitle.get(normalizeTitleText(parsed.title))
  if (byTitle) return byTitle
  const key = optionMatchKey(parsed.title)
  const sameName = key ? index.byProductKey.get(key) ?? [] : []
  return sameName.length === 1 ? sameName[0] : null
}

/** 解析出的资料正文（.docx 段落 + 做单链接 + 二维码 + 各类提示） */
interface DocxContent {
  paragraphs: string[]
  link: string
  linkHints: string[]
  warnings: string[]
  qrEntries: DocxQrEntry[]
}

/**
 * 读取资料正文：.docx 直接解析；旧版 .doc（含 RTF/HTML 伪 .doc）先转 .docx 再解析，
 * 转换保留内嵌图片，二维码识别链路不变。
 */
async function readDocxContent(doc: AnalyzeDocInput): Promise<DocxContent> {
  const word = await readWordContent(doc.buffer)
  if (word.convertedFromDoc) {
    logger.info('[AI 工作台] 旧版 Word 已转换为 .docx 后解析', {
      fileName: doc.fileName,
      format: word.format
    })
  }
  return {
    paragraphs: word.paragraphs,
    link: word.link,
    linkHints: word.linkHints,
    warnings: word.warnings,
    qrEntries: word.qrEntries
  }
}

/** 资料解析失败时的转人工结果码（转换组件缺失与转换失败要分开提示） */
function docFailureCode(error: unknown): ManualCode {
  if (!(error instanceof DocConvertError)) return 'MANUAL_DOCX_INVALID'
  return error.code === 'UNAVAILABLE' ? 'MANUAL_DOC_CONVERT_UNAVAILABLE' : 'MANUAL_DOC_CONVERT_FAILED'
}

/** 资料解析失败 → 该文件单独转人工，不影响同批其它资料 */
function buildDocParseFailureItem(parsed: DocxTitleParts, fileName: string, error: unknown): AiPreviewItem {
  return {
    itemKey: parsed.orderNo || `doc:${parsed.baseName}`,
    orderNo: parsed.orderNo,
    categoryId: '',
    categoryName: '',
    categoryReason: '',
    productName: parsed.productName,
    docxFileName: fileName,
    optionLabel: parsed.optionLabel,
    title: parsed.title,
    titleSource: 'parsed',
    action: 'manual',
    code: docFailureCode(error),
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
  }
}

/**
 * 多码资料：把「开户小程序码」原图落盘，作为选项的 scanImageUrl（做单提交后展示）。
 * 单码资料 qrEntries 只有 1 个，下面的分支全部跳过，行为与旧版一致。
 * 已经解出做单链接的资料不落扫码图：外链才是入口，避免用户做单后被引导去扫另一个码。
 */
async function attachScanImage(
  doc: AnalyzeDocInput,
  docx: DocxContent
): Promise<{ scanImageUrl: string; scanImageUrlByMedia: Map<string, string> }> {
  const scanImageUrlByMedia = new Map<string, string>()
  const scanEntry = docx.link ? undefined : pickMiniProgramEntry(docx.qrEntries)
  if (!scanEntry) return { scanImageUrl: '', scanImageUrlByMedia }
  const media = await readDocxMedia(doc.buffer, scanEntry.mediaName)
  const saved = media ? await saveDocQrcodeImage(media) : null
  if (!saved) {
    docx.warnings.push('小程序码图片保存失败，做单后无法展示扫码图，请人工补充做单链接')
    return { scanImageUrl: '', scanImageUrlByMedia }
  }
  scanImageUrlByMedia.set(scanEntry.mediaName, saved.url)
  return { scanImageUrl: saved.url, scanImageUrlByMedia }
}

/** 价格表侧的判定结果：整表不可用时的统一转人工原因 */
interface SheetContext {
  sheet: SheetParseResult
  /** 一行都没解析出来，或解析出来的行全被判不可靠且整表置信度偏低 */
  unreadable: boolean
  failReason: string
}

/** 无编号渠道的聚合状态（一个价格单行 → 一个产品，多份资料 → 多个选项） */
interface PositionalState {
  groups: Map<string, PositionalGroup>
  unmatched: PositionalUnmatchedDoc[]
}

/** 无编号渠道（positional=无表头六列 / tagged=项目名称·交单格式·备注版式）：编号不从文件名取 */
function isPositionalDoc(sheet: SheetParseResult, parsed: DocxTitleParts): boolean {
  if (parsed.orderNo) return false
  return sheet.format === 'positional' || sheet.format === 'tagged'
}

/**
 * 无编号渠道：把一份资料挂到价格单行。
 * 挂不上（含人工指定失效）或该行识别不可靠时，一律进 unmatched 转人工，绝不硬写。
 */
function collectPositionalDoc(
  doc: AnalyzeDocInput,
  parsed: DocxTitleParts,
  docx: DocxContent,
  scanImageUrl: string,
  sheetCtx: SheetContext,
  override: number | undefined,
  state: PositionalState
): void {
  // 本批次人工指定优先：经理在预览里点「指定为…」后重跑，直接采用该行
  const match =
    typeof override === 'number' && override >= 0 && override < sheetCtx.sheet.rows.length
      ? null
      : matchDocToRow(
          [parsed.productName, parsed.baseName, ...docx.paragraphs.slice(0, 2)].join(' '),
          sheetCtx.sheet.rows,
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
    state.unmatched.push({
      ...entry,
      reason: match?.reason ?? '未能匹配到价格单行',
      ambiguous: match?.ambiguous ?? false,
      nearMisses: match?.nearMisses,
      // 整张价格表没解析出任何行、且 OCR 质量过低：给明确原因，避免经理以为是自己传错资料
      ...(sheetCtx.unreadable ? { code: 'MANUAL_OCR_LOW_QUALITY' as ManualCode, reason: sheetCtx.failReason } : {})
    })
    return
  }
  const row = sheetCtx.sheet.rows[matchedIndex]
  if (row.unreliable) {
    // 宁可不出行也不写错：名称/单价不可靠的行一律转人工，不带入产品
    state.unmatched.push({
      ...entry,
      ambiguous: false,
      code: 'MANUAL_OCR_ROW_UNRELIABLE',
      reason: `价格表中「${row.rawName || row.productName}」识别不可靠：${row.unreliableReason ?? '请人工核对'}`
    })
    return
  }
  const businessKey = row.businessKey || positionalBusinessKey(row)
  const group = state.groups.get(businessKey) ?? { businessKey, row, docs: [] }
  group.docs.push(entry)
  state.groups.set(businessKey, group)
}

/** analyze 期间跨阶段共享的上下文（阶段之间只通过它传递，避免十几个参数来回穿） */
interface AnalyzeContext {
  input: AnalyzeInput
  sheet: SheetParseResult
  sheetSource: 'client' | 'aliyun' | 'text' | 'none'
  index: LibraryIndex
  categories: CategoryRow[]
  priceDeductionCents: number
  sheetUnreadable: boolean
  sheetFailReason: string
  /** 批次级提醒（解析失败/编号缺失/链接缺失…），按解析顺序追加 */
  warnings: string[]
  docOrderNos: Set<string>
  positionalGroups: Map<string, PositionalGroup>
  positionalUnmatched: PositionalUnmatchedDoc[]
}

/** 编号渠道的行级提醒：编号缺失 / 编号不在价格表 / 做单入口缺失 */
function pushDocWarnings(
  warnings: string[],
  parsed: DocxTitleParts,
  fileName: string,
  sheetRow: SheetRow | null,
  sheetRowCount: number,
  docx: DocxContent,
  scanImageUrl: string
): void {
  if (!parsed.orderNo) {
    warnings.push(`${fileName} 未能解析出订单编号，已转人工`)
  } else if (!sheetRow && sheetRowCount > 0) {
    warnings.push(`${fileName} 的编号 ${parsed.orderNo} 未出现在价格表中`)
  }
  if (!docx.link && !scanImageUrl) {
    warnings.push(`${fileName} 未识别到二维码链接，资料链接需人工补充`)
  }
}

/**
 * 编号渠道的决策：先按三方信号矩阵定动作，再把「整表不可用」的误报改正过来。
 * 整张价格表没解析出任何行、且截图识别质量过低时，把「价格表无此编号」换成明确原因，
 * 否则经理会以为是价格表真的缺这条产品，而不是截图看不清。
 */
function decideNumberedItem(
  ctx: AnalyzeContext,
  parsed: DocxTitleParts,
  docx: DocxContent,
  sheetRow: SheetRow | null,
  noteTypes: SheetNoteType[],
  library: LibraryEntry | null
): ReturnType<typeof decideItem> {
  let decision = decideItem({
    baseName: parsed.baseName,
    parsedTitle: parsed.title,
    orderNo: parsed.orderNo,
    productName: parsed.productName,
    link: docx.link,
    sheetRow,
    noteTypes,
    library,
    titleTaken: !library && ctx.index.titleSet.has(parsed.title),
    priceDeductionCents: ctx.priceDeductionCents
  })
  if (ctx.sheetUnreadable && decision.code === 'MANUAL_NO_SHEET_ROW') {
    decision = { ...decision, code: 'MANUAL_OCR_LOW_QUALITY', reasons: [ctx.sheetFailReason] }
  }
  if (decision.code === 'MANUAL_PRICE_DEDUCTION_INVALID') {
    logger.warn(`[AI 工作台] ${decision.reasons.join('；')}`, {
      managerId: ctx.input.managerId,
      orderNo: parsed.orderNo,
      sheetPrice: sheetRow?.price ?? null,
      priceDeductionCents: ctx.priceDeductionCents
    })
  }
  return decision
}

/** 分类字段：库内已有分类一律不覆盖，否则采用本次自动匹配结果 */
function categoryFieldsOf(
  library: LibraryEntry | null,
  category: CategoryMatch | null
): { categoryId: string; categoryName: string; categoryReason: string } {
  if (library?.categoryId) {
    return {
      categoryId: '',
      categoryName: library.categoryName || '库内分类',
      categoryReason: '库内已有分类，本次不覆盖'
    }
  }
  return {
    categoryId: category?.categoryId ?? '',
    categoryName: category?.categoryName ?? '',
    categoryReason: category?.reason ?? '未读取到产品分类，本次不写入'
  }
}

/** 编号渠道：定位价格表行与命中的备注类型（只有编号渠道才有这两项） */
function resolveSheetRowAndNotes(
  ctx: AnalyzeContext,
  parsed: DocxTitleParts
): { sheetRow: SheetRow | null; noteTypes: SheetNoteType[] } {
  const sheetRow = parsed.orderNo
    ? ctx.sheet.rows.find((row) => row.orderNo === parsed.orderNo) ?? null
    : null
  const notes = parsed.orderNo
    ? ctx.sheet.notes.filter((note) => note.orderNos.includes(parsed.orderNo))
    : []
  return {
    sheetRow,
    noteTypes: parsed.orderNo ? Array.from(new Set(notes.map((note) => note.type))) : []
  }
}

/** 编号渠道的选项：库内已有选项按原结构续接，否则按资料名/链接/扫码图生成单选项 */
function buildNumberedOptions(
  library: LibraryEntry | null,
  parsed: DocxTitleParts,
  docx: DocxContent,
  scanImageUrl: string
): ProductOption[] {
  if (library) return planOptions(library.options, parsed.optionLabel, docx.link, scanImageUrl)
  return [
    {
      label: parsed.optionLabel,
      ...(docx.link ? { redirectUrl: docx.link } : {}),
      ...(scanImageUrl ? { scanImageUrl } : {})
    }
  ]
}

/** 编号渠道：一份资料的完整预览行（决策 → 描述/选项/分类 → 行级提醒） */
function buildNumberedDocItem(
  ctx: AnalyzeContext,
  doc: AnalyzeDocInput,
  parsed: DocxTitleParts,
  docx: DocxContent,
  scan: { scanImageUrl: string; scanImageUrlByMedia: Map<string, string> },
  usedKeys: Set<string>,
  itemCount: number
): AiPreviewItem {
  const { sheetRow, noteTypes } = resolveSheetRowAndNotes(ctx, parsed)
  const library = resolveLibrary(ctx.index, parsed)
  const decision = decideNumberedItem(ctx, parsed, docx, sheetRow, noteTypes, library)

  const title = decision.finalTitle || parsed.title
  const docDescriptionLinks = toDescriptionLinks(docx.qrEntries)
  const linkItems = toLinkItems(docx.qrEntries, scan.scanImageUrlByMedia)
  const description = composeDescription({
    requirement: sheetRow?.requirement,
    settlement: sheetRow?.settlement,
    paragraphs: docx.paragraphs,
    // docx 正文里的标题段落是文件名原文，用 baseName 才能正确剔除
    title: parsed.baseName,
    ...(docDescriptionLinks ? { links: docDescriptionLinks } : {})
  })
  const options = buildNumberedOptions(library, parsed, docx, scan.scanImageUrl)

  // 分类：库内已有分类则保持不动（不改写经理手工维护的分类）；否则按关键词自动匹配
  const category = resolveCategory(
    [
      { source: '价格单订单名称', text: sheetRow?.productName ?? '', weight: 3 },
      { source: '价格单要求列', text: sheetRow?.requirement ?? '', weight: 2 },
      { source: '产品名', text: parsed.productName, weight: 2 },
      { source: '资料正文', text: docx.paragraphs.slice(0, 2).join(' '), weight: 1 }
    ],
    ctx.categories
  )
  const guardedDecision = guardCategoryConflict(decision, category)
  const categoryFields = categoryFieldsOf(library, category)

  let itemKey = parsed.orderNo || `doc:${parsed.baseName}`
  if (usedKeys.has(itemKey)) itemKey = `${itemKey}#${itemCount + 1}`
  usedKeys.add(itemKey)

  pushDocWarnings(ctx.warnings, parsed, doc.fileName, sheetRow, ctx.sheet.rows.length, docx, scan.scanImageUrl)

  return {
    itemKey,
    orderNo: parsed.orderNo,
    categoryId: categoryFields.categoryId,
    categoryName: categoryFields.categoryName,
    categoryReason: categoryFields.categoryReason,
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
    scanImageUrl: scan.scanImageUrl,
    description,
    options,
    republish: guardedDecision.republish,
    requiresPublishedConfirm: guardedDecision.requiresPublishedConfirm,
    noteTypes
  }
}

/**
 * 逐份资料匹配成预览行：编号渠道一行一份资料；无编号渠道先把资料挂到价格单行，
 * 循环结束后由 buildPreview 按行合并成产品。
 */
async function matchSheetRows(ctx: AnalyzeContext): Promise<AiPreviewItem[]> {
  const items: AiPreviewItem[] = []
  const usedKeys = new Set<string>()
  const sheetCtx: SheetContext = {
    sheet: ctx.sheet,
    unreadable: ctx.sheetUnreadable,
    failReason: ctx.sheetFailReason
  }
  const state: PositionalState = { groups: ctx.positionalGroups, unmatched: ctx.positionalUnmatched }

  for (const doc of ctx.input.docs) {
    // 微信拖拽常带「(1)」重名后缀，先清掉再解析，避免编号命中而名称对不上
    const cleanedFileName = stripDuplicateSuffix(doc.fileName)
    if (cleanedFileName !== doc.fileName) {
      logger.info(`检测到系统重名后缀，已将文件名 [${doc.fileName}] 清洗为 [${cleanedFileName}]`)
    }
    const parsed: DocxTitleParts = parseDocxTitle(doc.fileName)
    let docx: DocxContent
    try {
      docx = await readDocxContent(doc)
    } catch (error) {
      items.push(buildDocParseFailureItem(parsed, doc.fileName, error))
      ctx.warnings.push(`${doc.fileName} 解析失败：${getErrorMessage(error, '未知错误')}`)
      continue
    }

    if (parsed.orderNo) ctx.docOrderNos.add(parsed.orderNo)

    const scan = await attachScanImage(doc, docx)

    // 无编号渠道：价格单没有编号、文件名也没有编号，改用「券商+户类型+卡种+限定语」挂行
    if (isPositionalDoc(ctx.sheet, parsed)) {
      collectPositionalDoc(
        doc,
        parsed,
        docx,
        scan.scanImageUrl,
        sheetCtx,
        ctx.input.sheetRowOverrides?.[doc.fileName],
        state
      )
      continue
    }

    items.push(buildNumberedDocItem(ctx, doc, parsed, docx, scan, usedKeys, items.length))
  }
  return items
}

/** 价格表里出现过的单价集合（按业务键），用于识别「同一业务键多行单价不一致」 */
function collectKnownPrices(rows: SheetRow[]): Map<string, Set<number>> {
  const knownPriceByKey = new Map<string, Set<number>>()
  for (const row of rows) {
    if (!row.businessKey || row.price === null) continue
    const prices = knownPriceByKey.get(row.businessKey) ?? new Set<number>()
    prices.add(row.price)
    knownPriceByKey.set(row.businessKey, prices)
  }
  return knownPriceByKey
}

/** 无编号渠道的标题归属：本经理同名产品沿用库内标题，否则按全局占用规避重名 */
interface PositionalTitleInfo {
  title: string
  renameNotice: string
  titleExhausted: boolean
}

function resolvePositionalTitle(
  baseTitle: string,
  library: LibraryEntry | null,
  index: LibraryIndex,
  reservedTitles: Set<string>
): PositionalTitleInfo {
  if (library) return { title: library.title, renameNotice: '', titleExhausted: false }
  // products.title 是全局唯一（不带 managerId），所以在提交前就把重名规避算好，
  // 不依赖撞 409 再重试：被其它渠道经理占用时按 ~ ! # 依次换标识符。
  const allocated = allocatePositionalTitle(baseTitle, (candidate) => {
    const key = normalizeTitleText(candidate)
    return index.globalTitleSet.has(key) || reservedTitles.has(key)
  })
  if (allocated === null) return { title: baseTitle, renameNotice: '', titleExhausted: true }
  reservedTitles.add(normalizeTitleText(allocated))
  if (allocated === baseTitle) return { title: allocated, renameNotice: '', titleExhausted: false }
  return {
    title: allocated,
    renameNotice: `标题「${baseTitle}」已被其它渠道的产品占用，本批使用「${allocated}」`,
    titleExhausted: false
  }
}

/** 无编号渠道的选项：库内已有选项按文档顺序续接，否则按资料生成 */
function buildGroupOptions(
  library: LibraryEntry | null,
  optionDocs: Array<{ label: string; link: string; scanImageUrl?: string }>
): ProductOption[] {
  if (library) return planGroupOptions(library.options, optionDocs)
  return optionDocs.map((item) => ({
    label: item.label,
    ...(item.link ? { redirectUrl: item.link } : {}),
    ...(item.scanImageUrl ? { scanImageUrl: item.scanImageUrl } : {})
  }))
}

/** 无编号渠道的行级提醒：改标题说明、缺失的做单入口、小程序码说明 */
function collectGroupWarnings(
  group: PositionalGroup,
  decisionWarnings: string[],
  renameNotice: string,
  scanImageUrl: string
): string[] {
  const itemWarnings = [...decisionWarnings]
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
    itemWarnings.push(`正文含疑似二维码图片地址（${hintOnly.linkHints[0]}），不是做单链接，请人工核对`)
  }
  return Array.from(new Set(itemWarnings))
}

/**
 * 无编号渠道的呈现层：选项、描述、多码入口与扫码图（全部按资料顺序）。
 * 多码资料的辅助链接写进描述，小程序码说明「提交后长按识别」。
 */
function buildGroupPresentation(
  group: PositionalGroup,
  title: string
): {
  link: string
  optionDocs: Array<{ label: string; link: string; scanImageUrl?: string }>
  description: string
  linkItems: AiLinkItem[] | undefined
  scanImageUrl: string
} {
  const optionDocs = group.docs.map((item) => ({
    label: item.label,
    link: item.link,
    ...(item.scanImageUrl ? { scanImageUrl: item.scanImageUrl } : {})
  }))
  const groupQrEntries = group.docs.flatMap((item) => item.qrEntries ?? [])
  const descriptionLinks = toDescriptionLinks(groupQrEntries)
  return {
    link: group.docs.find((item) => item.link)?.link ?? '',
    optionDocs,
    linkItems: toLinkItems(groupQrEntries),
    scanImageUrl: group.docs.find((item) => item.scanImageUrl)?.scanImageUrl ?? '',
    description: composeDescription({
      requirement: group.row.requirement,
      paragraphs: group.docs.flatMap((item) => item.paragraphs),
      title,
      ...(descriptionLinks ? { links: descriptionLinks } : {})
    })
  }
}

/** 无编号渠道：一个价格单行 → 一个预览行 */
function buildPositionalGroupItem(
  group: PositionalGroup,
  ctx: AnalyzeContext,
  deps: { knownPriceByKey: Map<string, Set<number>>; reservedTitles: Set<string> }
): AiPreviewItem {
  const row = group.row
  const businessKey = group.businessKey
  // 同一业务键在价格单里出现多行且单价不一致：无法判断资料属于哪一行，整组转人工
  const priceConflict = (deps.knownPriceByKey.get(businessKey)?.size ?? 0) > 1
  const baseTitle = positionalTitle(row, group.docs.map((item) => item.label).join(' '))
  // 归属：先按业务键，再按「本经理同名标题」——本经理已有同名产品即视为同一产品，不改名
  const library =
    ctx.index.byBusinessKey.get(businessKey) ??
    ctx.index.ownTitleIndex.get(normalizeTitleText(baseTitle)) ??
    null
  const titleInfo = resolvePositionalTitle(baseTitle, library, ctx.index, deps.reservedTitles)
  const decision = decidePositionalItem({
    businessKey,
    title: titleInfo.title,
    sheetPrice: row.price,
    priceConflict,
    library,
    links: group.docs.map((item) => item.link),
    docCount: group.docs.length,
    titleTaken: titleInfo.titleExhausted,
    priceDeductionCents: ctx.priceDeductionCents
  })

  const presentation = buildGroupPresentation(group, titleInfo.title)
  const { optionDocs, linkItems, scanImageUrl, description, link } = presentation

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
    ctx.categories
  )
  const guardedDecision = guardCategoryConflict(decision, category)
  if (guardedDecision.code === 'MANUAL_CATEGORY_AMBIGUOUS') {
    ctx.warnings.push(`「${titleInfo.title}」分类冲突：${category?.reason ?? ''}`)
  }
  if (priceConflict) {
    ctx.warnings.push(`「${titleInfo.title}」在价格表中出现多行且单价不一致，已整组转人工`)
  }
  const categoryFields = categoryFieldsOf(library, category)
  const itemWarnings = collectGroupWarnings(group, decision.warnings, titleInfo.renameNotice, scanImageUrl)

  return previewItem({
    itemKey: `row:${businessKey}`,
    businessKey,
    docCount: group.docs.length,
    orderNo: '',
    categoryId: categoryFields.categoryId,
    categoryName: categoryFields.categoryName,
    categoryReason: categoryFields.categoryReason,
    productName: row.productName,
    docxFileName: group.docs.map((item) => item.fileName).join('、'),
    optionLabel: optionDocs[0]?.label ?? '',
    title: guardedDecision.finalTitle,
    titleSource: guardedDecision.titleSource,
    action: guardedDecision.action,
    code: guardedDecision.code,
    reasons: guardedDecision.reasons,
    warnings: itemWarnings,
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
    options: buildGroupOptions(library, optionDocs),
    republish: guardedDecision.republish,
    requiresPublishedConfirm: guardedDecision.requiresPublishedConfirm,
    noteTypes: []
  })
}

/** 无编号渠道：按价格单行生成产品预览行，返回本批已占用的业务键 */
function appendPositionalGroupItems(items: AiPreviewItem[], ctx: AnalyzeContext): Set<string> {
  const knownPriceByKey = collectKnownPrices(ctx.sheet.rows)
  const matchedRowKeys = new Set<string>()
  /** 本批次已分配的标题，避免同一批里两行撞名 */
  const reservedTitles = new Set<string>()
  for (const group of ctx.positionalGroups.values()) {
    matchedRowKeys.add(group.businessKey)
    items.push(buildPositionalGroupItem(group, ctx, { knownPriceByKey, reservedTitles }))
  }
  return matchedRowKeys
}

/** 没能挂到任何价格单行的资料：单独一行转人工，避免静默丢失 */
function appendUnmatchedPositionalItems(items: AiPreviewItem[], ctx: AnalyzeContext): void {
  for (const doc of ctx.positionalUnmatched) {
    items.push(
      previewItem({
        itemKey: `doc:${doc.label}`,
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
    ctx.warnings.push(`${doc.fileName} 未能匹配到价格单行：${doc.reason}`)
  }
}

/**
 * 停单备注可能点名「不在本批价格表/资料里」的产品（如昨天已下架、今天未出单），
 * 这类产品没有 docx 行，需要按备注名称直接对库内产品生成下架行。
 */
function appendOfflineNoteItems(items: AiPreviewItem[], ctx: AnalyzeContext): void {
  const offlineNoteNames = Array.from(
    new Set(ctx.sheet.notes.filter((note) => note.type === 'offline').flatMap((note) => note.names))
  )
  const handledProductIds = new Set(
    items.map((item) => item.productId).filter((id): id is string => Boolean(id))
  )
  for (const entry of ctx.index.entries) {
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
}

/** 价格表里没有资料对应的行：编号渠道按编号，无编号渠道按业务键 */
function collectUnmatchedSheetRows(
  sheet: SheetParseResult,
  docOrderNos: Set<string>,
  matchedRowKeys: Set<string>
): AiAnalyzeResult['unmatchedSheetRows'] {
  return sheet.rows
    .filter((row) => {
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
}

/**
 * 组装预览结果并写入预览缓存（batchToken 30 分钟）。
 * 顺序固定：先按价格单行生成产品行，再补未匹配资料行，最后补停单下架行
 * （下架行需要排除前面已经处理过的产品）。
 */
async function buildPreview(ctx: AnalyzeContext, items: AiPreviewItem[]): Promise<AiAnalyzeResult> {
  const matchedRowKeys = appendPositionalGroupItems(items, ctx)
  appendUnmatchedPositionalItems(items, ctx)
  appendOfflineNoteItems(items, ctx)

  const unmatchedSheetRows = collectUnmatchedSheetRows(ctx.sheet, ctx.docOrderNos, matchedRowKeys)
  const batchToken = (ctx.input.batchToken || '').trim() || randomUUID()
  const summary = summarize(items)
  const result: AiAnalyzeResult = {
    batchToken,
    expiresAt: Date.now() + PREVIEW_TTL_SECONDS * 1000,
    sheet: {
      source: ctx.sheetSource,
      headerFound: ctx.sheet.headerFound,
      rowCount: ctx.sheet.rows.length,
      noteCount: ctx.sheet.notes.length,
      dateHint: ctx.sheet.dateHint || sheetDateHint(ctx.sheet.rows),
      format: ctx.sheet.format ?? 'standard',
      warnings: ctx.sheet.warnings
    },
    items,
    unmatchedSheetRows,
    summary,
    priceDeduction: ctx.priceDeductionCents / 100,
    warnings: ctx.warnings
  }

  const cached: CachedPreview = {
    managerId: ctx.input.managerId,
    createdAt: Date.now(),
    defaultCategoryId: (ctx.input.defaultCategoryId || '').trim(),
    priceDeductionCents: ctx.priceDeductionCents,
    items
  }
  await getCacheService().set(previewCacheKey(ctx.input.managerId, batchToken), cached, PREVIEW_TTL_SECONDS)
  return result
}

/** 提交行的失败/跳过结果（itemKey/orderNo/action/productId 由调用方补齐） */
interface CommitFailure {
  code: CommitResultCode
  message: string
}

/**
 * 定位「本经理可编辑的产品」：不存在 / 非本人 / 管理员已下架，三种情况都不允许继续写库。
 */
async function loadEditableProduct(
  productId: string | null,
  managerId: string
): Promise<{ ok: true; product: Product } | { ok: false; failure: CommitFailure }> {
  if (!productId) return { ok: false, failure: { code: 'FAIL_NOT_FOUND', message: '产品不存在' } }
  const current = await readProduct(productId)
  if (!current) return { ok: false, failure: { code: 'FAIL_NOT_FOUND', message: '产品不存在' } }
  if (current.managerId && current.managerId !== managerId) {
    return { ok: false, failure: { code: 'FAIL_FORBIDDEN', message: '无权操作该产品' } }
  }
  if (String(current.status) === 'admin_offline') {
    return { ok: false, failure: { code: 'MANUAL_ADMIN_OFFLINE', message: '产品已被管理员下架，经理无权修改' } }
  }
  return { ok: true, product: current }
}

/** 更新前的状态闸门：重新上架幂等、已上架必须显式确认 */
function resolveUpdateGate(preview: AiPreviewItem, status: string, input: CommitInput): CommitFailure | null {
  // 「重新上架」的意图就是让产品回到上架态，已经是上架态时直接算完成，不要求二次确认
  if (preview.action === 'republish' && status === 'published') {
    return { code: 'OK_REPUBLISHED', message: '产品已是上架状态，无需重复上架' }
  }
  if (status === 'published' && !input.confirmPublishedChanges) {
    return { code: 'FAIL_CONFIRM_REQUIRED', message: '产品已上架，请确认变更后再提交' }
  }
  return null
}

/** 本次要写入的选项：提交里显式给了就用提交的，否则按资料名/链接重新排列 */
function resolveNextOptions(
  current: Product,
  data: { optionLabel: string; link: string; scanImageUrl?: string; options?: ProductOption[] }
): ProductOption[] {
  if (data.options && data.options.length > 0) return data.options.map((option) => ({ ...option }))
  return planOptions(current.options, data.optionLabel, data.link, data.scanImageUrl)
}

/** 一次更新到底改了什么的判定（价格 / 资料 / 描述 / 重新上架） */
interface UpdateChangeFlags {
  priceChanged: boolean
  optionsChanged: boolean
  descriptionChanged: boolean
  republish: boolean
  republishOnly: boolean
  anyChange: boolean
}

function updateChangeFlags(
  preview: AiPreviewItem,
  current: Product,
  data: { description: string },
  nextPrice: number,
  nextOptions: ProductOption[]
): UpdateChangeFlags {
  const priceChanged = Math.abs(Number(current.price ?? 0) - nextPrice) > 1e-6
  const optionsChanged = !optionsEqual(current.options, nextOptions)
  // 仅在「换文件」语义下更新描述：纯改价不覆盖经理手工维护的描述
  const descriptionEligible = preview.action === 'update_file' || preview.action === 'update_price_file'
  const descriptionChanged =
    descriptionEligible && data.description !== '' && data.description !== String(current.description ?? '')
  // 下架产品的本次更新（换子产品/改价）按业务约定恢复上架；
  // 管理员下架已在上方转人工，草稿仍走上架审核，均不会走到这里。
  const republish = String(current.status ?? '') === 'offline'
  // 价格/资料都没变、只是把经理自己下架的产品重新上架（描述差异不算「有变化」）
  const republishOnly = republish && !priceChanged && !optionsChanged
  return {
    priceChanged,
    optionsChanged,
    descriptionChanged,
    republish,
    republishOnly,
    anyChange: priceChanged || optionsChanged || descriptionChanged || republish
  }
}

/** 写库载荷：只带真正变化的字段；库内原本没有分类时才补写自动匹配结果 */
function buildUpdatePayload(
  flags: UpdateChangeFlags,
  data: { description: string; categoryId?: string },
  current: Product,
  nextPrice: number,
  nextOptions: ProductOption[]
): ProductUpdateData {
  return {
    ...(flags.priceChanged ? { price: nextPrice } : {}),
    ...(flags.descriptionChanged ? { description: data.description } : {}),
    ...(flags.optionsChanged ? { options: nextOptions } : {}),
    ...(data.categoryId && !current.categoryId ? { categoryId: data.categoryId } : {}),
    ...(flags.republish ? { status: 'published', offlineReason: '', offlineAt: null } : {})
  }
}

/** 审计日志的变更项：与真正写入的字段一一对应 */
function buildUpdateChanges(
  flags: UpdateChangeFlags,
  current: Product,
  nextPrice: number,
  nextOptions: ProductOption[]
): Array<{ field: string; label?: string; from?: string | number | null; to?: string | number | null }> {
  const changes: Array<{ field: string; label?: string; from?: string | number | null; to?: string | number | null }> = []
  if (flags.republish) {
    changes.push({ field: 'status', label: '状态', from: 'offline', to: 'published' })
  }
  if (flags.priceChanged) {
    changes.push({ field: 'price', label: '推广费', from: Number(current.price ?? 0), to: nextPrice })
  }
  if (flags.optionsChanged) {
    const before = (current.options ?? []).map((option) => `${option.label}|${option.redirectUrl ?? ''}`).join(', ')
    const after = nextOptions.map((option) => `${option.label}|${option.redirectUrl ?? ''}`).join(', ')
    changes.push({ field: 'options', label: '资料选项', from: before, to: after })
  }
  if (flags.descriptionChanged) {
    changes.push({ field: 'description', label: '产品描述', from: '（原描述）', to: '（AI 工作台更新）' })
  }
  return changes
}

/** 审计日志的一句话摘要 */
function updateLogSummary(flags: UpdateChangeFlags, status: string): string {
  if (flags.republishOnly) return 'AI 工作台重新上架产品'
  if (flags.republish) return 'AI 工作台更新产品并重新上架'
  return `AI 工作台更新产品（${status || 'unknown'}）`
}

/** 更新结果码与提示文案 */
function describeUpdateOutcome(
  flags: UpdateChangeFlags,
  currentPrice: number,
  nextPrice: number
): { code: CommitResultCode; message: string } {
  const priceTrend = nextPrice > currentPrice ? '涨价' : '降价'
  const republishSuffix = flags.republish ? '，已重新上架' : ''
  const code: CommitResultCode = flags.priceChanged && flags.optionsChanged
    ? 'OK_PRICE_FILE_UPDATED'
    : flags.priceChanged
      ? 'OK_PRICE_UPDATED'
      : flags.republishOnly
        ? 'OK_REPUBLISHED'
        : flags.optionsChanged || flags.descriptionChanged
          ? 'OK_FILE_REPLACED'
          : 'OK_REPUBLISHED'
  if (flags.republishOnly) return { code, message: '价格与资料未变化，已重新上架' }
  if (flags.priceChanged && flags.optionsChanged) {
    return { code, message: `已更新价格与资料（${currentPrice} → ${nextPrice}，${priceTrend}）${republishSuffix}` }
  }
  if (flags.priceChanged) {
    return { code, message: `已更新价格（${currentPrice} → ${nextPrice}，${priceTrend}）${republishSuffix}` }
  }
  return { code, message: `已替换资料文件${republishSuffix}` }
}

/** 行结果的基础字段（itemKey/orderNo/action/productId，与预览行一一对应） */
type RowBase = Pick<CommitRowResult, 'itemKey' | 'orderNo' | 'action' | 'productId'>

/**
 * 写库异常 → 行结果：配额超限 / 标题冲突 / 越权 / 不存在各自给可读结果，其余按写入失败。
 */
function rowFailureOf(error: unknown, base: RowBase): CommitRowResult {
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

export class AiWorkbenchService {
  async analyze(input: AnalyzeInput): Promise<AiAnalyzeResult> {
    if (input.docs.length === 0) {
      throwBadRequest('请至少上传一个资料文件（.docx）')
    }
    if (input.docs.length > MAX_DOCS) {
      throwBadRequest(`单次最多处理 ${MAX_DOCS} 个资料文件`)
    }

    const warnings: string[] = []
    const { sheet, sheetSource } = await resolveSheet(input, warnings)
    if (sheetSource !== 'none') {
      warnings.push(...sheet.warnings)
    }

    const index = await loadLibraryIndex(input.managerId, sheet)
    // 产品分类真实来源：product_categories 表（分类管理维护，非硬编码）
    const categories = await loadCategories()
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

    const ctx: AnalyzeContext = {
      input,
      sheet,
      sheetSource,
      index,
      categories,
      priceDeductionCents,
      sheetUnreadable,
      sheetFailReason,
      warnings,
      docOrderNos: new Set<string>(),
      positionalGroups: new Map<string, PositionalGroup>(),
      positionalUnmatched: []
    }
    const items = await matchSheetRows(ctx)
    const result = await buildPreview(ctx, items)
    logger.info('[AI 工作台] 预览生成完成', {
      managerId: input.managerId,
      batchToken: result.batchToken,
      docs: input.docs.length,
      sheetRows: sheet.rows.length,
      summary: result.summary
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

        // 批量建品配额整体预检：团队放单「已有品数 + 本次 create 行数」超限时整体拒绝，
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
      return rowFailureOf(error, base)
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
    const guard = await loadEditableProduct(preview.productId, input.managerId)
    if (!guard.ok) return { ...base, ...guard.failure }
    const current = guard.product
    const status = String(current.status)
    if (status === 'published') {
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
    if (status === 'offline') {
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
    const guard = await loadEditableProduct(preview.productId, input.managerId)
    if (!guard.ok) return { ...base, ...guard.failure }
    const current = guard.product
    const status = String(current.status ?? '')
    const gate = resolveUpdateGate(preview, status, input)
    if (gate) return { ...base, ...gate }

    const nextPrice = data.price
    if (nextPrice === null) {
      return { ...base, code: 'FAIL_PRICE_INVALID', message: '缺少有效推广费' }
    }

    const nextOptions = resolveNextOptions(current, data)
    const flags = updateChangeFlags(preview, current, data, nextPrice, nextOptions)
    if (!flags.anyChange) {
      return { ...base, code: 'SKIP_NOCHANGE', message: '价格与资料文件均无变化' }
    }

    const currentPrice = Number(current.price ?? 0)
    const writeResult = await productService.updateProduct(
      current.id,
      input.managerId,
      buildUpdatePayload(flags, data, current, nextPrice, nextOptions),
      'manager'
    )

    await logAdminOperation(input.req, {
      operationType: 'update',
      targetType: 'product',
      targetId: current.id,
      targetName: current.title,
      detail: buildAuditDetail({
        summary: updateLogSummary(flags, status),
        meta: { orderNo: base.orderNo, batchToken: input.batchToken, source: 'ai-workbench', status, republish: flags.republish ? 'true' : 'false' },
        changes: buildUpdateChanges(flags, current, nextPrice, nextOptions)
      })
    })

    const outcome = describeUpdateOutcome(flags, currentPrice, nextPrice)
    // 同链接冲突提示（已自动下架低价二手单）由产品服务统一产出，这里原样透出
    const linkConflictNotice = (writeResult as (Product & { linkConflictNotice?: string }) | null)?.linkConflictNotice
    return {
      ...base,
      code: outcome.code,
      message: linkConflictNotice ? `${outcome.message}；${linkConflictNotice}` : outcome.message
    }
  }
}

export const aiWorkbenchService = new AiWorkbenchService()
