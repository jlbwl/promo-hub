
import type { PoolConnection } from 'mysql2/promise'
import { query, queryOne } from '../db.js'
import { columnExists, buildDynamicUpdateQuery } from './utils.js'
import type { Manager } from '@promo/shared'

// 写入参数：id 必填，其余字段可缺省；status/role 以普通字符串写入 DB
// （role 列在旧表结构中可能不存在）
type ManagerInput = Partial<Omit<Manager, 'status' | 'role'>> & {
  id: string
  status?: string
  role?: string
}

export async function readManagers(): Promise<Manager[]> {
  return (await query('SELECT * FROM managers ORDER BY createdAt DESC')) as Manager[]
}

export async function readManager(id: string): Promise<Manager | null> {
  return (await queryOne('SELECT * FROM managers WHERE id = ?', [id])) as Manager | null
}

/**
 * 按手机号定位经理（2.3）。
 * 迁移 0049 已为 phone 建立唯一索引，这里不再需要「取第一条」的兜底语义。
 */
export async function readManagerByPhone(phone: string): Promise<Manager | null> {
  return (await queryOne('SELECT * FROM managers WHERE phone = ? LIMIT 1', [phone])) as Manager | null
}

// 列值构造辅助：columns 与 values 严格一一对应（排除 createdAt/updatedAt 这类 NOW() 列），
// role / accountType 列在尾部追加，保证列序 == 值序，杜绝 splice/push 错位写串列的事故
function buildManagerColumns(
  m: ManagerInput,
  hasRole: boolean,
  hasAccountType: boolean
): { columns: string[]; values: unknown[] } {
  const columns = ['username', 'password', 'name', 'phone', 'status', 'teamName']
  const values: unknown[] = [
    m.username || '',
    m.password || '',
    m.name || '',
    m.phone || '',
    m.status || 'active',
    m.teamName || '',
  ]
  if (hasRole) {
    columns.push('role')
    values.push(m.role || 'manager')
  }
  // accountType 列由迁移 20261231120000 新增；缺列环境保持默认 manager，写入不受影响
  if (hasAccountType) {
    columns.push('accountType')
    values.push(m.accountType === 'publisher' ? 'publisher' : 'manager')
  }
  return { columns, values }
}

export async function writeManagers(managers: ManagerInput[]): Promise<void> {
  const hasRole = await columnExists('managers', 'role')
  const hasAccountType = await columnExists('managers', 'accountType')

  for (const m of managers) {
    const { columns, values } = buildManagerColumns(m, hasRole, hasAccountType)

    const existing = await queryOne('SELECT id FROM managers WHERE id = ?', [m.id])
    if (existing) {
      const sets = columns.map(c => `${c} = ?`)
      await query(`UPDATE managers SET ${sets.join(', ')}, updatedAt = NOW() WHERE id = ?`, [...values, m.id])
    } else {
      const cols = [...columns, 'id', 'createdAt']
      const vals = [...values, m.id]
      const placeholders = vals.map(() => '?')
      placeholders.push('NOW()')

      await query(`INSERT INTO managers (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`, vals)
    }
  }
}

/** conn 可选：传入时在调用方事务内写入（团队名称注册表与渠道创建需原子） */
export async function insertManager(m: ManagerInput, conn?: PoolConnection): Promise<void> {
  const hasRole = await columnExists('managers', 'role')
  const hasAccountType = await columnExists('managers', 'accountType')

  const { columns, values } = buildManagerColumns(m, hasRole, hasAccountType)
  const cols = [...columns, 'id', 'createdAt']
  const vals = [...values, m.id]
  const placeholders = vals.map(() => '?')
  placeholders.push('NOW()')

  const sql = `INSERT INTO managers (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`
  if (conn) {
    await conn.query(sql, vals)
    return
  }
  await query(sql, vals)
}

/**
 * managers 表允许动态 UPDATE 的字段白名单（防止任意 key 拼接进 SQL）。
 */
const MANAGER_MUTABLE_FIELDS = new Set(['username', 'name', 'phone', 'password', 'teamName', 'role', 'status'])

export async function updateManager(id: string, fields: object): Promise<void> {
  const hasRole = await columnExists('managers', 'role')
  const filteredFields = hasRole ? fields : Object.fromEntries(
    Object.entries(fields as Record<string, unknown>).filter(([key]) => key !== 'role')
  )
  await buildDynamicUpdateQuery('managers', MANAGER_MUTABLE_FIELDS, id, filteredFields)
}

export async function deleteManager(id: string): Promise<void> {
  await query('DELETE FROM managers WHERE id = ?', [id])
}
