import { callGrowth } from '../internal/growthClient.js'

/**
 * promo → growth 知识库内部接口客户端（HMAC-SHA256，方向与 growth → promo 相反）。
 *
 * 签名、密钥与回环约束统一在 `internal/growthClient.ts`；本模块只声明知识库的
 * 端点形状，供管理端控制器调用。
 */

export interface KbEntry {
  id: string
  title: string
  body: string
  domains: string[]
  keywords: string[]
  source: string
  enabled: boolean
  updatedBy: string
  updatedAt: string
}

export interface KbVersionMeta {
  version: string
  entryCount: number
  note: string
  publishedBy: string
  publishedAt: string
}

export interface KbEntriesResult {
  entries: KbEntry[]
  published: KbVersionMeta | null
  dirty: boolean
}

export interface KbVersionDetail extends KbVersionMeta {
  entries: KbEntry[]
}

export interface KbEntryPatch {
  title?: string
  body?: string
  domains?: string[]
  keywords?: string[]
  source?: string
  enabled?: boolean
}

export function fetchKbEntries(): Promise<KbEntriesResult> {
  return callGrowth<KbEntriesResult>('GET', '/internal/v1/kb/entries')
}

export function updateKbEntry(
  entryId: string,
  patch: KbEntryPatch,
  operator: string
): Promise<KbEntry> {
  return callGrowth<KbEntry>('PUT', `/internal/v1/kb/entries/${encodeURIComponent(entryId)}`, {
    body: { ...patch, operator },
  })
}

export function publishKb(operator: string, note: string): Promise<KbVersionMeta> {
  return callGrowth<KbVersionMeta>('POST', '/internal/v1/kb/publish', {
    body: { operator, note },
  })
}

export async function fetchKbVersions(limit = 20): Promise<KbVersionMeta[]> {
  const data = await callGrowth<{ versions: KbVersionMeta[] }>(
    'GET',
    '/internal/v1/kb/versions',
    { query: { limit } }
  )
  return data.versions
}

export function fetchKbVersion(version: string): Promise<KbVersionDetail> {
  return callGrowth<KbVersionDetail>(
    'GET',
    `/internal/v1/kb/versions/${encodeURIComponent(version)}`
  )
}
