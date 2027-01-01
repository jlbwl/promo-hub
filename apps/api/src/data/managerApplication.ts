import { randomUUID } from 'node:crypto'
import type { PoolConnection } from 'mysql2/promise'
import { query, queryOne } from '../db.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { likeContains } from '../utils/like.js'

/**
 * 渠道经理入驻申请持久化。
 *
 * 申请人通过公开表单提交营业执照、法人身份证头像页与法人实名手机号；
 * 管理员审核通过后才创建 managers 账号（沿用既有短信验证码登录），
 * 驳回则只保留申请记录用于追溯，不创建账号。
 *
 * 证照只存私有目录内的文件名，列表/详情不回传存储路径。
 */
export type ManagerApplicationStatus = 'pending' | 'approved' | 'rejected'

export interface ManagerApplicationRow {
  id: string
  phone: string
  /** 申请类型：manager=渠道经理入驻 / publisher=团队放单开通 */
  accountType: 'manager' | 'publisher'
  licenseStorageKey: string
  licenseFileName: string
  licenseMime: string
  licenseSize: number
  idCardStorageKey: string
  idCardFileName: string
  idCardMime: string
  idCardSize: number
  teamName: string
  status: ManagerApplicationStatus
  rejectReason: string
  /** 后台开通时填写的核验备注；入驻申请与历史记录为 null */
  reviewRemark: string | null
  handledBy: string
  handledAt: string | null
  managerId: string
  createdAt: string
  updatedAt: string
}

export interface ManagerApplicationInput {
  phone: string
  /** 申请类型：缺省按渠道经理入驻处理，行为与历史一致 */
  accountType?: 'manager' | 'publisher'
  licenseStorageKey: string
  licenseFileName: string
  licenseMime: string
  licenseSize: number
  idCardStorageKey: string
  idCardFileName: string
  idCardMime: string
  idCardSize: number
  teamName?: string
}

export interface ManagerApplicationListParams {
  status?: ManagerApplicationStatus | 'all'
  keyword?: string
  page?: number
  pageSize?: number
}

export interface ManagerApplicationReviewInput {
  status: Extract<ManagerApplicationStatus, 'approved' | 'rejected'>
  rejectReason?: string
  /** 后台开通必须落核验备注；入驻审核不传则保持 NULL */
  reviewRemark?: string | null
  handledBy: string
  managerId?: string
}

const COLUMNS =
  'id, phone, accountType, licenseStorageKey, licenseFileName, licenseMime, licenseSize, ' +
  'idCardStorageKey, idCardFileName, idCardMime, idCardSize, ' +
  'teamName, status, rejectReason, reviewRemark, handledBy, handledAt, managerId, createdAt, updatedAt'

export async function findManagerApplicationById(
  id: string
): Promise<ManagerApplicationRow | null> {
  return queryOne<ManagerApplicationRow>(
    `SELECT ${COLUMNS} FROM manager_applications WHERE id = ?`,
    [id]
  )
}

/** 定位同一手机号尚未处理的申请：用于提示「请勿重复提交」 */
export async function findPendingManagerApplicationByPhone(
  phone: string
): Promise<ManagerApplicationRow | null> {
  return queryOne<ManagerApplicationRow>(
    `SELECT ${COLUMNS} FROM manager_applications WHERE phone = ? AND status = 'pending' ORDER BY createdAt DESC LIMIT 1`,
    [phone]
  )
}

/**
 * 定位同一手机号最近一次入驻申请：入驻进度查询以最新一条为准
 * （驳回后可重新提交，历史记录保留但不影响当前进度）。
 */
export async function findLatestManagerApplicationByPhone(
  phone: string
): Promise<ManagerApplicationRow | null> {
  return queryOne<ManagerApplicationRow>(
    `SELECT ${COLUMNS} FROM manager_applications WHERE phone = ? ORDER BY createdAt DESC, id DESC LIMIT 1`,
    [phone]
  )
}

/**
 * 新建申请。
 *
 * 同一手机号的 pending 申请由生成列 pendingPhone 的唯一索引兜底：
 * 并发重复提交会抛 ER_DUP_ENTRY，由服务层转成 409。
 */
export async function insertManagerApplication(
  input: ManagerApplicationInput
): Promise<ManagerApplicationRow> {
  const id = `ma_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 8)}`
  await query(
    `INSERT INTO manager_applications
       (id, phone, accountType, licenseStorageKey, licenseFileName, licenseMime, licenseSize,
        idCardStorageKey, idCardFileName, idCardMime, idCardSize,
        teamName, status, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NOW(), NOW())`,
    [
      id,
      input.phone,
      input.accountType === 'publisher' ? 'publisher' : 'manager',
      input.licenseStorageKey,
      input.licenseFileName,
      input.licenseMime,
      input.licenseSize,
      input.idCardStorageKey,
      input.idCardFileName,
      input.idCardMime,
      input.idCardSize,
      input.teamName || '',
    ]
  )
  const created = await findManagerApplicationById(id)
  if (!created) throw new Error('入驻申请创建后读取失败')
  return created
}

/**
 * 事务内新建申请（不读回）。
 *
 * 后台「一键开通放单资格」需要把审核记录与账号落库放在同一事务里；
 * 事务内的行对连接池不可见，因此这里只返回 id，由调用方在事务内继续走审核更新。
 */
export async function insertManagerApplicationTx(
  conn: PoolConnection,
  input: ManagerApplicationInput
): Promise<string> {
  const id = `ma_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 8)}`
  await conn.query(
    `INSERT INTO manager_applications
       (id, phone, accountType, licenseStorageKey, licenseFileName, licenseMime, licenseSize,
        idCardStorageKey, idCardFileName, idCardMime, idCardSize,
        teamName, status, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NOW(), NOW())`,
    [
      id,
      input.phone,
      input.accountType === 'publisher' ? 'publisher' : 'manager',
      input.licenseStorageKey,
      input.licenseFileName,
      input.licenseMime,
      input.licenseSize,
      input.idCardStorageKey,
      input.idCardFileName,
      input.idCardMime,
      input.idCardSize,
      input.teamName || '',
    ]
  )
  return id
}

/**
 * 审核落库：只允许从 pending 出发，重复点击/并发审核只会有一条生效。
 * @returns 是否真的更新到了这一行（false 表示已被处理过）
 */
export async function reviewManagerApplication(
  id: string,
  input: ManagerApplicationReviewInput,
  conn?: PoolConnection
): Promise<boolean> {
  const sql = `UPDATE manager_applications
      SET status = ?, rejectReason = ?, reviewRemark = ?, handledBy = ?, handledAt = NOW(),
          managerId = ?, updatedAt = NOW()
    WHERE id = ? AND status = 'pending'`
  const params = [
    input.status,
    input.rejectReason || '',
    input.reviewRemark ? String(input.reviewRemark).trim() : null,
    input.handledBy,
    input.managerId || '',
    id,
  ]

  if (conn) {
    const [result] = await conn.query(sql, params)
    return Number((result as { affectedRows?: number }).affectedRows) > 0
  }
  const rows = (await query(sql, params)) as { affectedRows?: number }
  return Number(rows?.affectedRows) > 0
}

function buildFilter(params: ManagerApplicationListParams): { where: string; values: unknown[] } {
  const conditions: string[] = []
  const values: unknown[] = []

  if (params.status && params.status !== 'all') {
    conditions.push('status = ?')
    values.push(params.status)
  }
  if (params.keyword) {
    conditions.push("(phone LIKE ? ESCAPE '!' OR teamName LIKE ? ESCAPE '!' OR id LIKE ? ESCAPE '!')")
    const kw = likeContains(params.keyword)
    values.push(kw, kw, kw)
  }

  return {
    where: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    values,
  }
}

export async function listManagerApplications(
  params: ManagerApplicationListParams
): Promise<ManagerApplicationRow[]> {
  const { where, values } = buildFilter(params)
  const page = parsePage(params.page)
  const pageSize = parsePageSize(params.pageSize, 20)
  const offset = (page - 1) * pageSize

  return (await query(
    `SELECT ${COLUMNS} FROM manager_applications ${where} ORDER BY createdAt DESC, id DESC LIMIT ? OFFSET ?`,
    [...values, pageSize, offset]
  )) as ManagerApplicationRow[]
}

export async function countManagerApplications(
  params: ManagerApplicationListParams
): Promise<number> {
  const { where, values } = buildFilter(params)
  const row = await queryOne<{ count: number | string }>(
    `SELECT COUNT(1) AS count FROM manager_applications ${where}`,
    values
  )
  return Number(row?.count) || 0
}

export async function countPendingManagerApplications(): Promise<number> {
  const row = await queryOne<{ count: number | string }>(
    "SELECT COUNT(1) AS count FROM manager_applications WHERE status = 'pending'"
  )
  return Number(row?.count) || 0
}
