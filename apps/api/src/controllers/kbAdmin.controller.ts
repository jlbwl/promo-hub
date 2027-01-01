import type { Request, Response } from 'express'
import { parsePageSize } from '../utils/pagination.js'
import { AppError, ErrorCode, HttpStatus } from '@promo/shared'
import { sendSuccess } from '../utils/response.js'
import {
  fetchKbEntries,
  fetchKbVersion,
  fetchKbVersions,
  publishKb,
  updateKbEntry,
  type KbEntryPatch,
} from '../services/growthKbClient.js'

/**
 * AI 答疑知识库维护（仅管理员）。
 *
 * promo 不直连 growth 的库：所有读写都经 `/internal/v1/kb/*`（HMAC）转发，
 * 因此这里只做参数形状校验与操作人透传，业务校验（禁写规则）由 growth 统一执行。
 */

const ENTRY_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/

function operatorOf(req: Request): string {
  // 不把手机号写进 growth 库：优先昵称，其次内部 id
  return req.user?.nickname || req.user?.id || 'admin'
}

function readStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new AppError(`${field} 必须是字符串数组`, ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  return value as string[]
}

function readPatch(body: unknown): KbEntryPatch {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('请求体必须是 JSON 对象', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  const source = body as Record<string, unknown>
  const patch: KbEntryPatch = {}
  for (const field of ['title', 'body', 'source'] as const) {
    if (field in source) {
      if (typeof source[field] !== 'string') {
        throw new AppError(`${field} 必须是字符串`, ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      }
      patch[field] = source[field] as string
    }
  }
  if ('domains' in source) patch.domains = readStringArray(source.domains, 'domains')
  if ('keywords' in source) patch.keywords = readStringArray(source.keywords, 'keywords')
  if ('enabled' in source) {
    if (typeof source.enabled !== 'boolean') {
      throw new AppError('enabled 必须是布尔值', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }
    patch.enabled = source.enabled
  }
  if (Object.keys(patch).length === 0) {
    throw new AppError('没有可更新的字段', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  return patch
}

function readEntryId(req: Request): string {
  const entryId = String(req.params.entryId || '')
  if (!ENTRY_ID_PATTERN.test(entryId)) {
    throw new AppError('条目 id 不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  return entryId
}

/** GET /admin/kb/entries */
export async function listKbEntries(_req: Request, res: Response): Promise<void> {
  const data = await fetchKbEntries()
  sendSuccess(res, data, 'ok')
}

/** PUT /admin/kb/entries/:entryId */
export async function updateKbEntryHandler(req: Request, res: Response): Promise<void> {
  const entryId = readEntryId(req)
  const patch = readPatch(req.body)
  const entry = await updateKbEntry(entryId, patch, operatorOf(req))
  sendSuccess(res, entry, '已保存（未发布不影响线上）')
}

/** POST /admin/kb/publish */
export async function publishKbHandler(req: Request, res: Response): Promise<void> {
  const body = (req.body || {}) as Record<string, unknown>
  const note = body.note === undefined ? '' : String(body.note)
  if (note.length > 255) {
    throw new AppError('发布说明最多 255 字符', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  const result = await publishKb(operatorOf(req), note)
  sendSuccess(res, result, '已发布，线上立即生效')
}

/** GET /admin/kb/versions */
export async function listKbVersions(req: Request, res: Response): Promise<void> {
  const limit = parsePageSize(req.query.limit, 20)
  const versions = await fetchKbVersions(limit)
  sendSuccess(res, { versions }, 'ok')
}

/** GET /admin/kb/versions/:version */
export async function getKbVersion(req: Request, res: Response): Promise<void> {
  const version = String(req.params.version || '')
  if (!/^kb-\d{4}-\d{2}-\d{2}\.\d+$/.test(version)) {
    throw new AppError('版本号不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  const detail = await fetchKbVersion(version)
  sendSuccess(res, detail, 'ok')
}
