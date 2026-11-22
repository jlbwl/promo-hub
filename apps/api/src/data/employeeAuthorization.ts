
import { query, queryOne, withTransaction } from '../db.js'

/**
 * 员工子账号授权（方案 A）数据访问层。
 *
 * 安全约定：
 * - 授权码与设备 ID 只落 SHA-256 哈希，明文只在生成/提交的请求内短暂存在；
 * - 核销使用条件 UPDATE（status='active'）保证一次性，失败即已使用/已撤销；
 * - 审计日志只记录 ID、动作、结果、IP/UA，不记录明文授权码。
 */

export interface EmployeeAuthorizationRow {
  id: string
  employeeId: string
  userId: string
  codeHash: string
  status: string
  expiresAt: string | Date
  usedAt?: string | Date | null
  usedIp?: string
  usedUserAgent?: string
  createdBy?: string
  createdAt: string | Date
  revokedAt?: string | Date | null
  revokeReason?: string
}

export interface EmployeeDeviceRow {
  id: string
  employeeId: string
  userId: string
  deviceIdHash: string
  deviceName?: string
  authorizationId?: string
  boundAt: string | Date
  lastSeenAt?: string | Date | null
  revokedAt?: string | Date | null
}

export interface EmployeeAuthorizationInput {
  id: string
  employeeId: string
  userId: string
  codeHash: string
  expiresAt: Date
  createdBy: string
}

export async function insertEmployeeAuthorization(input: EmployeeAuthorizationInput): Promise<void> {
  await query(
    `INSERT INTO employee_authorizations
       (id, employeeId, userId, codeHash, status, expiresAt, createdBy, createdAt)
     VALUES (?, ?, ?, ?, 'active', ?, ?, NOW())`,
    [input.id, input.employeeId, input.userId, input.codeHash, input.expiresAt, input.createdBy]
  )
}

/** 按哈希读取仍可用（未使用、未撤销、未过期）的授权 */
export async function readActiveAuthorizationByCodeHash(codeHash: string): Promise<EmployeeAuthorizationRow | null> {
  return (await queryOne(
    `SELECT * FROM employee_authorizations
     WHERE codeHash = ? AND status = 'active' AND expiresAt > NOW()
     LIMIT 1`,
    [codeHash]
  )) as EmployeeAuthorizationRow | null
}

export async function readEmployeeAuthorizationById(id: string): Promise<EmployeeAuthorizationRow | null> {
  return (await queryOne('SELECT * FROM employee_authorizations WHERE id = ?', [id])) as EmployeeAuthorizationRow | null
}

export async function readEmployeeAuthorizationsByEmployeeId(employeeId: string): Promise<EmployeeAuthorizationRow[]> {
  return (await query(
    'SELECT * FROM employee_authorizations WHERE employeeId = ? ORDER BY createdAt DESC LIMIT 20',
    [employeeId]
  )) as EmployeeAuthorizationRow[]
}

/** 生成新授权前作废旧授权，保证同一员工同时只有一个可用授权码 */
export async function revokeActiveEmployeeAuthorizations(employeeId: string, reason: string): Promise<void> {
  await query(
    `UPDATE employee_authorizations
     SET status = 'revoked', revokedAt = NOW(), revokeReason = ?
     WHERE employeeId = ? AND status = 'active'`,
    [reason, employeeId]
  )
}

export async function revokeEmployeeAuthorizationById(id: string, reason: string): Promise<boolean> {
  const result = (await query(
    `UPDATE employee_authorizations
     SET status = 'revoked', revokedAt = NOW(), revokeReason = ?
     WHERE id = ? AND status = 'active'`,
    [reason, id]
  )) as { affectedRows?: number }
  return (result?.affectedRows ?? 0) > 0
}

/**
 * 原子核销授权 + 绑定设备 + 递增员工会话版本。
 * 条件 UPDATE 命中 0 行说明授权已被使用/撤销，本次兑换失败。
 */
export async function consumeAuthorizationAndBindDevice(input: {
  authorizationId: string
  employeeId: string
  userId: string
  deviceId: string
  deviceIdHash: string
  deviceName: string
  ip: string
  userAgent: string
}): Promise<boolean> {
  return withTransaction(async (conn) => {
    const [result] = await conn.query(
      `UPDATE employee_authorizations
       SET status = 'used', usedAt = NOW(), usedIp = ?, usedUserAgent = ?
       WHERE id = ? AND status = 'active'`,
      [input.ip, input.userAgent, input.authorizationId]
    )
    const affected = (result as { affectedRows?: number }).affectedRows ?? 0
    if (affected === 0) return false

    // 多设备：保留其它已绑定设备，仅新增本设备；不递增 authVersion，
    // 避免新设备授权时把其它设备上的会话踢下线。
    await conn.query(
      `INSERT INTO employee_devices
         (id, employeeId, userId, deviceIdHash, deviceName, authorizationId, boundAt)
       VALUES (?, ?, ?, ?, ?, ?, NOW())`,
      [input.deviceId, input.employeeId, input.userId, input.deviceIdHash, input.deviceName, input.authorizationId]
    )
    await conn.query(
      `UPDATE employees
       SET requiresAuthorization = 1, authorizedAt = NOW(), updatedAt = NOW()
       WHERE id = ?`,
      [input.employeeId]
    )
    return true
  })
}

/** 按设备记录 ID 校验该会话所属设备仍处于绑定状态（多设备各自独立） */
export async function readActiveEmployeeDeviceById(deviceId: string, employeeId: string): Promise<EmployeeDeviceRow | null> {
  return (await queryOne(
    `SELECT * FROM employee_devices
     WHERE id = ? AND employeeId = ? AND revokedAt IS NULL
     LIMIT 1`,
    [deviceId, employeeId]
  )) as EmployeeDeviceRow | null
}

export async function readActiveEmployeeDevice(employeeId: string, deviceIdHash: string): Promise<EmployeeDeviceRow | null> {
  return (await queryOne(
    `SELECT * FROM employee_devices
     WHERE employeeId = ? AND deviceIdHash = ? AND revokedAt IS NULL
     LIMIT 1`,
    [employeeId, deviceIdHash]
  )) as EmployeeDeviceRow | null
}

export async function readEmployeeDevices(employeeId: string): Promise<EmployeeDeviceRow[]> {
  return (await query(
    'SELECT * FROM employee_devices WHERE employeeId = ? AND revokedAt IS NULL ORDER BY boundAt DESC',
    [employeeId]
  )) as EmployeeDeviceRow[]
}

export async function touchEmployeeDevice(id: string): Promise<void> {
  await query('UPDATE employee_devices SET lastSeenAt = NOW() WHERE id = ?', [id])
}

export async function revokeEmployeeDeviceById(id: string, employeeId: string): Promise<boolean> {
  const result = (await query(
    'UPDATE employee_devices SET revokedAt = NOW() WHERE id = ? AND employeeId = ? AND revokedAt IS NULL',
    [id, employeeId]
  )) as { affectedRows?: number }
  return (result?.affectedRows ?? 0) > 0
}

export async function revokeAllEmployeeDevices(employeeId: string): Promise<void> {
  await query('UPDATE employee_devices SET revokedAt = NOW() WHERE employeeId = ? AND revokedAt IS NULL', [employeeId])
}

/** 删除员工时物理清理其授权与设备记录（审计日志保留） */
export async function deleteEmployeeAuthorizationArtifacts(employeeId: string): Promise<void> {
  await query('DELETE FROM employee_devices WHERE employeeId = ?', [employeeId])
  await query('DELETE FROM employee_authorizations WHERE employeeId = ?', [employeeId])
}

export interface EmployeeAuthLogInput {
  id: string
  userId?: string
  employeeId?: string
  authorizationId?: string
  action: 'generate' | 'validate' | 'bind' | 'revoke' | 'unbind_device' | 'delete_employee' | 'session_revoked'
  result?: 'success' | 'failure'
  ip?: string
  userAgent?: string
  detail?: string
}

export async function insertEmployeeAuthLog(input: EmployeeAuthLogInput): Promise<void> {
  await query(
    `INSERT INTO employee_auth_logs
       (id, userId, employeeId, authorizationId, action, result, ip, userAgent, detail, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [
      input.id,
      input.userId || '',
      input.employeeId || '',
      input.authorizationId || '',
      input.action,
      input.result || 'success',
      (input.ip || '').slice(0, 100),
      (input.userAgent || '').slice(0, 500),
      (input.detail || '').slice(0, 1000),
    ]
  )
}
