
import { query, queryOne } from '../db.js'
import { verifyPassword, buildDynamicUpdateQuery } from './utils.js'
import type { Employee } from '@promo/shared'

// employees 表原始行结构：expiresAt 为 DATETIME（mysql2 返回 Date）或字符串
type EmployeeRow = Omit<Employee, 'expiresAt'> & {
  expiresAt?: string | Date | null
}

// 读取后的员工记录：expiresAt 统一转为 ISO 字符串或 null
type EmployeeRecord = Omit<Employee, 'expiresAt'> & {
  expiresAt: string | null
}

function toEmployeeRecord(row: EmployeeRow): EmployeeRecord {
  return {
    ...row,
    expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
    authVersion: Number(row.authVersion ?? 0),
    requiresAuthorization: row.requiresAuthorization === undefined || row.requiresAuthorization === null
      ? true
      : Boolean(row.requiresAuthorization),
  }
}

export async function readEmployees(): Promise<EmployeeRecord[]> {
  const rows = (await query('SELECT * FROM employees ORDER BY createdAt DESC')) as EmployeeRow[]
  return rows.map(toEmployeeRecord)
}

export async function writeEmployees(employees: Employee[]): Promise<void> {
  for (const e of employees) {
    const existing = await queryOne('SELECT id FROM employees WHERE id = ?', [e.id])
    if (existing) {
      await query(
        `UPDATE employees SET userId=?, phone=?, password=?, nickname=?, expiresAt=?, status=?, updatedAt=NOW() WHERE id=?`,
        [e.userId || '', e.phone || '', e.password || '', e.nickname || '', e.expiresAt || null, e.status || 'active', e.id]
      )
    } else {
      await query(
        `INSERT INTO employees (id, userId, phone, password, nickname, expiresAt, status, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
        [e.id, e.userId || '', e.phone || '', e.password || '', e.nickname || '', e.expiresAt || null, e.status || 'active']
      )
    }
  }
}

export async function readEmployeesByUserId(userId: string): Promise<EmployeeRecord[]> {
  const rows = (await query('SELECT * FROM employees WHERE userId = ? ORDER BY createdAt DESC', [userId])) as EmployeeRow[]
  return rows.map(toEmployeeRecord)
}

export async function readEmployeeById(id: string): Promise<EmployeeRecord | null> {
  const row = (await queryOne('SELECT * FROM employees WHERE id = ?', [id])) as EmployeeRow | null
  if (!row) return null
  return toEmployeeRecord(row)
}

export async function readEmployeeByPhone(phone: string): Promise<EmployeeRecord | null> {
  const row = (await queryOne('SELECT * FROM employees WHERE phone = ?', [phone])) as EmployeeRow | null
  if (!row) return null
  return toEmployeeRecord(row)
}

/** 读取某个主账户名下的全部员工 ID（批量失效会话用） */
export async function readEmployeeIdsByUserId(userId: string): Promise<string[]> {
  const rows = (await query('SELECT id FROM employees WHERE userId = ?', [userId])) as Array<{ id: string }>
  return rows.map((row) => row.id)
}

// 写入参数：与 shared Employee 一致，但 createdAt 由 DB NOW() 生成、可缺省
// expiresAt 支持 Date 对象：mysql2 按连接时区写入 DATETIME，与读取侧解析保持一致
export type EmployeeInput = Omit<Employee, 'createdAt' | 'expiresAt'> & {
  createdAt?: string
  expiresAt: string | Date
}

export async function insertEmployee(e: EmployeeInput): Promise<void> {
  await query(
    `INSERT INTO employees (id, userId, phone, password, nickname, expiresAt, status, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
    [e.id, e.userId || '', e.phone || '', e.password || '', e.nickname || '', e.expiresAt || null, e.status || 'active']
  )
}

/**
 * employees 表允许动态 UPDATE 的字段白名单（防止任意 key 拼接进 SQL）。
 */
const EMPLOYEE_MUTABLE_FIELDS = new Set([
  'userId', 'phone', 'password', 'nickname', 'expiresAt', 'status',
  'authVersion', 'authorizedAt', 'requiresAuthorization',
])

export async function updateEmployee(id: string, fields: object): Promise<void> {
  await buildDynamicUpdateQuery('employees', EMPLOYEE_MUTABLE_FIELDS, id, fields)
}

/**
 * 递增员工会话版本号：主账户冻结/删除、员工删除或重置密码时调用，
 * 使该员工全部已签发 access / refresh token 在下一次校验即失效。
 * 注意：解绑单台设备不递增版本，仅靠设备绑定校验让该设备失效。
 */
export async function bumpEmployeeAuthVersion(id: string): Promise<number> {
  await query('UPDATE employees SET authVersion = authVersion + 1, updatedAt = NOW() WHERE id = ?', [id])
  const row = (await queryOne('SELECT authVersion FROM employees WHERE id = ?', [id])) as { authVersion?: number } | null
  return Number(row?.authVersion ?? 0)
}

export async function deleteEmployee(id: string): Promise<void> {
  await query('DELETE FROM employees WHERE id = ?', [id])
}

export async function validateEmployee(phone: string, password: string): Promise<EmployeeRecord | null> {
  const row = (await queryOne('SELECT * FROM employees WHERE phone = ? AND status = ?', [phone, 'active'])) as EmployeeRow | null
  if (!row) return null

  const passwordValid = await verifyPassword(password, row.password)
  if (!passwordValid) return null

  const now = new Date()
  const expiresAt = new Date(row.expiresAt as string)
  if (expiresAt < now) return null

  return toEmployeeRecord(row)
}
