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

export interface DocxContent {
  /** 正文段落（已去重空段落） */
  paragraphs: string[]
  /** 二维码解码出的链接，未识别到为空串 */
  link: string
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
  if (relsEntry && !relsEntry.dir) {
    try {
      const relsXml = await relsEntry.async('string')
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

  return { paragraphs, link, linkHints, warnings }
}
