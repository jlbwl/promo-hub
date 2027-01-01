/**
 * CSV 输出工具：防公式注入 + RFC 4180 引号转义。
 * 导出文件统一使用 UTF-8 BOM，避免 Excel 打开中文乱码。
 */

import type { Response } from 'express'
import type { Writable } from 'node:stream'

/** 导出统一响应类型（Excel 识别 UTF-8 需要 charset） */
export const CSV_CONTENT_TYPE = 'text/csv; charset=utf-8'

/** UTF-8 BOM（Excel 识别编码用） */
export const UTF8_BOM = '\uFEFF'

/** Excel/WPS 会执行以这些字符开头的单元格，前置单引号阻断公式注入 */
const FORMULA_PREFIX = /^[=+\-@\t\r]/

/** 空值占位符（- / --）不是公式，保持原样，避免导出里出现 '-- 这种脏值 */
const PLACEHOLDER = /^-{1,2}$/

export function escapeCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  const safe = FORMULA_PREFIX.test(text) && !PLACEHOLDER.test(text) ? `'${text}` : text
  // 始终用双引号包裹，内部双引号按 CSV 规范转义为两个双引号
  return `"${safe.replace(/"/g, '""')}"`
}

export function toCsvLine(cells: unknown[]): string {
  return `${cells.map(escapeCsvCell).join(',')}\r\n`
}

/**
 * 分块写出一段 CSV：写缓冲满时等待 drain 再继续；
 * 客户端断开或流失败时立即 reject，避免导出协程永久等待并继续读取数据库。
 */
export function writeCsvChunk(target: Writable, chunk: string): Promise<void> {
  if (!chunk) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      target.off('drain', onDrain)
      target.off('error', onError)
      target.off('close', onClose)
    }
    const onDrain = (): void => {
      cleanup()
      resolve()
    }
    const onError = (error: Error): void => {
      cleanup()
      reject(error)
    }
    const onClose = (): void => {
      cleanup()
      reject(new Error('CSV 输出流已关闭，导出中止'))
    }

    target.once('drain', onDrain)
    target.once('error', onError)
    target.once('close', onClose)
    if (target.destroyed || target.writableEnded) {
      onClose()
      return
    }

    try {
      if (target.write(chunk)) onDrain()
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

/**
 * 生成 Content-Disposition：过滤引号/换行/反斜杠，防止响应头注入
 * （导出文件名里会拼 query 参数，如 settleStage、payDate）。
 * 纯 ASCII 文件名输出与原实现完全一致；含中文时补 RFC 5987 的 filename*。
 */
export function attachmentHeader(filename: string): string {
  const safe = String(filename || 'export.csv').replace(/["\r\n\\]/g, '_')
  const ascii = safe.replace(/[^\x20-\x7E]/g, '_')
  if (ascii === safe) return `attachment; filename="${safe}"`
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`
}

/** 一次性下发 CSV（结果集已在内存里）：统一 Content-Type 与下载文件名 */
export function sendCsv(res: Response, filename: string, body: string): void {
  res.setHeader('Content-Type', CSV_CONTENT_TYPE)
  res.setHeader('Content-Disposition', attachmentHeader(filename))
  res.send(body)
}

/** 流式下发 CSV：只写响应头，正文由调用方 write/end（保持原有的分块与中断处理） */
export function beginCsvStream(res: Response, filename: string): void {
  res.setHeader('Content-Type', CSV_CONTENT_TYPE)
  res.setHeader('Content-Disposition', attachmentHeader(filename))
}
