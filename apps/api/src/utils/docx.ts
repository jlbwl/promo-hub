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
   * 正文里出现的 http(s) 地址（含 INCLUDEPICTURE 等域代码）。
   * 只作提示：真实样本里这类地址是「二维码图片地址」而不是做单链接，绝不能直接入库。
   */
  linkHints: string[]
}

const PARAGRAPH_PATTERN = /<w:p[ >][\s\S]*?<\/w:p>/g
const TEXT_PATTERN = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g
const INSTR_TEXT_PATTERN = /<w:instrText(?:\s[^>]*)?>([\s\S]*?)<\/w:instrText>/g
const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gi
const MEDIA_PATTERN = /^word\/media\/[^/]+\.(png|jpe?g|webp|bmp|gif)$/i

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

  let link = ''
  const mediaNames = Object.keys(zip.files).filter((name) => MEDIA_PATTERN.test(name) && !zip.files[name].dir)
  for (const name of mediaNames) {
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

  return { paragraphs, link, linkHints }
}
