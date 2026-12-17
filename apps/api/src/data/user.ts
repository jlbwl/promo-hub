
import type { PoolConnection } from 'mysql2/promise'
import logger from '../utils/logger.js'
import { query, queryOne } from '../db.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { likeContains } from '../utils/like.js'
import { serialize, deserialize, columnExists } from './utils.js'

// users 表原始行结构：昵称列为 nickname（与 shared User 的 name 不同名），
// loginMethods 为 JSON 序列化字符串；role 列为已废弃的团队等级字段，不再读写
export interface UserRow {
  id: string
  phone?: string
  /** 仅鉴权查询（readUserByPhone）会返回；其余查询不 SELECT 该列 */
  password?: string
  nickname?: string
  teamName?: string
  status?: string
  alipayUserId?: string
  wechatOpenId?: string
  loginMethods?: unknown
  createdAt?: string
  lastLoginAt?: string | null
  [key: string]: unknown
}

// 读取后的用户记录：loginMethods 已还原为字符串数组
// （用 interface extends 而非 Omit：UserRow 带索引签名，Omit 会丢失具名属性）
export interface UserRecord extends UserRow {
  loginMethods: string[]
}

// 显式列名：避免 SELECT * 随迁移新增列被动改变返回结构。
// 非鉴权查询不读取 password，降低口令哈希在业务层的暴露面。
const USER_COLUMNS =
  'id, phone, nickname, teamName, role, status, alipayUserId, wechatOpenId, ' +
  'loginMethods, createdAt, lastLoginAt, updatedAt'
// 鉴权专用：只有登录/改密校验才允许读取 password
const USER_AUTH_COLUMNS = `${USER_COLUMNS}, password`
const USER_SELECT = `SELECT ${USER_COLUMNS} FROM users`

export async function readUsers(): Promise<UserRecord[]> {
  const rows = (await query(`${USER_SELECT} ORDER BY createdAt DESC`)) as UserRow[]
  return rows.map(row => ({
    ...row,
    loginMethods: deserialize<string>(row.loginMethods) || ['sms'],
  }))
}

export async function readUsersPaged(params?: {
  status?: number
  keyword?: string
  teamName?: string
  page?: number
  pageSize?: number
}): Promise<{ list: UserRecord[]; total: number }> {
  let queryStr = USER_SELECT
  const values: unknown[] = []
  const conditions: string[] = []

  if (params?.status !== undefined) {
    conditions.push('status = ?')
    values.push(params.status === 1 ? 'active' : 'disabled')
  }
  if (params?.keyword) {
    conditions.push("(nickname LIKE ? ESCAPE '!' OR phone LIKE ? ESCAPE '!' OR teamName LIKE ? ESCAPE '!')")
    const kw = likeContains(params.keyword)
    values.push(kw, kw, kw)
  }
  if (params?.teamName) {
    conditions.push("teamName LIKE ? ESCAPE '!'")
    values.push(likeContains(params.teamName))
  }

  if (conditions.length > 0) {
    queryStr += ' WHERE ' + conditions.join(' AND ')
  }

  queryStr += ' ORDER BY createdAt DESC'

  const countQuery = 'SELECT COUNT(1) as count FROM users' + (conditions.length > 0 ? ' WHERE ' + conditions.join(' AND ') : '')
  const totalResult = (await queryOne(countQuery, [...values])) as { count: number } | null
  const totalCount = totalResult?.count || 0

  const pageNum = parsePage(params?.page)
  const pageSizeNum = parsePageSize(params?.pageSize)
  const offset = (pageNum - 1) * pageSizeNum

  const rows = (await query(queryStr + ' LIMIT ? OFFSET ?', [...values, pageSizeNum, offset])) as UserRow[]

  return {
    list: rows.map(row => ({
      ...row,
      loginMethods: deserialize<string>(row.loginMethods) || ['sms'],
    })),
    total: totalCount,
  }
}

export async function readUser(id: string): Promise<UserRecord | null> {
  const row = (await queryOne(`${USER_SELECT} WHERE id = ?`, [id])) as UserRow | null
  if (!row) return null
  return { ...row, loginMethods: deserialize<string>(row.loginMethods) || ['sms'] }
}

/** 按手机号读取普通用户（鉴权专用：包含 password） */
export async function readUserByPhone(phone: string): Promise<UserRecord | null> {
  const row = (await queryOne(`SELECT ${USER_AUTH_COLUMNS} FROM users WHERE phone = ? LIMIT 1`, [phone])) as UserRow | null
  if (!row) return null
  return { ...row, loginMethods: deserialize<string>(row.loginMethods) || ['sms'] }
}

/**
 * 批量读取团队用户的当前团队名称（管理端判定「临时数据」用）。
 * 返回 id → teamName；查不到的 id（用户已删除）不会出现在 Map 中。
 */
export async function readTeamNamesByIds(ids: string[]): Promise<Map<string, string>> {
  const unique = Array.from(new Set(ids.filter(Boolean)))
  if (unique.length === 0) return new Map()
  const placeholders = unique.map(() => '?').join(', ')
  const rows = (await query(
    `SELECT id, teamName FROM users WHERE id IN (${placeholders})`,
    unique
  )) as Array<{ id: string; teamName: string | null }>
  return new Map(rows.map((row) => [row.id, row.teamName || '']))
}

// 列值构造辅助：columns 与 values 严格一一对应（排除 createdAt/updatedAt 这类 NOW() 列）
function buildUserColumns(u: UserRow): { columns: string[]; values: unknown[] } {
  const columns = ['phone', 'password', 'nickname', 'teamName', 'status', 'alipayUserId', 'wechatOpenId', 'loginMethods']
  const values: unknown[] = [
    u.phone || '',
    u.password || '',
    u.nickname || '',
    u.teamName || '',
    u.status || 'active',
    u.alipayUserId || '',
    u.wechatOpenId || '',
    serialize(u.loginMethods),
  ]
  // 手机号哈希：phoneHash 有 UNIQUE 约束，历史/无哈希用户必须写 NULL 而不是 ''，否则多行 '' 会互撞
  if (u.phoneHash) {
    columns.push('phoneHash', 'phoneHashKeyId')
    values.push(u.phoneHash, u.phoneHashKeyId || '')
  }
  return { columns, values }
}

export async function writeUsers(users: UserRow[]): Promise<void> {
  const hasLoginMethods = await columnExists('users', 'loginMethods')

  for (const u of users) {
    const { columns, values } = buildUserColumns(u)

    const existing = await queryOne('SELECT id FROM users WHERE id = ?', [u.id])
    if (existing) {
      const sets = columns.map(c => `${c} = ?`)
      if (!hasLoginMethods) {
        const idx = columns.indexOf('loginMethods')
        sets.splice(idx, 1)
        values.splice(idx, 1)
      }
      await query(`UPDATE users SET ${sets.join(', ')}, updatedAt = NOW() WHERE id = ?`, [...values, u.id])
    } else {
      const cols = [...columns, 'id', 'createdAt']
      const vals = [...values, u.id]
      const placeholders = vals.map(() => '?')
      placeholders.push('NOW()')

      try {
        await query(`INSERT INTO users (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`, vals)
      } catch (e) {
        logger.error('[writeUsers] 插入用户失败', { userId: u.id, error: e })
        // 降级：去掉 loginMethods 列重试（旧表无此列）
        const li = cols.indexOf('loginMethods')
        const safeCols = cols.filter((_, i) => i !== li)
        const safeVals = vals.filter((_, i) => i !== li)
        const safePlaceholders = safeVals.map(() => '?')
        safePlaceholders.push('NOW()')
        await query(`INSERT INTO users (${safeCols.join(', ')}) VALUES (${safePlaceholders.join(', ')})`, safeVals)
      }
    }
  }
}

/** conn 可选：传入时在调用方事务内写入（团队名称注册表与用户创建需原子） */
export async function insertUser(u: UserRow, conn?: PoolConnection): Promise<void> {
  const { columns, values } = buildUserColumns(u)
  const cols = [...columns, 'id', 'createdAt']
  const vals = [...values, u.id]
  const placeholders = vals.map(() => '?')
  placeholders.push('NOW()')

  const sql = `INSERT INTO users (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`
  if (conn) {
    await conn.query(sql, vals)
    return
  }
  await query(sql, vals)
}

/**
 * users 表允许动态 UPDATE 的字段白名单（与 insertUser 列保持一致）。
 * 防止调用方意外传入任意 key 拼接进 SQL（mass assignment / SQL 注入纵深防御）。
 */
const USER_MUTABLE_FIELDS = new Set([
  'phone', 'password', 'nickname', 'teamName', 'status',
  'alipayUserId', 'wechatOpenId', 'loginMethods',
])

export async function updateUser(id: string, fields: object): Promise<void> {
  const sets: string[] = []
  const values: unknown[] = []
  for (const [key, val] of Object.entries(fields as Record<string, unknown>)) {
    if (key === 'id' || key === 'updatedAt' || !USER_MUTABLE_FIELDS.has(key)) continue
    sets.push(`${key} = ?`)
    if (key === 'loginMethods') {
      values.push(serialize(val))
    } else {
      values.push(val ?? '')
    }
  }
  if (sets.length === 0) return
  sets.push('updatedAt = NOW()')
  values.push(id)
  await query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, values)
}

export async function deleteUser(id: string): Promise<void> {
  await query('DELETE FROM users WHERE id = ?', [id])
}

/**
 * 读取主账户的「隐藏价格」偏好。
 * 独立窄查询，不并入 USER_COLUMNS：通用用户响应（登录、管理端列表）不被动带出该偏好。
 * NULL（历史行/从未设置）按 false 处理，避免默认隐藏导致看不到价格。
 */
export async function readUserPriceHidden(id: string): Promise<boolean> {
  const row = await queryOne<{ priceHidden: unknown }>('SELECT priceHidden FROM users WHERE id = ?', [id])
  return row?.priceHidden === true || row?.priceHidden === 1
}

/**
 * 写入主账户的「隐藏价格」偏好。
 * 刻意不进 USER_MUTABLE_FIELDS：该偏好只能由 /users/me/price-visibility 显式改写，
 * 不接受通用资料更新顺带写入；也不更新 updatedAt（偏好变更不算资料变更，与 lastLoginAt 同口径）。
 */
export async function updateUserPriceHidden(id: string, hidden: boolean): Promise<void> {
  await query('UPDATE users SET priceHidden = ? WHERE id = ?', [hidden ? 1 : 0, id])
}

/**
 * 读取主账户的「隐藏预付」偏好。
 * 与「隐藏价格」同构：独立窄查询，不并入 USER_COLUMNS；
 * NULL（历史行/从未设置）按 false 处理，避免默认藏起产品大厅卡片上的预付比例。
 */
export async function readUserPrepayHidden(id: string): Promise<boolean> {
  const row = await queryOne<{ prepayHidden: unknown }>('SELECT prepayHidden FROM users WHERE id = ?', [id])
  return row?.prepayHidden === true || row?.prepayHidden === 1
}

/**
 * 写入主账户的「隐藏预付」偏好。
 * 同样不进 USER_MUTABLE_FIELDS、不更新 updatedAt：只允许
 * /users/me/price-visibility 显式改写，与价格偏好各自独立入库。
 */
export async function updateUserPrepayHidden(id: string, hidden: boolean): Promise<void> {
  await query('UPDATE users SET prepayHidden = ? WHERE id = ?', [hidden ? 1 : 0, id])
}

/**
 * 记录用户最近登录时间：仅登录成功后调用，时间由数据库 NOW() 统一生成。
 * 独立于 updateUser 白名单，避免外部输入伪造登录时间；不更新 updatedAt（登录不算资料变更）。
 */
export async function touchUserLastLogin(id: string): Promise<void> {
  await query('UPDATE users SET lastLoginAt = NOW() WHERE id = ?', [id])
}
