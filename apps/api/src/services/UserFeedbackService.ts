import { AppError, ErrorCode, HttpStatus } from '@promo/shared'
import {
  countAdminFeedback,
  countUnreadFeedback,
  findFeedbackById,
  insertFeedback,
  listAdminFeedback,
  updateFeedbackStatus,
  type FeedbackStatus,
  type FeedbackSubmitterRole,
  type UserFeedbackListParams,
  type UserFeedbackRow,
} from '../data/userFeedback.js'
import { readUser } from '../data/user.js'
import { readEmployeeById } from '../data/employee.js'
import type { AuthUser } from '../middleware/auth.js'

const STATUSES: FeedbackStatus[] = ['unread', 'processed']
const MIN_CONTENT_LENGTH = 5
const MAX_CONTENT_LENGTH = 1000

interface SubmitterSnapshot {
  submitterId: string
  submitterRole: FeedbackSubmitterRole
  submitterName: string
  submitterPhone: string
  teamName: string
}

function newId(): string {
  return `fb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

function badRequest(message: string): never {
  throw new AppError(message, ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
}

function notFound(message: string): never {
  throw new AppError(message, ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND)
}

/** 字符串字段：去空白 + 长度上限 */
function readText(value: unknown, label: string, maxLength: number, required = false): string {
  if (value === undefined || value === null) {
    if (required) badRequest(`${label}不能为空`)
    return ''
  }
  if (typeof value !== 'string') badRequest(`${label}格式不正确`)
  const text = value.trim()
  if (required && !text) badRequest(`${label}不能为空`)
  if (text.length > maxLength) badRequest(`${label}不能超过 ${maxLength} 个字符`)
  return text
}

/**
 * 意见反馈业务规则：
 * - 正文 5~1000 字，纯文本存储；
 * - 提交时按登录身份回查 users / employees 做快照（Token 内没有昵称与团队名）；
 * - 查询失败或游客一律降级 guest，不因身份缺失阻断提交；
 * - 后台只允许 unread / processed 互相切换。
 */
export class UserFeedbackService {
  /** 公开提交：登录与否都能提交，登录态尽量补齐身份快照 */
  async create(raw: Record<string, unknown>, user?: AuthUser): Promise<UserFeedbackRow> {
    const content = readText(raw.content, '反馈内容', MAX_CONTENT_LENGTH, true)
    if (content.length < MIN_CONTENT_LENGTH) {
      badRequest(`反馈内容至少 ${MIN_CONTENT_LENGTH} 个字`)
    }
    const contact = readText(raw.contact, '联系方式', 100)
    const source = readText(raw.source, '来源', 50) || 'banner'

    const snapshot = await this.resolveSnapshot(user)
    return insertFeedback(newId(), {
      content,
      contact,
      source,
      ...snapshot,
    })
  }

  async list(params: {
    status?: string
    keyword?: string
    page?: number
    pageSize?: number
  }): Promise<{ list: UserFeedbackRow[]; total: number }> {
    const status = this.readListStatus(params.status)
    const query: UserFeedbackListParams = {
      status,
      keyword: params.keyword,
      page: params.page,
      pageSize: params.pageSize,
    }
    const [list, total] = await Promise.all([
      listAdminFeedback(query),
      countAdminFeedback(query),
    ])
    return { list, total }
  }

  async setStatus(id: string, status: unknown, adminName: string): Promise<UserFeedbackRow> {
    if (typeof status !== 'string' || !STATUSES.includes(status as FeedbackStatus)) {
      badRequest('状态只能切换为未读或已处理')
    }
    const current = await findFeedbackById(id)
    if (!current) notFound('反馈不存在')
    if (current.status === status) return current

    const updated = await updateFeedbackStatus(id, status as FeedbackStatus, adminName)
    if (!updated) notFound('反馈不存在')
    return updated
  }

  async countUnread(): Promise<number> {
    return countUnreadFeedback()
  }

  private readListStatus(value: unknown): FeedbackStatus | 'all' {
    if (value === undefined || value === null || value === '' || value === 'all') return 'all'
    if (typeof value !== 'string' || !STATUSES.includes(value as FeedbackStatus)) {
      badRequest('状态筛选取值不正确')
    }
    return value as FeedbackStatus
  }

  /** 按登录身份回查快照；游客/账号缺失降级 guest，绝不 500 */
  private async resolveSnapshot(user?: AuthUser): Promise<SubmitterSnapshot> {
    const guest: SubmitterSnapshot = {
      submitterId: '',
      submitterRole: 'guest',
      submitterName: '',
      submitterPhone: '',
      teamName: '',
    }
    if (!user || !user.id) return guest

    if (user.role === 'user') {
      const account = await readUser(user.id)
      if (!account) return { ...guest, submitterPhone: user.phone || '' }
      return {
        submitterId: account.id,
        submitterRole: 'user',
        submitterName: account.nickname || '',
        submitterPhone: account.phone || user.phone || '',
        teamName: account.teamName || '',
      }
    }

    if (user.role === 'employee') {
      const employee = await readEmployeeById(user.id)
      // 员工团队名取主账户（userId 指向团队主账户）
      const owner = user.userId ? await readUser(user.userId) : null
      return {
        submitterId: user.id,
        submitterRole: 'employee',
        submitterName: employee?.nickname || '',
        submitterPhone: employee?.phone || user.phone || '',
        teamName: owner?.teamName || '',
      }
    }

    return guest
  }
}

export const userFeedbackService = new UserFeedbackService()
