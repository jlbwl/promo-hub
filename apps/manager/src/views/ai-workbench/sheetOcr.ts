/**
 * AI 工作台：价格表本地 OCR（tesseract.js）
 *
 * 服务端阿里云 OCR 未配置或未返回表格结构时，前端在浏览器内识别价格表，
 * 产出「词 + 包围盒」再交给后端解析（列/行结构与云端识别完全同构）。
 * worker / wasm / 中文语言包均已自托管（public/tess、public/tessdata），不依赖外部 CDN。
 */
import { createWorker, type Worker } from 'tesseract.js'
import { logger } from '@promo/shared/utils/logger'

/** 与后端 SheetOcrPayload 一致 */
export interface OcrWord {
  text: string
  x0: number
  y0: number
  x1: number
  y1: number
  confidence?: number
}

export interface SheetOcrPayload {
  width?: number
  height?: number
  words: OcrWord[]
}

const BASE_URL = import.meta.env.BASE_URL
const TESS_WORKER_PATH = `${BASE_URL}tess/worker.min.js`
const TESS_CORE_PATH = `${BASE_URL}tess/core`
const TESS_LANG_PATH = `${BASE_URL}tessdata`

/** 识别超大截图时按最大宽度缩放（保持列比例，不影响解析） */
const MAX_WIDTH = 2200
/**
 * 小图放大下限：手机截图常见 1000-1100px 宽，中文表头只有 16-18px 高，
 * chi_sim 在这个字号上错字率极高（实测产品名全错），先放大再识别。
 */
const MIN_WIDTH = 1400
/** 放大倍数上限（放太大只会变慢，识别率不再提升） */
const MAX_UPSCALE = 2
/** 背景饱和度过高（黄/绿/蓝表格底色）时才二值化；白底价格表保持灰度，避免削掉细笔画 */
const BINARIZE_SATURATION = 0.12

export type SheetOcrProgress = (percent: number, status: string) => void

let workerPromise: Promise<Worker> | null = null

const LOADING_STAGES: Record<string, string> = {
  'loading tesseract core': '加载识别引擎',
  'initializing tesseract': '初始化识别引擎',
  'loading language traineddata': '加载中文语言包',
  'initializing api': '初始化识别接口'
}

async function getWorker(onProgress?: SheetOcrProgress): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker('chi_sim', 1, {
      workerPath: TESS_WORKER_PATH,
      corePath: TESS_CORE_PATH,
      langPath: TESS_LANG_PATH,
      logger: (message) => {
        if (message.status === 'recognizing text') {
          onProgress?.(10 + Math.round(message.progress * 85), '识别价格表文字')
          return
        }
        const label = LOADING_STAGES[message.status]
        if (label) onProgress?.(Math.round(message.progress * 10), label)
      }
    }).catch((error) => {
      workerPromise = null
      throw error
    })
  }
  return workerPromise
}

/** 灰度直方图的指定分位值（用于对比度拉伸的上下限） */
function percentile(histogram: number[], total: number, ratio: number): number {
  const target = total * ratio
  let acc = 0
  for (let value = 0; value < 256; value += 1) {
    acc += histogram[value]
    if (acc >= target) return value
  }
  return 255
}

/** 大津法阈值：彩色表格底（黄/绿/蓝）二值化后表格线与文字对比最强 */
function otsuThreshold(histogram: number[], total: number): number {
  let sum = 0
  for (let value = 0; value < 256; value += 1) sum += value * histogram[value]
  let sumBack = 0
  let weightBack = 0
  let best = 0
  let threshold = 128
  for (let value = 0; value < 256; value += 1) {
    weightBack += histogram[value]
    if (weightBack === 0) continue
    const weightFore = total - weightBack
    if (weightFore <= 0) break
    sumBack += value * histogram[value]
    const meanBack = sumBack / weightBack
    const meanFore = (sum - sumBack) / weightFore
    const between = weightBack * weightFore * (meanBack - meanFore) * (meanBack - meanFore)
    if (between > best) {
      best = between
      threshold = value
    }
  }
  return threshold
}

/**
 * OCR 前处理（就地改写像素）：
 * 1) 灰度化——彩色表格底会让 chi_sim 的二值化分布跑偏；
 * 2) 2%/98% 分位对比度拉伸——截图常有低对比度灰字；
 * 3) 仅在背景明显带色时二值化——白底价格表保持灰度，避免细笔画被削断。
 */
function enhanceForOcr(image: ImageData): void {
  const data = image.data
  const total = data.length / 4
  const histogram = new Array<number>(256).fill(0)
  let saturationSum = 0
  let samples = 0
  for (let index = 0; index < data.length; index += 4) {
    const red = data[index]
    const green = data[index + 1]
    const blue = data[index + 2]
    if ((index >> 2) % 97 === 0) {
      const max = Math.max(red, green, blue)
      const min = Math.min(red, green, blue)
      saturationSum += max === 0 ? 0 : (max - min) / max
      samples += 1
    }
    const gray = Math.round(0.299 * red + 0.587 * green + 0.114 * blue)
    data[index] = gray
    data[index + 1] = gray
    data[index + 2] = gray
    histogram[gray] += 1
  }

  const low = percentile(histogram, total, 0.02)
  const high = percentile(histogram, total, 0.98)
  const span = Math.max(1, high - low)
  const stretched = new Array<number>(256).fill(0)
  for (let index = 0; index < data.length; index += 4) {
    const value = Math.min(255, Math.max(0, Math.round(((data[index] - low) * 255) / span)))
    data[index] = value
    data[index + 1] = value
    data[index + 2] = value
    stretched[value] += 1
  }

  const saturation = samples === 0 ? 0 : saturationSum / samples
  if (saturation < BINARIZE_SATURATION) return
  const threshold = otsuThreshold(stretched, total)
  for (let index = 0; index < data.length; index += 4) {
    const value = data[index] > threshold ? 255 : 0
    data[index] = value
    data[index + 1] = value
    data[index + 2] = value
  }
}

/**
 * 图片预处理：小图放大 + 放大/缩小到识别友好尺寸，再做灰度/对比度/按需二值化。
 * 只在浏览器里跑（单测环境没有 canvas 时原样返回）。
 */
async function normalizeImage(file: File, onProgress?: SheetOcrProgress): Promise<Blob> {
  if (typeof document === 'undefined') return file
  const bitmap = await createImageBitmap(file)
  // 小图先放大（最多 2 倍），大图按最大宽度缩小；两者都受 MAX_WIDTH 约束
  const scale =
    bitmap.width < MIN_WIDTH
      ? Math.min(MAX_UPSCALE, MAX_WIDTH / bitmap.width)
      : Math.min(1, MAX_WIDTH / bitmap.width)
  const width = Math.round(bitmap.width * scale)
  const height = Math.round(bitmap.height * scale)
  onProgress?.(5, scale > 1 ? '放大小图' : scale < 1 ? '压缩图片' : '预处理价格表')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    bitmap.close()
    return file
  }
  ctx.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  try {
    const imageData = ctx.getImageData(0, 0, width, height)
    enhanceForOcr(imageData)
    ctx.putImageData(imageData, 0, 0)
  } catch (error) {
    // 跨域/内存受限时退回未增强的图像，识别效果差总比整批失败好
    logger.warn('[AI 工作台] 价格表预处理失败，使用原始图像识别', { error: (error as Error)?.message })
  }
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((result) => resolve(result), 'image/png')
  })
  return blob ?? file
}

/**
 * 本地识别价格表，返回词级包围盒。
 * 识别失败抛错，由调用方提示用户重试或改用更清晰的截图。
 */
export async function recognizeSheetLocally(
  file: File,
  onProgress?: SheetOcrProgress
): Promise<SheetOcrPayload> {
  const blob = await normalizeImage(file, onProgress)
  const worker = await getWorker(onProgress)
  const result = await worker.recognize(blob, {}, { text: true, blocks: true })
  const data = result.data as unknown as {
    blocks?: Array<{
      paragraphs?: Array<{ lines?: Array<{ words?: Array<{ text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }> }> }>
    }>
  }

  const words: OcrWord[] = []
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        for (const word of line.words ?? []) {
          const text = String(word.text ?? '').trim()
          if (!text) continue
          words.push({
            text,
            x0: word.bbox.x0,
            y0: word.bbox.y0,
            x1: word.bbox.x1,
            y1: word.bbox.y1,
            confidence: Math.round(word.confidence)
          })
        }
      }
    }
  }

  if (words.length === 0) {
    logger.warn('[AI 工作台] 本地 OCR 未识别到文字')
    throw new Error('未能识别价格表文字，请换一张更清晰的截图')
  }

  onProgress?.(100, '识别完成')
  return { words }
}
