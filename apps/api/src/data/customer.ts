import { randomUUID } from 'node:crypto'
import type { PoolConnection } from 'mysql2/promise'
import { query, queryOne, withTransaction } from '../db.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { likeContains } from '../utils/like.js'

/** customers 表原始行结构 */
export interface CustomerRow {
  id: string
  groupName: string
  contactName: string
  payMethod: string
  cardNo: string
  qrCodeUrl: string
  /** 支付宝号码（阶段 2 起） */
  alipayAccount?: string
  /** 支付宝收款码文件 ID；阶段 3 私有化后仍然只存文件 ID */
  alipayQrFileId?: string | null
  /** 微信收款码文件 ID */
  wechatQrFileId?: string | null
  /** 绑定的团队用户 ID，唯一，保证一团队一卡 */
  teamUserId?: string | null
  searchCount: number | string
  status: string
  source: string
  createdBy: string
  createdAt?: string
  updatedAt?: string
}

export interface CustomerRecord extends CustomerRow {
  searchCount: number
}

/** conn 可选：传入时在调用方事务内执行 */
async function run(
  conn: PoolConnection | undefined,
  sql: string,
  params: unknown[] = []
): Promise<unknown> {
  if (conn) {
    const [rows] = await conn.query(sql, params)
    return rows
  }
  return query(sql, params)
}

function isDuplicateKeyError(error: unknown): boolean {
  const e = error as { code?: string; errno?: number }
  return e?.code === 'ER_DUP_ENTRY' || e?.errno === 1062
}

export { isDuplicateKeyError }


export interface CustomerListParams {
  keyword?: string
  payMethod?: string
  status?: string
  page?: number
  pageSize?: number
  /** 仅支持按使用次数排序；其它列维持默认排序 */
  sortBy?: 'searchCount'
  sortOrder?: 'asc' | 'desc'
}

export const CUSTOMER_EXPORT_LIMIT = 10000

const toRecord = (row: CustomerRow): CustomerRecord => ({
  ...row,
  contactName: row.contactName || '',
  cardNo: row.cardNo || '',
  qrCodeUrl: row.qrCodeUrl || '',
  alipayAccount: row.alipayAccount || '',
  alipayQrFileId: row.alipayQrFileId || '',
  wechatQrFileId: row.wechatQrFileId || '',
  teamUserId: row.teamUserId || '',
  searchCount: Number(row.searchCount) || 0,
})

function buildFilters(params: CustomerListParams): { where: string; values: unknown[] } {
  const conditions: string[] = []
  const values: unknown[] = []

  if (params.keyword) {
    conditions.push("(groupName LIKE ? ESCAPE '!' OR contactName LIKE ? ESCAPE '!' OR cardNo LIKE ? ESCAPE '!')")
    const kw = likeContains(params.keyword)
    values.push(kw, kw, kw)
  }
  if (params.payMethod) {
    conditions.push('payMethod = ?')
    values.push(params.payMethod)
  }
  if (params.status) {
    conditions.push('status = ?')
    values.push(params.status)
  }

  return {
    where: conditions.length > 0 ? ' WHERE ' + conditions.join(' AND ') : '',
    values,
  }
}

/**
 * 列表排序：默认按使用次数倒序（与原行为一致）；
 * 仅当显式传入 sortBy=searchCount 时切换升/降序，其余情况忽略排序参数。
 * 使用固定白名单拼接，避免把请求参数直接带进 SQL。
 */
function buildOrderBy(params: CustomerListParams): string {
  const direction = params.sortOrder === 'asc' ? 'ASC' : 'DESC'
  if (params.sortBy === 'searchCount') {
    return `searchCount ${direction}, updatedAt DESC, createdAt DESC`
  }
  return 'searchCount DESC, updatedAt DESC, createdAt DESC'
}

export async function readCustomersPaged(
  params: CustomerListParams = {}
): Promise<{ list: CustomerRecord[]; total: number }> {
  const { where, values } = buildFilters(params)
  const countResult = (await queryOne(
    `SELECT COUNT(1) as count FROM customers${where}`,
    [...values]
  )) as { count: number } | null
  const total = countResult?.count || 0

  const pageNum = parsePage(params.page)
  const pageSizeNum = parsePageSize(params.pageSize)
  const offset = (pageNum - 1) * pageSizeNum

  const rows = (await query(
    `SELECT * FROM customers${where} ORDER BY ${buildOrderBy(params)} LIMIT ? OFFSET ?`,
    [...values, pageSizeNum, offset]
  )) as CustomerRow[]

  return { list: rows.map(toRecord), total }
}

/** 导出用：按同一套筛选条件读取全量，超过上限时返回 truncated */
export async function readCustomersForExport(
  params: CustomerListParams = {}
): Promise<{ list: CustomerRecord[]; total: number; truncated: boolean }> {
  const { where, values } = buildFilters(params)
  const countResult = (await queryOne(
    `SELECT COUNT(1) as count FROM customers${where}`,
    [...values]
  )) as { count: number } | null
  const total = countResult?.count || 0

  const rows = (await query(
    `SELECT * FROM customers${where} ORDER BY searchCount DESC, updatedAt DESC, createdAt DESC LIMIT ?`,
    [...values, CUSTOMER_EXPORT_LIMIT]
  )) as CustomerRow[]

  return {
    list: rows.map(toRecord),
    total,
    truncated: total > rows.length,
  }
}

export async function readCustomerById(id: string): Promise<CustomerRecord | null> {
  const row = (await queryOne('SELECT * FROM customers WHERE id = ?', [id])) as CustomerRow | null
  return row ? toRecord(row) : null
}

export async function readCustomerByGroupName(groupName: string): Promise<CustomerRecord | null> {
  const row = (await queryOne('SELECT * FROM customers WHERE groupName = ?', [groupName])) as CustomerRow | null
  return row ? toRecord(row) : null
}

/**
 * 按团队名比较键读取卡片（忽略首尾空白与大小写）。
 * 与 TeamNameService 校验口径一致，用于「按团队查卡」在未绑定 teamUserId 时的兜底。
 */
export async function readCustomerByGroupNameKey(nameKey: string): Promise<CustomerRecord | null> {
  if (!nameKey) return null
  const row = (await queryOne(
    'SELECT * FROM customers WHERE LOWER(TRIM(groupName)) = ? LIMIT 1',
    [nameKey]
  )) as CustomerRow | null
  return row ? toRecord(row) : null
}

/** 按团队用户 ID 读取卡片（一团队一卡） */
export async function readCustomerByTeamUserId(
  teamUserId: string,
  conn?: PoolConnection
): Promise<CustomerRecord | null> {
  const sql = 'SELECT * FROM customers WHERE teamUserId = ? LIMIT 1'
  const rows = conn
    ? ((await conn.query(sql, [teamUserId]))[0] as CustomerRow[])
    : ((await query(sql, [teamUserId])) as CustomerRow[])
  return rows[0] ? toRecord(rows[0]) : null
}

/**
 * 按团队用户 ID 批量读取收款卡（每日收单展示团队收款信息用）。
 * 一团队一卡，teamUserId 唯一；分片避免 IN 参数过多。
 */
export async function readCustomersByTeamUserIds(
  teamUserIds: string[]
): Promise<CustomerRecord[]> {
  const unique = Array.from(new Set(teamUserIds.filter(Boolean)))
  if (unique.length === 0) return []

  const result: CustomerRecord[] = []
  const CHUNK = 500
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK)
    const placeholders = chunk.map(() => '?').join(', ')
    const rows = (await query(
      `SELECT * FROM customers WHERE teamUserId IN (${placeholders})`,
      chunk
    )) as CustomerRow[]
    result.push(...rows.map(toRecord))
  }
  return result
}

/**
 * 按团队名比较键批量读取收款卡（未绑定 teamUserId 的历史卡兜底）。
 * nameKey 需已归一化（trim + 小写），与 teamNameKeyOf 口径一致。
 */
export async function readCustomersByGroupNameKeys(
  nameKeys: string[]
): Promise<CustomerRecord[]> {
  const unique = Array.from(new Set(nameKeys.filter(Boolean)))
  if (unique.length === 0) return []

  const result: CustomerRecord[] = []
  const CHUNK = 500
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK)
    const placeholders = chunk.map(() => '?').join(', ')
    const rows = (await query(
      `SELECT * FROM customers WHERE LOWER(TRIM(groupName)) IN (${placeholders})`,
      chunk
    )) as CustomerRow[]
    result.push(...rows.map(toRecord))
  }
  return result
}

/** 按群号简称批量读取（导入计划比对用），分片避免 IN 参数过多 */
export async function readCustomersByGroupNames(groupNames: string[]): Promise<CustomerRecord[]> {
  const unique = Array.from(new Set(groupNames.filter(Boolean)))
  if (unique.length === 0) return []

  const result: CustomerRecord[] = []
  const CHUNK = 500
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK)
    const placeholders = chunk.map(() => '?').join(', ')
    const rows = (await query(
      `SELECT * FROM customers WHERE groupName IN (${placeholders})`,
      chunk
    )) as CustomerRow[]
    result.push(...rows.map(toRecord))
  }
  return result
}

export interface CreateCustomerInput {
  groupName: string
  contactName: string
  payMethod: string
  cardNo?: string
  qrCodeUrl?: string
  alipayAccount?: string
  alipayQrFileId?: string | null
  wechatQrFileId?: string | null
  teamUserId?: string | null
  searchCount?: number
  status?: string
  source?: string
  createdBy?: string
}

export function buildCustomerId(): string {
  return `cust_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 10)}`
}

/** conn 可选：注册建卡需要与用户创建同事务 */
export async function insertCustomer(
  input: CreateCustomerInput,
  conn?: PoolConnection
): Promise<string> {
  const id = buildCustomerId()
  await run(
    conn,
    `INSERT INTO customers
       (id, groupName, contactName, payMethod, cardNo, qrCodeUrl, alipayAccount,
        alipayQrFileId, wechatQrFileId, teamUserId, searchCount, status, source, createdBy, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    [
      id,
      input.groupName,
      input.contactName,
      input.payMethod,
      input.cardNo || '',
      input.qrCodeUrl || '',
      input.alipayAccount || '',
      input.alipayQrFileId || null,
      input.wechatQrFileId || null,
      input.teamUserId || null,
      input.searchCount ?? 0,
      input.status || 'active',
      input.source || 'manual',
      input.createdBy || '',
    ]
  )
  return id
}

/** customers 表允许动态 UPDATE 的字段白名单 */
const CUSTOMER_MUTABLE_FIELDS = new Set([
  'groupName', 'contactName', 'payMethod', 'cardNo', 'qrCodeUrl', 'searchCount', 'status',
  'alipayAccount', 'alipayQrFileId', 'wechatQrFileId',
])

export async function updateCustomer(
  id: string,
  fields: object,
  conn?: PoolConnection
): Promise<void> {
  const sets: string[] = []
  const values: unknown[] = []
  for (const [key, val] of Object.entries(fields as Record<string, unknown>)) {
    if (!CUSTOMER_MUTABLE_FIELDS.has(key)) continue
    sets.push(`${key} = ?`)
    values.push(key === 'searchCount' ? Number(val) || 0 : val ?? '')
  }
  if (sets.length === 0) return
  sets.push('updatedAt = NOW()')
  values.push(id)
  await run(conn, `UPDATE customers SET ${sets.join(', ')} WHERE id = ?`, values)
}

export async function deleteCustomer(id: string): Promise<void> {
  await query('DELETE FROM customers WHERE id = ?', [id])
}

export interface CustomerImportApplyInput {
  toCreate: CreateCustomerInput[]
  toUpdate: Array<{
    id: string
    contactName: string
    payMethod: string
    cardNo: string
    searchCount: number
  }>
}

/** 导入落库：新增 + 覆盖更新在同一事务内完成，任一失败整体回滚 */
export async function applyCustomerImport(
  input: CustomerImportApplyInput,
  createdBy: string
): Promise<void> {
  await withTransaction(async (conn) => {
    for (const row of input.toCreate) {
      await conn.execute(
        `INSERT INTO customers
           (id, groupName, contactName, payMethod, cardNo, qrCodeUrl, searchCount, status, source, createdBy, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [
          buildCustomerId(),
          row.groupName,
          row.contactName,
          row.payMethod,
          row.cardNo || '',
          row.qrCodeUrl || '',
          row.searchCount ?? 0,
          row.status || 'active',
          'import',
          createdBy,
        ]
      )
    }

    for (const row of input.toUpdate) {
      await conn.execute(
        `UPDATE customers
            SET contactName = ?, payMethod = ?, cardNo = ?, searchCount = ?, source = 'import', updatedAt = NOW()
          WHERE id = ?`,
        [row.contactName, row.payMethod, row.cardNo, row.searchCount, row.id]
      )
    }
  })
}

// ============================================
// 收款码文件（阶段 2 仅记录归属；阶段 3 切换私有目录与签名 URL）
// ============================================

export type PaymentQrType = 'alipay' | 'wechat'

export interface PaymentQrFileRow {
  id: string
  cardId: string
  type: PaymentQrType
  fileName: string
  mime: string
  size: number | string
  uploadedBy: string
  createdAt?: string
  deletedAt?: string | null
}

export function buildPaymentQrFileId(): string {
  return `pqf_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 10)}`
}

export async function insertPaymentQrFile(
  input: {
    id?: string
    cardId: string
    type: PaymentQrType
    fileName: string
    mime: string
    size: number
    uploadedBy: string
  },
  conn?: PoolConnection
): Promise<string> {
  const id = input.id || buildPaymentQrFileId()
  await run(
    conn,
    `INSERT INTO payment_qrcode_files
       (id, cardId, type, fileName, mime, size, uploadedBy, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
    [id, input.cardId, input.type, input.fileName, input.mime, input.size, input.uploadedBy]
  )
  return id
}

export async function readPaymentQrFile(
  id: string,
  conn?: PoolConnection
): Promise<PaymentQrFileRow | null> {
  const sql = 'SELECT * FROM payment_qrcode_files WHERE id = ? AND deletedAt IS NULL LIMIT 1'
  if (conn) {
    const [rows] = await conn.query(sql, [id])
    return ((rows as PaymentQrFileRow[])[0] as PaymentQrFileRow) || null
  }
  return (await queryOne<PaymentQrFileRow>(sql, [id])) || null
}

/** 批量读取收款码文件元数据（列表页一次取回，避免逐卡查询） */
export async function readPaymentQrFilesByIds(ids: string[]): Promise<PaymentQrFileRow[]> {
  const unique = Array.from(new Set(ids.filter(Boolean)))
  if (unique.length === 0) return []

  const result: PaymentQrFileRow[] = []
  const CHUNK = 500
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK)
    const placeholders = chunk.map(() => '?').join(', ')
    const rows = (await query(
      `SELECT * FROM payment_qrcode_files
        WHERE id IN (${placeholders}) AND deletedAt IS NULL`,
      chunk
    )) as PaymentQrFileRow[]
    result.push(...rows)
  }
  return result
}

/** 软删：保留记录用于审计与阶段 3 的文件清理 */
export async function softDeletePaymentQrFile(
  id: string,
  conn?: PoolConnection
): Promise<void> {
  if (!id) return
  await run(
    conn,
    'UPDATE payment_qrcode_files SET deletedAt = NOW() WHERE id = ? AND deletedAt IS NULL',
    [id]
  )
}

/** 删卡清理：卡片已不存在，文件记录没有保留意义，直接物理删除 */
export async function deletePaymentQrFileRecord(id: string): Promise<void> {
  if (!id) return
  await query('DELETE FROM payment_qrcode_files WHERE id = ?', [id])
}

/** 是否还有其他卡片引用同一收款码文件（删卡时避免误删共用文件） */
export async function isPaymentQrFileReferencedByOtherCard(
  fileId: string,
  excludeCardId: string
): Promise<boolean> {
  const hit = await queryOne<{ id: string }>(
    'SELECT id FROM customers WHERE id <> ? AND (alipayQrFileId = ? OR wechatQrFileId = ?) LIMIT 1',
    [excludeCardId, fileId, fileId]
  )
  return !!hit
}

/** 是否还有其他卡片引用同一历史公开收款码地址 */
export async function isQrCodeUrlReferencedByOtherCard(
  url: string,
  excludeCardId: string
): Promise<boolean> {
  const hit = await queryOne<{ id: string }>(
    'SELECT id FROM customers WHERE id <> ? AND qrCodeUrl = ? LIMIT 1',
    [excludeCardId, url]
  )
  return !!hit
}
