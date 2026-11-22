import { query, queryOne } from '../db.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { likeContains } from '../utils/like.js'

/**
 * 用户意见反馈持久化。
 *
 * 提交人信息在写入时已做快照，后台列表只读本表，不需要联表；
 * 本期状态只有 unread / processed，processed 可撤销回 unread。
 */
export type FeedbackStatus = 'unread' | 'processed'
export type FeedbackSubmitterRole = 'user' | 'employee' | 'guest'

export interface UserFeedbackRow {
  id: string
  content: string
  contact: string
  submitterId: string
  submitterRole: FeedbackSubmitterRole
  submitterName: string
  submitterPhone: string
  teamName: string
  source: string
  status: FeedbackStatus
  handledBy: string
  handledAt: string | null
  createdAt: string
}

export interface UserFeedbackInput {
  content: string
  contact: string
  submitterId: string
  submitterRole: FeedbackSubmitterRole
  submitterName: string
  submitterPhone: string
  teamName: string
  source: string
}

export interface UserFeedbackListParams {
  status?: FeedbackStatus | 'all'
  keyword?: string
  page?: number
  pageSize?: number
}

const COLUMNS =
  'id, content, contact, submitterId, submitterRole, submitterName, submitterPhone, teamName, source, status, handledBy, handledAt, createdAt'

export async function insertFeedback(id: string, input: UserFeedbackInput): Promise<UserFeedbackRow> {
  await query(
    `INSERT INTO user_feedback
       (id, content, contact, submitterId, submitterRole, submitterName, submitterPhone, teamName, source, status, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread', NOW())`,
    [
      id,
      input.content,
      input.contact,
      input.submitterId,
      input.submitterRole,
      input.submitterName,
      input.submitterPhone,
      input.teamName,
      input.source,
    ]
  )
  const created = await findFeedbackById(id)
  if (!created) throw new Error('反馈创建后读取失败')
  return created
}

function buildFilter(params: UserFeedbackListParams): { where: string; values: unknown[] } {
  const conditions: string[] = []
  const values: unknown[] = []

  if (params.status && params.status !== 'all') {
    conditions.push('status = ?')
    values.push(params.status)
  }
  if (params.keyword) {
    conditions.push(
      "(content LIKE ? ESCAPE '!' OR submitterName LIKE ? ESCAPE '!' OR submitterPhone LIKE ? ESCAPE '!' OR teamName LIKE ? ESCAPE '!' OR contact LIKE ? ESCAPE '!')"
    )
    const kw = likeContains(params.keyword)
    values.push(kw, kw, kw, kw, kw)
  }

  return {
    where: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    values,
  }
}

export async function listAdminFeedback(
  params: UserFeedbackListParams
): Promise<UserFeedbackRow[]> {
  const { where, values } = buildFilter(params)
  const page = parsePage(params.page)
  const pageSize = parsePageSize(params.pageSize, 20)
  const offset = (page - 1) * pageSize

  const rows = (await query(
    `SELECT ${COLUMNS} FROM user_feedback ${where} ORDER BY createdAt DESC, id DESC LIMIT ? OFFSET ?`,
    [...values, pageSize, offset]
  )) as UserFeedbackRow[]
  return rows.map(normalizeRow)
}

export async function countAdminFeedback(params: UserFeedbackListParams): Promise<number> {
  const { where, values } = buildFilter(params)
  const row = (await queryOne(
    `SELECT COUNT(1) AS count FROM user_feedback ${where}`,
    values
  )) as { count: number } | null
  return Number(row?.count) || 0
}

export async function findFeedbackById(id: string): Promise<UserFeedbackRow | null> {
  const row = (await queryOne(`SELECT ${COLUMNS} FROM user_feedback WHERE id = ?`, [id])) as
    | UserFeedbackRow
    | null
  return row ? normalizeRow(row) : null
}

export async function updateFeedbackStatus(
  id: string,
  status: FeedbackStatus,
  handledBy: string
): Promise<UserFeedbackRow | null> {
  // status 已在服务层白名单校验；handledAt 用 NOW() 避免应用与数据库时区不一致
  const handledAtSql = status === 'processed' ? 'NOW()' : 'NULL'
  await query(
    `UPDATE user_feedback SET status = ?, handledBy = ?, handledAt = ${handledAtSql} WHERE id = ?`,
    [status, handledBy, id]
  )
  return findFeedbackById(id)
}

export async function countUnreadFeedback(): Promise<number> {
  const row = (await queryOne(
    "SELECT COUNT(1) AS count FROM user_feedback WHERE status = 'unread'"
  )) as { count: number } | null
  return Number(row?.count) || 0
}

function normalizeRow(row: UserFeedbackRow): UserFeedbackRow {
  return {
    ...row,
    submitterRole: (row.submitterRole || 'guest') as FeedbackSubmitterRole,
    status: (row.status || 'unread') as FeedbackStatus,
    handledAt: row.handledAt || null,
  }
}
