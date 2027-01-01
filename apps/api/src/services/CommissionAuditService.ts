/**
 * 佣金「AI 一键审单」服务
 *
 * 流程（预览 → 确认执行，绝不识别完直接改资金状态）：
 * 1) analyze：截图 → 阿里云 OCR 整表网格 → 结构化明细 → 按「券商名称 + 脱敏姓名 +
 *    脱敏卡号/保证金账号」与本人名下佣金记录逐条匹配 → 结果整体缓存（batchToken，30 分钟）。
 *    截图落私有目录留痕（不进 /uploads）。
 * 2) commit：只认缓存里的匹配结果，操作者勾选的行才执行；逐行二次校验
 *    （归属、状态、候选关系）后复用订单审核链路通过审核，并写操作日志。
 *
 * 安全边界：
 * - 匹配池只读当前渠道经理名下订单，任何跨渠道订单都不会进入候选；
 * - 提交时再次校验订单归属与状态，防止越权与重复审批；
 * - 低置信字段、兜底命中、多条命中、字段冲突全部显式标注并默认不勾选。
 */
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { AppError, formatDate, getErrorMessage, throwBadRequest } from '@promo/shared'
import { readOrder, readCommissionAuditOrderPool, readCommissionAuditOrdersOutsidePool } from '../data/index.js'
import type { CommissionAuditOrderRow, CommissionAuditPoolLookupKeys } from '../data/index.js'
import { orderService } from './OrderService.js'
import { getCacheService } from './cache/index.js'
import { isAliyunOcrConfigured, recognizeRowText, recognizeTableGrids } from './AliyunOcrService.js'
import { withRedisLock } from '../utils/redisLock.js'
import { hashImage, saveCommissionAuditImage } from '../utils/commissionAuditStorage.js'
import {
  DEFAULT_OPEN_DATE_WINDOW_DAYS,
  channelFieldOf,
  isNoDataFeedback,
  matchCommissionRows,
  parseChannelListGrid,
  parseChannelRowText,
  parseCommissionGrids,
  parseTabularText,
  isQualifiedFeedback,
  reviewActionOf,
  summarizeAuditRows,
} from '../utils/commissionAudit/index.js'
import type {
  CommissionAuditAnalyzeResult,
  CommissionAuditCommitResult,
  CommissionAuditCommitRowResult,
  CommissionAuditImage,
  CommissionAuditPoolInfo,
  CommissionAuditPreviewRow,
  CommissionAuditRow,
  TableGrid,
} from '../utils/commissionAudit/index.js'
import type { MatchableOrder } from '../utils/commissionAudit/match.js'
import logger from '../utils/logger.js'
import type { OrderOperator } from './OrderService.js'

/** 单次最多上传截图数 */
export const MAX_AUDIT_IMAGES = 5
/** 预览缓存 TTL：与 batchToken 有效期一致 */
const PREVIEW_TTL_SECONDS = 1800
/** 重复上传指纹保留时长（24 小时） */
const UPLOAD_MARK_TTL_SECONDS = 24 * 60 * 60
/** 单次提交最多审核条数（防御性上限） */
const MAX_COMMIT_ROWS = 200

export interface AnalyzeImageInput {
  fileName: string
  mimetype: string
  buffer: Buffer
}

export interface AnalyzeInput {
  managerId: string
  images: AnalyzeImageInput[]
  /**
   * 手工指定表头来源（0 起，对应上传顺序）。
   * 不传时默认取本批次第一张带表头的截图；续页（无表头）自动共用这套列映射。
   */
  headerImageIndex?: number
}

/** 粘贴 / CSV 导入的入参 */
export interface AnalyzeTextInput {
  managerId: string
  /** 表格原文：TSV（Excel 复制）、CSV 或 Markdown 表格 */
  text: string
  /** 导入的文件名（仅用于判断来源是 CSV 还是粘贴，以及结果里展示） */
  fileName?: string
}

export interface CommitInput {
  managerId: string
  batchToken: string
  rows: Array<{ rowKey: string; orderId: string }>
  operator?: OrderOperator
}

/** 缓存中的预览（提交只认这份数据，前端无法伪造匹配结论） */
interface CachedPreview {
  managerId: string
  createdAt: number
  rows: CommissionAuditPreviewRow[]
}

const PREVIEW_ROW_STATUSES = new Set([
  'matched',
  'suggested',
  'ambiguous',
  'conflict',
  'not_found',
  'already_reviewed',
  'duplicate',
  'reject',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** 只放行提交链路实际消费的字段，避免畸形缓存被当成有效预览认领 */
function hasPreviewRowShape(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (typeof value.rowKey !== 'string') return false
  if (value.orderId !== null && typeof value.orderId !== 'string') return false
  if (typeof value.status !== 'string' || !PREVIEW_ROW_STATUSES.has(value.status)) return false
  if (value.rejectReason !== undefined && typeof value.rejectReason !== 'string') return false
  return Array.isArray(value.candidates) && value.candidates.every(
    (candidate) => isRecord(candidate) && typeof candidate.orderId === 'string'
  )
}

function toCachedPreview(value: unknown): CachedPreview | null {
  if (!isRecord(value)) return null
  if (typeof value.managerId !== 'string' || !value.managerId) return null
  if (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt)) return null
  if (!Array.isArray(value.rows) || !value.rows.every(hasPreviewRowShape)) return null
  return {
    managerId: value.managerId,
    createdAt: value.createdAt,
    rows: value.rows as CommissionAuditPreviewRow[],
  }
}

const previewCacheKey = (managerId: string, batchToken: string): string =>
  `commission-audit:preview:${managerId}:${batchToken}`
const uploadMarkKey = (managerId: string, fileHash: string): string =>
  `commission-audit:upload:${managerId}:${fileHash}`

/** 匹配池：订单行 → 匹配器需要的精简结构 */
function toMatchableOrders(rows: CommissionAuditOrderRow[]): MatchableOrder[] {
  return rows.map((row) => ({
    id: row.id,
    productName: row.productName,
    optionLabel: row.optionLabel,
    userName: row.userName,
    fundAccount: row.fundAccount,
    amount: row.productPrice,
    status: row.status,
    createdAt: row.createdAt,
    userPhone: row.userPhone,
    remark: row.remark,
    deleted: row.deleted,
  }))
}

/** 截图行 → 池外补查用的关键字段（原样取值，脱敏/位数判断交给数据层） */
function buildPoolLookupKeys(rows: CommissionAuditRow[]): CommissionAuditPoolLookupKeys {
  const nameScopes: NonNullable<CommissionAuditPoolLookupKeys['nameScopes']> = []
  const phones: string[] = []
  const numbers: string[] = []
  for (const row of rows) {
    const broker = row.brokerKey || row.brokerName
    if (row.customerName) nameScopes.push({ name: row.customerName, ...(broker ? { broker } : {}) })
    if (row.phone) phones.push(row.phone)
    if (row.marginAccount) numbers.push(row.marginAccount)
    if (row.bankCardNo) numbers.push(row.bankCardNo)
    if (row.branchCode) numbers.push(row.branchCode)
  }
  return { nameScopes, phones, numbers }
}

interface LoadedAuditPool {
  orders: MatchableOrder[]
  /** 匹配池是否因上限被截断 */
  poolTruncated: boolean
  info: CommissionAuditPoolInfo
  /** 给「未命中」行补的范围说明（未截断时为 undefined） */
  poolLimitedNote?: string
  warnings: string[]
}

/**
 * 加载审单匹配池：保留「最近 N 单」上限，但把截断事实显式返回，
 * 并对截图候选行按关键字段做一次池外精确补查。
 *
 * 补查命中的订单仍然走原有匹配规则（券商/姓名/手机号/账号逐项比对），
 * 这里只负责把「本来不在池子里」的订单补进来，不放宽任何判定。
 */
async function loadAuditPool(managerId: string, rows: CommissionAuditRow[]): Promise<LoadedAuditPool> {
  const pool = await readCommissionAuditOrderPool(managerId)
  const warnings: string[] = []
  let supplemented: CommissionAuditOrderRow[] = []
  let supplementTruncated = false

  if (pool.truncated) {
    const matched = await readCommissionAuditOrdersOutsidePool(
      managerId,
      buildPoolLookupKeys(rows),
      pool.rows.map((row) => row.id)
    )
    supplemented = matched.rows
    supplementTruncated = matched.truncated
    warnings.push(
      `匹配范围受限：本次只取本渠道最近 ${pool.limit} 单（名下共 ${pool.total} 单）参与匹配，` +
        `更早的 ${pool.total - pool.rows.length} 单不在池内；已按截图关键字段补查池外订单 ${supplemented.length} 单，` +
        '仍未命中的行请到佣金列表人工核对'
    )
    if (supplementTruncated) {
      warnings.push('池外补查结果已触顶（条件过宽被截断），可能仍有池外订单未参与匹配')
    }
  }

  const info: CommissionAuditPoolInfo = {
    limit: pool.limit,
    total: pool.total,
    poolTruncated: pool.truncated,
    supplemented: supplemented.length,
    supplementTruncated,
  }
  const poolLimitedNote = pool.truncated
    ? `匹配池只覆盖最近 ${pool.limit} 单（名下共 ${pool.total} 单），更早订单未参与匹配，请到佣金列表人工核对`
    : undefined

  logger.info('[佣金AI审单] 匹配池加载完成', {
    managerId,
    ...info,
  })

  return {
    orders: toMatchableOrders([...pool.rows, ...supplemented]),
    poolTruncated: pool.truncated,
    info,
    ...(poolLimitedNote ? { poolLimitedNote } : {}),
    warnings,
  }
}

/** 行高过小（如 11 行数据只有 128px 高）的截图，OCR 表格模式几乎无法还原行，先放大再识别 */
const OCR_MIN_HEIGHT = 400
const OCR_MAX_WIDTH = 4200

async function upscaleIfTooSmall(buffer: Buffer): Promise<{ buffer: Buffer; upscaled: boolean }> {
  try {
    const meta = await sharp(buffer).metadata()
    if (!meta.height || !meta.width || meta.height >= OCR_MIN_HEIGHT) return { buffer, upscaled: false }
    const scale = Math.min(Math.ceil(OCR_MIN_HEIGHT / meta.height), Math.floor(OCR_MAX_WIDTH / meta.width))
    if (scale < 2) return { buffer, upscaled: false }
    const resized = await sharp(buffer).resize({ width: meta.width * scale, kernel: 'lanczos3' }).png().toBuffer()
    return { buffer: resized, upscaled: true }
  } catch {
    return { buffer, upscaled: false }
  }
}

/**
 * 开户日期与做单日期的时间窗（天）：`COMMISSION_AUDIT_DATE_WINDOW_DAYS`，默认 3。
 * 客户做单当天不一定当天出合格记录，所以不能强制同日；非法值回退默认值。
 */
function readDateWindowDays(): number {
  const raw = Number(process.env.COMMISSION_AUDIT_DATE_WINDOW_DAYS)
  if (!Number.isFinite(raw) || raw < 0) return DEFAULT_OPEN_DATE_WINDOW_DAYS
  return Math.min(Math.floor(raw), 30)
}

/** 单次导入的文本上限（字符）：2000 行清单远小于此，超出直接拒绝 */
const MAX_IMPORT_TEXT = 400_000
/** 按行切分识别：条带放大后的宽度上限（阿里云 8192px，留余量后实测 4200 以内稳定） */
const ROW_STRIP_MAX_WIDTH = 4200
/** 按行切分识别：单张图最多处理的条带数（防御性上限） */
const MAX_ROW_BANDS = 80

/**
 * 按「墨迹行」切分出每一行文字的纵向范围。
 *
 * 低分辨率表格截图整图识别时，表格线常被判错，多行被并成一行；
 * 只要把每一行单独裁出来识别，就能逐行读回来（实测 1388×128 的清单可完整还原 6 行）。
 */
async function findRowBands(buffer: Buffer): Promise<Array<{ top: number; height: number }>> {
  const { data, info } = await sharp(buffer).greyscale().raw().toBuffer({ resolveWithObject: true })
  const width = info.width
  const height = info.height
  if (!width || !height) return []
  const inkThreshold = Math.max(2, Math.round(width * 0.005))
  const bands: Array<{ top: number; height: number }> = []
  let start = -1
  const inkOf = (y: number): number => {
    const offset = y * width
    let ink = 0
    for (let x = 0; x < width; x += 1) {
      if (data[offset + x] < 160) ink += 1
    }
    return ink
  }
  for (let y = 0; y < height; y += 1) {
    const on = inkOf(y) > inkThreshold
    if (on && start < 0) start = y
    if (!on && start >= 0) {
      if (y - start >= 4) bands.push({ top: Math.max(0, start - 2), height: Math.min(height, y - start + 4) })
      start = -1
    }
  }
  if (start >= 0 && height - start >= 4) bands.push({ top: Math.max(0, start - 2), height: Math.min(height, height - start) })
  return bands.slice(0, MAX_ROW_BANDS)
}

/**
 * 兜底：把截图按行切开、逐行放大后识别，再用「值的形状」组装成审单行。
 * 只用于表格结构不可靠的渠道清单；识别不出的行直接丢弃，绝不补内容。
 *
 * 导出用于排查脚本与后续集成测试（依赖真实 OCR，不进常规单测）。
 */
export async function recoverRowsByBands(buffer: Buffer, imageIndex: number): Promise<CommissionAuditRow[]> {
  const meta = await sharp(buffer).metadata()
  const width = meta.width ?? 0
  if (!width) return []
  const bands = await findRowBands(buffer)
  const rows: CommissionAuditRow[] = []
  for (let index = 0; index < bands.length; index += 1) {
    const band = bands[index]
    try {
      const strip = await sharp(buffer).extract({ left: 0, top: band.top, width, height: band.height }).toBuffer()
      const stripMeta = await sharp(strip).metadata()
      const stripHeight = stripMeta.height ?? 0
      if (!stripHeight) continue
      const scale = Math.min(
        Math.max(2, Math.ceil(110 / stripHeight)),
        Math.max(1, Math.floor(ROW_STRIP_MAX_WIDTH / width))
      )
      const enlarged = await sharp(strip)
        .resize({ width: width * scale, kernel: 'lanczos3' })
        .sharpen()
        .png()
        .toBuffer()
      const text = await recognizeRowText(enlarged)
      // 表头行（日期/项目名称/证券名称…）不参与匹配
      if (channelFieldOf(text)) continue
      const parsed = parseChannelRowText(text, {
        imageIndex,
        rowIndex: rows.length,
        rowKey: `${imageIndex}-b${index}`,
        source: 'image',
      })
      if (parsed) rows.push(parsed.row)
    } catch (error) {
      logger.logError(error as Error, 'POST', '/commission-audit/analyze', `按行识别第 ${index + 1} 行失败`)
    }
  }
  return rows
}

class CommissionAuditService {
  /** 识别 + 匹配，产出预览；不写任何业务数据 */
  async analyze(input: AnalyzeInput): Promise<CommissionAuditAnalyzeResult> {
    if (!isAliyunOcrConfigured()) {
      // 未配置 OCR 时明确报错，绝不返回空结果让操作者以为「没有待审数据」
      throw new AppError(
        'OCR 服务未配置（缺少 ALIYUN_OCR_ACCESS_KEY_ID / ALIYUN_OCR_ACCESS_KEY_SECRET），无法识别截图',
        503,
        503,
        { reason: 'OCR_UNAVAILABLE' }
      )
    }

    const images = input.images.filter((image) => image.buffer && image.buffer.length > 0)
    if (images.length === 0) throwBadRequest('请上传至少一张佣金明细截图')
    if (images.length > MAX_AUDIT_IMAGES) {
      throwBadRequest(`单次最多上传 ${MAX_AUDIT_IMAGES} 张截图，请分批识别`)
    }

    const warnings: string[] = []
    // 同一次上传里内容完全相同的图片直接忽略，避免同一条数据被算两遍
    const seen = new Map<string, string>()
    const uniqueImages = images.filter((image) => {
      const hash = hashImage(image.buffer)
      const previous = seen.get(hash)
      if (previous) {
        warnings.push(`「${image.fileName}」与「${previous}」内容完全相同，已忽略后一张`)
        return false
      }
      seen.set(hash, image.fileName)
      return true
    })

    const batchToken = randomUUID()
    const auditImages: CommissionAuditImage[] = []
    const rows: CommissionAuditRow[] = []
    /** 原图（按图序）：表格结构不可靠时按行切分重识别用 */
    const sourceBuffers: Buffer[] = []
    const gridItems: Array<{
      imageIndex: number
      fileName: string
      grid: TableGrid
      blocks: Array<{ text: string; confidence?: number }>
    }> = []

    for (let index = 0; index < uniqueImages.length; index += 1) {
      const image = uniqueImages[index]
      // 先落私有目录留痕：识别失败也要能追溯「这张图曾上传过」
      const { storageKey, fileHash } = await saveCommissionAuditImage(input.managerId, image.mimetype, image.buffer)
      let width = 0
      let height = 0
      let tableFound = false
      let rowCount = 0
      sourceBuffers[index] = image.buffer
      try {
        const prepared = await upscaleIfTooSmall(image.buffer)
        if (prepared.upscaled) {
          warnings.push(`「${image.fileName}」分辨率偏低，已放大后再识别；如需更高准确率请上传原图（未压缩截图）`)
        }
        const ocr = await recognizeTableGrids(prepared.buffer)
        width = ocr.width
        height = ocr.height
        if (ocr.grids.length === 0) {
          warnings.push(`「${image.fileName}」未识别到表格结构，请确认是清晰的表格截图`)
        } else {
          tableFound = true
          for (const grid of ocr.grids) {
            gridItems.push({ imageIndex: index, fileName: image.fileName, grid, blocks: ocr.blocks })
          }
        }
      } catch (error) {
        logger.logError(error as Error, 'POST', '/commission-audit/analyze', '')
        warnings.push(`「${image.fileName}」识别失败：${getErrorMessage(error, 'OCR 调用异常')}`)
      }
      auditImages.push({ fileName: image.fileName, width, height, tableFound, rowCount, storageKey, fileHash })
    }

    let headerImageIndex: number | null = null
    if (gridItems.length > 0) {
      const parsed = parseCommissionGrids(
        gridItems.map((item) => ({ imageIndex: item.imageIndex, fileName: item.fileName, grid: item.grid, blocks: item.blocks })),
        // 手工指定表头来源（续页多时用于纠正自动判定）；未指定时按第一张带表头的图
        input.headerImageIndex === undefined ? {} : { headerImageIndex: input.headerImageIndex }
      )
      rows.push(...parsed.rows)
      warnings.push(...parsed.warnings)
      headerImageIndex = parsed.headerImageIndex
    }
    // 券商报表表头识别不到时，按渠道「合格数据清单」（证券名称/姓名/号码/数据反馈）再解析一次
    if (rows.length === 0 && gridItems.length > 0) {
      const byImage = new Map<number, CommissionAuditRow[]>()
      let skippedRows = 0
      for (const item of gridItems) {
        const parsed = parseChannelListGrid(item.grid, item.imageIndex)
        skippedRows += parsed.skipped
        byImage.set(item.imageIndex, [
          ...(byImage.get(item.imageIndex) ?? []),
          ...parsed.rows.map((entry) => entry.row),
        ])
      }
      // 表格结构不可靠（有行被并合丢弃 / 有行没读出姓名）时，按行切分逐行重识别
      const incomplete =
        skippedRows > 0 || [...byImage.values()].some((list) => list.some((row) => !row.customerName))
      if (incomplete) {
        for (const [imageIndex, list] of byImage) {
          const buffer = sourceBuffers[imageIndex]
          if (!buffer) continue
          const recovered = await recoverRowsByBands(buffer, imageIndex)
          // 只有确实读回更多「带姓名」的行才替换，避免用更差的结果覆盖原有解析
          const namedBefore = list.filter((row) => row.customerName).length
          const namedAfter = recovered.filter((row) => row.customerName).length
          if (namedAfter > namedBefore) {
            byImage.set(imageIndex, recovered)
            warnings.push(
              `第 ${imageIndex + 1} 张表格结构不可靠（${skippedRows > 0 ? `有 ${skippedRows} 行被合并` : '有行缺姓名'}），已按行切分逐行识别，还原 ${recovered.length} 行`
            )
          }
        }
      }
      for (const list of byImage.values()) {
        for (const row of list) {
          const feedback = row.feedback ?? ''
          if (!isQualifiedFeedback(feedback)) {
            warnings.push(
              isNoDataFeedback(feedback)
                ? `第 ${row.imageIndex + 1} 张第 ${row.rowIndex + 1} 行数据反馈为「无数据」，匹配到订单后将预置为驳回`
                : `第 ${row.imageIndex + 1} 张第 ${row.rowIndex + 1} 行数据反馈为「${feedback}」，不是「合格」，不进入审核`
            )
          }
          rows.push(row)
        }
      }
      if ([...byImage.values()].some((list) => list.length > 0)) {
        warnings.push('识别为渠道「合格数据清单」：按证券名称（简称）+ 姓名 + 号码匹配，卡号/营业部列不参与卡号校验')
        if (headerImageIndex === null) headerImageIndex = 0
      }
    }
    // 回填每张图的行数，便于前端展示识别概况
    for (let index = 0; index < auditImages.length; index += 1) {
      auditImages[index].rowCount = rows.filter((row) => row.imageIndex === index).length
    }

    // 匹配池只取本渠道经理名下订单（权限边界：绝不跨渠道）；池被截断时按截图关键字段补查池外订单
    const pool = await loadAuditPool(input.managerId, rows)
    warnings.push(...pool.warnings)
    const preview = matchCommissionRows(rows, pool.orders, {
      dateWindowDays: readDateWindowDays(),
      ...(pool.poolLimitedNote ? { poolLimitedNote: pool.poolLimitedNote } : {}),
    })

    // 重复上传提示：同一张图 24 小时内再传，说明可能重复提交
    const cache = getCacheService()
    for (const image of auditImages) {
      const key = uploadMarkKey(input.managerId, image.fileHash)
      const previous = await cache.get<{ at: number; batchToken: string }>(key)
      if (previous) {
        warnings.push(
          `「${image.fileName}」已于 ${formatDate(new Date(previous.at), 'YYYY-MM-DD HH:mm')} 上传识别过（批次 ${previous.batchToken.slice(0, 8)}），本次为重复上传：已审核过的记录会显示「已审核」`
        )
      }
      await cache.set(key, { at: Date.now(), batchToken }, UPLOAD_MARK_TTL_SECONDS)
    }

    const result: CommissionAuditAnalyzeResult = {
      batchToken,
      expiresAt: Date.now() + PREVIEW_TTL_SECONDS * 1000,
      summary: summarizeAuditRows(preview),
      rows: preview,
      images: auditImages,
      headerImageIndex,
      warnings,
      poolTruncated: pool.poolTruncated,
      pool: pool.info,
    }

    const cached: CachedPreview = { managerId: input.managerId, createdAt: Date.now(), rows: preview }
    await cache.set(previewCacheKey(input.managerId, batchToken), cached, PREVIEW_TTL_SECONDS)

    logger.info('[佣金AI审单] 预览生成完成', {
      managerId: input.managerId,
      batchToken,
      images: auditImages.length,
      rows: preview.length,
      summary: result.summary,
    })
    return result
  }

  /**
   * 粘贴 / CSV 导入：不经过 OCR，直接把表格文本解析成审单行，
   * 后面完全复用同一套匹配、预览缓存与确认流程（匹配池同样只读本人名下订单）。
   */
  async analyzeText(input: AnalyzeTextInput): Promise<CommissionAuditAnalyzeResult> {
    const text = String(input.text ?? '')
    if (!text.trim()) throwBadRequest('请粘贴表格内容（Excel 复制的多行文本）或上传 CSV 文件')
    if (text.length > MAX_IMPORT_TEXT) throwBadRequest('导入内容过大，请分批导入（单次最多 2000 行）')

    const source: 'paste' | 'csv' = /\.csv$/i.test(String(input.fileName ?? '')) ? 'csv' : 'paste'
    const parsed = parseTabularText(text, source)
    if (parsed.rows.length === 0) {
      throwBadRequest(parsed.warnings[0] ?? '没有从导入内容中解析出数据行')
    }

    const warnings = [...parsed.warnings]
    const sourceLabel = source === 'csv' ? `CSV「${input.fileName ?? ''}」` : '粘贴的表格文本'
    warnings.push(
      parsed.usedHeader
        ? `已导入${sourceLabel}：按列名解析，共 ${parsed.rows.length} 行`
        : `已导入${sourceLabel}：没有表头，已按值形状推断列，共 ${parsed.rows.length} 行`
    )
    if (parsed.format === 'markdown') warnings.push('识别为 Markdown 表格：已忽略分隔行与空单元格')
    for (const entry of parsed.rows) {
      const feedback = entry.row.feedback ?? ''
      if (isQualifiedFeedback(feedback)) continue
      warnings.push(
        isNoDataFeedback(feedback)
          ? `第 ${entry.row.rowIndex + 1} 行数据反馈为「无数据」，匹配到订单后将预置为驳回`
          : `第 ${entry.row.rowIndex + 1} 行数据反馈为「${feedback}」，不是「合格」，不进入审核`
      )
    }

    const batchToken = randomUUID()
    const parsedRows = parsed.rows.map((entry) => entry.row)
    const pool = await loadAuditPool(input.managerId, parsedRows)
    warnings.push(...pool.warnings)
    const preview = matchCommissionRows(parsedRows, pool.orders, {
      dateWindowDays: readDateWindowDays(),
      ...(pool.poolLimitedNote ? { poolLimitedNote: pool.poolLimitedNote } : {}),
    })
    const result: CommissionAuditAnalyzeResult = {
      batchToken,
      expiresAt: Date.now() + PREVIEW_TTL_SECONDS * 1000,
      summary: summarizeAuditRows(preview),
      rows: preview,
      images: [],
      headerImageIndex: null,
      warnings,
      poolTruncated: pool.poolTruncated,
      pool: pool.info,
    }
    const cached: CachedPreview = { managerId: input.managerId, createdAt: Date.now(), rows: preview }
    await getCacheService().set(previewCacheKey(input.managerId, batchToken), cached, PREVIEW_TTL_SECONDS)
    logger.info('[佣金AI审单] 导入预览生成完成', {
      managerId: input.managerId,
      batchToken,
      source,
      rows: preview.length,
      summary: result.summary,
    })
    return result
  }

  /** 确认执行：只审核操作者勾选且通过二次校验的行 */
  async commit(input: CommitInput): Promise<CommissionAuditCommitResult> {
    const batchToken = String(input.batchToken || '').trim()
    if (!batchToken) throwBadRequest('缺少批次标识，请重新识别')
    if (!Array.isArray(input.rows) || input.rows.length === 0) throwBadRequest('请勾选要审核的行')
    if (input.rows.length > MAX_COMMIT_ROWS) throwBadRequest(`单次最多审核 ${MAX_COMMIT_ROWS} 条`)

    const results: CommissionAuditCommitRowResult[] = []
    let claimed = false

    // 同一经理的提交串行：认领一次预览，避免并发/重复点击重复审核
    await withRedisLock(
      `commission-audit:commit:${input.managerId}`,
      async () => {
        const cache = getCacheService()
        const key = previewCacheKey(input.managerId, batchToken)
        const cached = await cache.getAs(key, toCachedPreview)
        if (!cached || cached.managerId !== input.managerId) return
        await cache.delete(key)
        claimed = true

        const rowMap = new Map(cached.rows.map((row) => [row.rowKey, row]))
        const handled = new Set<string>()

        for (const item of input.rows) {
          const rowKey = String(item.rowKey || '').trim()
          const orderId = String(item.orderId || '').trim()
          if (!rowKey || !orderId) {
            results.push({ rowKey, orderId, ok: false, code: 'FAIL_ROW_INVALID', message: '行标识或订单为空' })
            continue
          }
          if (handled.has(orderId)) {
            results.push({ rowKey, orderId, ok: false, code: 'FAIL_DUPLICATE_ORDER', message: '同一条佣金记录在本批次重复勾选' })
            continue
          }
          const row = rowMap.get(rowKey)
          if (!row) {
            results.push({ rowKey, orderId, ok: false, code: 'FAIL_ROW_NOT_FOUND', message: '预览中不存在该行，请重新识别' })
            continue
          }
          // 只允许审核「该行候选里出现过」的订单：匹配结论来自服务端，前端不能随意指定订单
          const allowed = row.orderId === orderId || row.candidates.some((candidate) => candidate.orderId === orderId)
          if (!allowed) {
            results.push({ rowKey, orderId, ok: false, code: 'FAIL_ORDER_NOT_IN_ROW', message: '该订单不在本行的匹配候选中' })
            continue
          }

          try {
            const order = await readOrder(orderId)
            if (!order) {
              results.push({ rowKey, orderId, ok: false, code: 'FAIL_ORDER_NOT_FOUND', message: '订单不存在或已删除' })
              continue
            }
            // 归属二次校验：manager 只能审自己名下订单
            if (order.managerId !== input.managerId) {
              results.push({ rowKey, orderId, ok: false, code: 'FAIL_FORBIDDEN', message: '无权操作该订单（不属于当前渠道）' })
              continue
            }
            if (order.status !== 'pending') {
              results.push({
                rowKey,
                orderId,
                ok: false,
                code: 'FAIL_STATUS_CHANGED',
                message: `订单状态已变为「${order.status}」，未重复审核`,
              })
              continue
            }

            // 「无数据」的行预置为驳回：走同一条 reviewOrder 驳回链路（回补库存、写审计日志）
            const { action, reason } = reviewActionOf(row)
            const isReject = action === 'reject'
            await orderService.reviewOrder(orderId, {
              action,
              ...(isReject
                ? { reason: reason ?? '无数据' }
                : {
                    // 唯一性已由匹配结论 + 操作者确认决定，这里跳过「同客户同产品」二次拦截
                    force: true,
                  }),
              ...(input.operator ? { operator: input.operator } : {}),
            })
            handled.add(orderId)
            results.push({
              rowKey,
              orderId,
              ok: true,
              code: 'OK',
              message: isReject ? `已驳回（原因：${row.rejectReason || '无数据'}）` : '审核通过',
              action: isReject ? 'reject' : 'approve',
              orderSummary: `${order.userName || '未知客户'} · ${order.productName || '未命名产品'} · ¥${Number(order.productPrice || 0).toFixed(2)}`,
            })
          } catch (error) {
            results.push({
              rowKey,
              orderId,
              ok: false,
              code: 'FAIL_REVIEW',
              message: getErrorMessage(error, '审核失败'),
            })
          }
        }
      },
      { ttlSeconds: 180 }
    )

    if (!claimed) {
      throw new AppError('预览已失效或已被提交，请重新识别后再审核', 409, 409, { reason: 'PREVIEW_EXPIRED' })
    }

    const success = results.filter((row) => row.ok).length
    logger.info('[佣金AI审单] 提交完成', {
      managerId: input.managerId,
      batchToken,
      success,
      failed: results.length - success,
    })
    return { results, summary: { success, failed: results.length - success } }
  }
}

export const commissionAuditService = new CommissionAuditService()
