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

/** 图片按最大宽度缩放（仅用于减小 OCR 压力，列结构与原图一致） */
async function normalizeImage(file: File, onProgress?: SheetOcrProgress): Promise<Blob> {
  if (typeof document === 'undefined') return file
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_WIDTH / bitmap.width)
  if (scale >= 1) {
    bitmap.close()
    return file
  }
  onProgress?.(5, '压缩图片')
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    bitmap.close()
    return file
  }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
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
