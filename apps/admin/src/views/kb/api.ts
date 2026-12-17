/**
 * AI 答疑知识库维护接口（管理端，仅 admin）。
 *
 * 服务端已按 requireAdmin 鉴权，并转发到 growth 的 internal 接口；
 * 前端不直连 growth，也不保存任何密钥。
 */
import { get, post, put } from '@promo/shared/utils/request'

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

export async function fetchKbEntries(): Promise<KbEntriesResult> {
  const res = await get<KbEntriesResult>('/admin/kb/entries')
  return res.data
}

export async function updateKbEntry(entryId: string, patch: KbEntryPatch): Promise<KbEntry> {
  const res = await put<KbEntry>(`/admin/kb/entries/${encodeURIComponent(entryId)}`, patch)
  return res.data
}

export async function publishKb(note: string): Promise<KbVersionMeta> {
  const res = await post<KbVersionMeta>('/admin/kb/publish', { note })
  return res.data
}

export async function fetchKbVersions(limit = 50): Promise<KbVersionMeta[]> {
  const res = await get<{ versions: KbVersionMeta[] }>('/admin/kb/versions', { limit })
  return res.data.versions
}

export async function fetchKbVersion(version: string): Promise<KbVersionDetail> {
  const res = await get<KbVersionDetail>(`/admin/kb/versions/${encodeURIComponent(version)}`)
  return res.data
}
