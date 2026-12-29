/**
 * .docx 解析：正文段落 + 内嵌二维码链接
 *
 * docx 本质是 ZIP：正文在 word/document.xml（<w:p> 段落 / <w:t> 文本），
 * 图片在 word/media/ 下。这里只取业务需要的两部分，不做完整 OOXML 解析：
 * - 段落文本：按 <w:p> 切分，段落内 <w:t> 拼接，解码 XML 实体；
 * - 二维码：取首张可解码图片（真实样本为 200x200 PNG），sharp 解码为 RGBA 后交给 jsQR；
 *   小尺寸二维码放大 2/3 倍再试，提升识别率。
 *
 * 文件不落盘（multer 内存 buffer），也不写入 /uploads（该目录只允许图片白名单）。
 */
import JSZip from 'jszip'
import sharp from 'sharp'
import jsQRModule from 'jsqr'
import type { Options, QRCode } from 'jsqr'
import { decodeXmlEntities, normalizeCellText } from './aiWorkbench/text.js'
import { extractLegacyDocImages } from './legacyDocImages.js'
import logger from './logger.js'

// jsqr 为 CJS（module.exports = 解码函数），Node16 模块解析下默认导入的类型是命名空间，
// 这里显式收敛为可调用签名
type JsQrDecoder = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: Options
) => QRCode | null
const decodeQr = jsQRModule as unknown as JsQrDecoder

/** 单张内嵌图片大小上限（超过忽略，避免内存放大） */
const MAX_MEDIA_BYTES = 6 * 1024 * 1024
/** 二维码解码像素上限 */
const MAX_DECODE_PIXELS = 16_000_000
/**
 * 「码候选」图片的尺寸/比例预筛：二维码与小程序码在资料里都是近正方形的小图，
 * 整页手机截图是长条。先按比例/尺寸筛、再解码，既省掉大量无谓解码，也避免把
 * 截图误当成码。超出该范围的真实二维码（超大图）本次不识别，行为与旧版一致。
 */
const CODE_ASPECT_MIN = 0.85
const CODE_ASPECT_MAX = 1.35
const CODE_MAX_SIDE = 900
const CODE_MAX_AREA = 640_000
/** 图片前后段落里出现这些词，才把「解不出网址的近正方形小图」当作码（小程序码） */
const CODE_CONTEXT_PATTERN = /扫码|扫描|识别|小程序/
/** 辅助码（下载软件、改 IP 等前置步骤）关键词 */
const AUX_QR_PATTERN = /下载|安装|幻影|分身/
/** 做单码（开户）关键词 */
const TASK_QR_PATTERN = /开户|开通|办理|进件|小程序/

/** 二维码在业务流程里的用途：task=做单入口，aux=辅助前置步骤，unknown=判断不出 */
export type QrRole = 'task' | 'aux' | 'unknown'
/** 码类型：标准二维码可解出网址；微信小程序码解不出网址 */
export type QrKind = 'qr' | 'miniprogram' | 'unknown'

/** 资料里的一个二维码/小程序码 */
export interface DocxQrEntry {
  /** 文档中的先后顺序（1 起，按 document.xml 的 r:embed 顺序，不是文件名顺序） */
  order: number
  /** word/media 下的文件名 */
  mediaName: string
  width: number
  height: number
  kind: QrKind
  role: QrRole
  /** 展示用标签：下载幻影分身 / 去开户 / 链接1 */
  label: string
  /** 解出的网址；小程序码为空串 */
  url: string
  /** 判定用途依据的上下文（前一段 + 本段正文） */
  context: string
}

export interface DocxContent {
  /** 正文段落（已去重空段落） */
  paragraphs: string[]
  /** 二维码解码出的链接，未识别到为空串 */
  link: string
  /**
   * 资料里识别到的二维码/小程序码（按文档顺序）。
   * 数量 >= 2 才代表「一份资料挂多个码」；单码资料与旧版行为完全一致。
   */
  qrEntries: DocxQrEntry[]
  /**
   * 正文里出现的 http(s) 地址（含 INCLUDEPICTURE 等域代码、外链图片关系）。
   * 只作提示：真实样本里这类地址是「二维码图片地址」而不是做单链接，绝不能直接入库。
   */
  linkHints: string[]
  /** 二维码相关的可读提示（矢量图/外链图片等无法自动识别的场景） */
  warnings: string[]
}

const PARAGRAPH_PATTERN = /<w:p[ >][\s\S]*?<\/w:p>/g
const TEXT_PATTERN = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g
const INSTR_TEXT_PATTERN = /<w:instrText(?:\s[^>]*)?>([\s\S]*?)<\/w:instrText>/g
const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gi
/** word/media 下所有资源都尝试解码（tif/webp 等 sharp 能读的都覆盖） */
const MEDIA_PATTERN = /^word\/media\/[^/]+$/i
/** 矢量图 sharp 读不了，直接跳过并给出提示，不做无谓解码 */
const VECTOR_MEDIA_PATTERN = /\.(wmf|emf|svg|svgz)$/i
const RELS_ENTRY = 'word/_rels/document.xml.rels'
const EXTERNAL_TARGET_PATTERN = /Target="(https?:\/\/[^"]+)"[^>]*TargetMode="External"|TargetMode="External"[^>]*Target="(https?:\/\/[^"]+)"/gi
/** 段落内嵌图片的关系 id（<a:blip r:embed="rIdN">） */
const EMBED_PATTERN = /r:embed="([^"]+)"/g
/** rels 里的单条关系（属性顺序不固定，逐个取） */
const RELATIONSHIP_PATTERN = /<Relationship\b([^>]*)\/?>/gi

/** 提取 document.xml 中的段落文本 */
export function extractParagraphs(documentXml: string): string[] {
  const paragraphs: string[] = []
  for (const match of documentXml.matchAll(PARAGRAPH_PATTERN)) {
    const paragraph = match[0]
    let text = ''
    for (const textMatch of paragraph.matchAll(TEXT_PATTERN)) {
      text += textMatch[1]
    }
    const normalized = normalizeCellText(decodeXmlEntities(text))
    if (normalized) paragraphs.push(normalized)
  }
  return paragraphs
}

/**
 * 提取正文里的 http(s) 地址（<w:t> 与域代码 <w:instrText> 都看）。
 * 只用于「疑似二维码图片地址」的提示，不参与做单链接判定。
 */
export function extractLinkHints(documentXml: string): string[] {
  const found = new Set<string>()
  const push = (raw: string): void => {
    for (const url of decodeXmlEntities(raw).match(URL_PATTERN) ?? []) {
      const cleaned = url.replace(/[),.;，。；]+$/, '')
      if (/^https?:\/\//i.test(cleaned)) found.add(cleaned)
    }
  }
  for (const match of documentXml.matchAll(INSTR_TEXT_PATTERN)) push(match[1])
  for (const match of documentXml.matchAll(TEXT_PATTERN)) push(match[1])
  return [...found]
}

/**
 * 提取外链图片地址：LibreOffice 把「链接图片（INCLUDEPICTURE）」导出成
 * <a:blip r:link> + TargetMode="External" 的图片关系，此时 word/media 里没有图。
 */
export function extractExternalImageTargets(relsXml: string): string[] {
  const found = new Set<string>()
  for (const match of relsXml.matchAll(EXTERNAL_TARGET_PATTERN)) {
    const url = decodeXmlEntities(match[1] || match[2] || '').trim()
    if (url) found.add(url.replace(/[),.;，。；]+$/, ''))
  }
  return [...found]
}

/** 段落（含该段落内嵌图片的关系 id），用于按文档顺序定位图片 */
export interface ParagraphBlock {
  text: string
  /** 段落内 r:embed 的关系 id，按出现顺序 */
  embeds: string[]
}

/** 按文档顺序取段落文本与内嵌图片关系 id */
export function extractParagraphBlocks(documentXml: string): ParagraphBlock[] {
  const blocks: ParagraphBlock[] = []
  for (const match of documentXml.matchAll(PARAGRAPH_PATTERN)) {
    const paragraph = match[0]
    let text = ''
    for (const textMatch of paragraph.matchAll(TEXT_PATTERN)) {
      text += textMatch[1]
    }
    const embeds: string[] = []
    for (const embedMatch of paragraph.matchAll(EMBED_PATTERN)) {
      embeds.push(embedMatch[1])
    }
    blocks.push({ text: normalizeCellText(decodeXmlEntities(text)), embeds })
  }
  return blocks
}

/**
 * 图片关系映射：rId → zip 内的图片路径（word/media/xxx）。
 * 只收 image 关系，且 Target 必须是 media/ 下的内嵌资源（外链图片没有本地图可解）。
 */
export function extractImageRelations(relsXml: string): Map<string, string> {
  const relations = new Map<string, string>()
  for (const match of relsXml.matchAll(RELATIONSHIP_PATTERN)) {
    const attrs = match[1] ?? ''
    const type = /Type="([^"]*)"/.exec(attrs)?.[1] ?? ''
    if (!/\/image$/.test(type)) continue
    const id = /Id="([^"]*)"/.exec(attrs)?.[1] ?? ''
    const target = /Target="([^"]*)"/.exec(attrs)?.[1] ?? ''
    if (!id || !target) continue
    const path = target.startsWith('word/') ? target : `word/${target.replace(/^\//, '')}`
    if (MEDIA_PATTERN.test(path)) relations.set(id, path)
  }
  return relations
}

/** 图片尺寸 + 二维码解码结果；不是「码候选」时返回 null（不进入 entries） */
async function probeCodeImage(
  buffer: Buffer
): Promise<{ width: number; height: number; url: string } | null> {
  let width = 0
  let height = 0
  try {
    const metadata = await sharp(buffer).metadata()
    width = metadata.width ?? 0
    height = metadata.height ?? 0
  } catch {
    return null
  }
  if (!width || !height) return null
  const aspect = width / height
  if (aspect < CODE_ASPECT_MIN || aspect > CODE_ASPECT_MAX) return null
  if (Math.max(width, height) > CODE_MAX_SIDE) return null
  if (width * height > CODE_MAX_AREA) return null
  const url = await decodeQrFromImage(buffer)
  return { width, height, url }
}

/**
 * 按上下文判定码的用途。
 * 小程序码一律按做单入口（下载类入口不可能是小程序码）；其余看前后段落关键词，
 * 两类关键词同时出现或都没有时判为 unknown，交给经理在预览里确认。
 */
export function classifyQrRole(
  context: string,
  kind: QrKind,
  order: number
): { role: QrRole; label: string } {
  if (kind === 'miniprogram') return { role: 'task', label: '去开户' }
  const hasAux = AUX_QR_PATTERN.test(context)
  const hasTask = TASK_QR_PATTERN.test(context)
  if (hasAux && !hasTask) return { role: 'aux', label: '下载幻影分身' }
  if (hasTask && !hasAux) return { role: 'task', label: '去开户' }
  return { role: 'unknown', label: `链接${order}` }
}

/**
 * 按文档顺序提取二维码/小程序码。
 * 顺序取自 document.xml 的 r:embed（经 rels 映射到 word/media），
 * 与 word/media 的文件名字典序无关——旧版按文件名排序取「第一个」，会取错码。
 */
export async function extractQrEntries(input: {
  documentXml: string
  relsXml: string
  readMedia: (mediaName: string) => Promise<Buffer | null>
}): Promise<DocxQrEntry[]> {
  const blocks = extractParagraphBlocks(input.documentXml)
  const relations = extractImageRelations(input.relsXml)
  const entries: DocxQrEntry[] = []
  const handled = new Set<string>()

  for (const [index, block] of blocks.entries()) {
    for (const rId of block.embeds) {
      const mediaName = relations.get(rId)
      if (!mediaName || handled.has(mediaName)) continue
      handled.add(mediaName)
      const buffer = await input.readMedia(mediaName)
      if (!buffer || buffer.length === 0 || buffer.length > MAX_MEDIA_BYTES) continue
      const probe = await probeCodeImage(buffer)
      // 不是码候选（长截图等）：不参与，保持旧版行为
      if (!probe) continue
      // 前后段落文本作为用途上下文：二维码说明通常写在图片上方
      const context = normalizeCellText(
        [blocks[index - 1]?.text ?? '', block.text].filter(Boolean).join(' ')
      )
      const kind: QrKind = probe.url ? 'qr' : CODE_CONTEXT_PATTERN.test(context) ? 'miniprogram' : 'unknown'
      // 解不出网址、上下文也没有扫码/小程序线索：按截图处理，不计入码
      if (!probe.url && kind === 'unknown') continue
      const { role, label } = classifyQrRole(context, kind, entries.length + 1)
      entries.push({
        order: entries.length + 1,
        mediaName,
        width: probe.width,
        height: probe.height,
        kind,
        role,
        label,
        url: probe.url,
        context
      })
    }
  }
  return entries
}

/**
 * 读取 .docx 里指定的一张内嵌图片（用于把小程序码原图落盘）。
 * 解析阶段不把图片字节放进 DocxContent：避免缓存/响应里出现二进制。
 */
export async function readDocxMedia(buffer: Buffer, mediaName: string): Promise<Buffer | null> {
  try {
    const zip = await JSZip.loadAsync(buffer)
    const file = zip.files[mediaName]
    if (!file || file.dir) return null
    const data = Buffer.from(await file.async('uint8array'))
    if (data.length === 0 || data.length > MAX_MEDIA_BYTES) return null
    return data
  } catch {
    return null
  }
}

/** 逐个图片尝试解码，返回第一个成功结果 */
export async function decodeQrFromImages(images: Buffer[]): Promise<string> {
  for (const image of images) {
    if (!image || image.length === 0 || image.length > MAX_MEDIA_BYTES) continue
    const link = await decodeQrFromImage(image)
    if (link) return link
  }
  return ''
}

/** 从图片 buffer 解码二维码（原图 → 2x → 3x 放大） */
export async function decodeQrFromImage(buffer: Buffer): Promise<string> {
  let width = 0
  let height = 0
  try {
    const metadata = await sharp(buffer).metadata()
    width = metadata.width ?? 0
    height = metadata.height ?? 0
  } catch {
    return ''
  }
  if (!width || !height || width * height > MAX_DECODE_PIXELS) return ''

  const scales = [1, 2, 3]
  for (const scale of scales) {
    const pixels = width * height * scale * scale
    if (pixels > MAX_DECODE_PIXELS) continue
    try {
      let pipeline = sharp(buffer).ensureAlpha()
      if (scale > 1) pipeline = pipeline.resize({ width: Math.round(width * scale) })
      const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true })
      const code = decodeQr(new Uint8ClampedArray(data), info.width, info.height, {
        inversionAttempts: 'attemptBoth'
      })
      if (code?.data) {
        const text = String(code.data).trim()
        if (text) return text
      }
    } catch (error) {
      logger.warn('[AI 工作台] 二维码解码失败', { scale, error: (error as Error)?.message })
    }
  }
  return ''
}

/**
 * 转换后没解出二维码时回到源文件兜底。
 *
 * 券商资料里的二维码基本都是「链接图片」（INCLUDEPICTURE 指向麦客 PNG），
 * LibreOffice 转 .docx 会把它导出成外部引用（word/media 为空），但 Word/WPS 保存的
 * 缓存原图仍完整躺在 .doc 的 Data 流里，直接从 OLE 流里取原图解码即可。
 */
export async function recoverLinkFromSourceDocument(
  source: Buffer,
  currentLink: string
): Promise<string> {
  if (currentLink) return currentLink
  const images = extractLegacyDocImages(source)
  if (images.length === 0) return ''
  const link = await decodeQrFromImages(images)
  if (link) {
    logger.info('[AI 工作台] 已从 .doc 原始缓存图片解码出二维码链接', { images: images.length })
  }
  return link
}

/**
 * 读取 .docx 内容。非 ZIP/缺少 document.xml 时抛错（由调用方按单文件失败处理）。
 */
export async function readDocxContent(buffer: Buffer): Promise<DocxContent> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buffer)
  } catch {
    throw new Error('文件不是有效的 .docx（ZIP 解析失败）')
  }

  // 直接取 files 映射：JSZip 的 file() 按路径清洗后查找，部分 docx 的内嵌资源会查不到
  const entry = zip.files['word/document.xml']
  if (!entry || entry.dir) throw new Error('文档缺少 word/document.xml，可能不是 .docx 文件')

  const documentXml = await entry.async('string')
  const paragraphs = extractParagraphs(documentXml)
  const linkHints = extractLinkHints(documentXml)
  const warnings: string[] = []

  // 外链图片关系：链接图片导出后 word/media 为空，这里补上「图片地址」提示
  const relsEntry = zip.files[RELS_ENTRY]
  let relsXml = ''
  if (relsEntry && !relsEntry.dir) {
    try {
      relsXml = await relsEntry.async('string')
      for (const url of extractExternalImageTargets(relsXml)) {
        if (!linkHints.includes(url)) linkHints.push(url)
      }
    } catch (error) {
      logger.warn('[AI 工作台] 图片关系读取失败', { error: (error as Error)?.message })
    }
  }

  let link = ''
  const mediaNames = Object.keys(zip.files)
    .filter((name) => MEDIA_PATTERN.test(name) && !zip.files[name].dir)
    .sort()
  let vectorMedia = 0
  for (const name of mediaNames) {
    // 矢量图（EMF/WMF/SVG）sharp 读不了，跳过但记下来，最后给一句明确提示
    if (VECTOR_MEDIA_PATTERN.test(name)) {
      vectorMedia += 1
      continue
    }
    const file = zip.files[name]
    try {
      const data = Buffer.from(await file.async('uint8array'))
      if (data.length === 0 || data.length > MAX_MEDIA_BYTES) continue
      link = await decodeQrFromImage(data)
      if (link) break
    } catch (error) {
      logger.warn('[AI 工作台] 图片读取失败', { name, error: (error as Error)?.message })
    }
  }

  if (!link) {
    if (mediaNames.length === 0 && linkHints.length > 0) {
      warnings.push('资料里的二维码是外链图片（未内嵌），无法自动识别，请人工补充做单链接')
    } else if (vectorMedia > 0 && vectorMedia === mediaNames.length) {
      warnings.push('资料里的二维码是矢量图（EMF/WMF），无法自动识别，请人工补充做单链接')
    } else if (mediaNames.length > 0) {
      warnings.push('资料内嵌图片未识别到二维码，请人工核对做单链接')
    }
  }

  // 按文档顺序再取一次码：只有「多个码」的资料才需要，单码资料直接沿用上面的结果，
  // 保证 link / warnings 与改动前逐字节一致。
  let qrEntries: DocxQrEntry[] = []
  try {
    qrEntries = await extractQrEntries({
      documentXml,
      relsXml,
      readMedia: async (name) => {
        const file = zip.files[name]
        if (!file || file.dir) return null
        return Buffer.from(await file.async('uint8array'))
      }
    })
  } catch (error) {
    logger.warn('[AI 工作台] 按文档顺序提取二维码失败，退回单码结果', {
      error: (error as Error)?.message
    })
  }
  if (qrEntries.length < 2) {
    return { paragraphs, link, linkHints, warnings, qrEntries }
  }

  // ===== 多码资料：只把「做单入口」的码当产品链接，辅助码（下载软件等）不进做单链接 =====
  const taskWithUrl = qrEntries.find((item) => item.role === 'task' && item.url)
  const ambiguous = qrEntries.some((item) => item.role === 'unknown')
  const mainEntry = taskWithUrl ?? (ambiguous ? qrEntries.find((item) => item.url) : undefined)
  const hasMiniprogram = qrEntries.some((item) => item.kind === 'miniprogram')
  link = mainEntry?.url ?? ''
  if (!link) {
    if (hasMiniprogram) {
      warnings.push('资料含微信小程序码（无法解出网址），按扫码入口处理')
    } else if (ambiguous) {
      warnings.push('未能判断二维码用途，请在预览中确认哪一个是做单链接')
    } else {
      warnings.push('未能从二维码中解出做单链接，请人工填写')
    }
  } else if (ambiguous) {
    warnings.push('资料里有多个码且用途无法判断，已按文档顺序取第一个可解出的链接，请在预览中确认')
  }

  return { paragraphs, link, linkHints, warnings, qrEntries }
}
