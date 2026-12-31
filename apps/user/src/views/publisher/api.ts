/**
 * 用户端「我要放单」身份与工作台票据接口。
 *
 * 对应后端 P1 能力（docs/用户端我要放单_实现方案与分析.md §8 P1）：
 * - GET  /publishers/me：未开通 / 已开通 / 已停用三态与名额、产品；
 * - POST /publishers/me/workbench-ticket：本人一次性票据（60 秒、换即删）。
 */
import { get, post } from '@promo/shared/utils/request'

export interface PublisherSelfStatus {
  status: 'none' | 'active' | 'disabled'
  accountType: 'publisher'
  managerId: string
  /** 放单名额（固定 1） */
  quota: number
  /** 已占额产品数（行存在即占额） */
  productCount: number
  product: { id: string; title: string; status: string } | null
  enabledAt: string | null
  disabledAt: string | null
}

export interface WorkbenchTicket {
  ticket: string
  /** 票据有效期（秒） */
  expiresIn: number
}

export async function fetchPublisherSelf(): Promise<PublisherSelfStatus> {
  const res = await get<PublisherSelfStatus>('/publishers/me')
  return res.data
}

export async function createWorkbenchTicket(): Promise<WorkbenchTicket> {
  const res = await post<WorkbenchTicket>('/publishers/me/workbench-ticket')
  return res.data
}
