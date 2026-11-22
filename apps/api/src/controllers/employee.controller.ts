import crypto from 'crypto'
import { Request, Response } from 'express'
import { sendSuccess, sendError, sendServerError } from '../utils/response.js'
import {
  readEmployeeByPhone,
  readEmployeeById,
  readEmployeesByUserId,
  insertEmployee,
  deleteEmployee,
  updateEmployee,
  readUser,
  readUserByPhone,
  bumpEmployeeAuthVersion,
  insertEmployeeAuthorization,
  readActiveAuthorizationByCodeHash,
  readEmployeeAuthorizationById,
  readEmployeeAuthorizationsByEmployeeId,
  revokeActiveEmployeeAuthorizations,
  revokeEmployeeAuthorizationById,
  consumeAuthorizationAndBindDevice,
  readActiveEmployeeDevice,
  readEmployeeDevices,
  touchEmployeeDevice,
  revokeEmployeeDeviceById,
  deleteEmployeeAuthorizationArtifacts,
  insertEmployeeAuthLog,
  type EmployeeInput,
  type EmployeeAuthLogInput,
} from '../data/index.js'
import { generateTokens, revokeAllRefreshTokens } from '../middleware/auth.js'
import { hashPassword, verifyPassword } from '../utils/password.js'

// ============================================
// 授权登录辅助
// ============================================

/** 授权码有效期（分钟），可用环境变量覆盖，限定在 5~1440 分钟 */
const AUTHORIZATION_TTL_MINUTES = (() => {
  const parsed = Number(process.env.EMPLOYEE_AUTH_TTL_MINUTES)
  if (!Number.isFinite(parsed) || parsed <= 0) return 30
  return Math.min(1440, Math.max(5, Math.floor(parsed)))
})()

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

/** 生成一次性授权码明文（url-safe，便于复制/放进链接） */
function createAuthorizationCode(): string {
  return crypto.randomBytes(24).toString('base64url')
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for']
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded
  return String(raw || req.socket?.remoteAddress || '').split(',')[0].trim().slice(0, 100)
}

function getUserAgent(req: Request): string {
  return String(req.headers['user-agent'] || '').slice(0, 500)
}

function audit(action: EmployeeAuthLogInput['action'], data: Omit<EmployeeAuthLogInput, 'id' | 'action'>): void {
  // 审计失败不影响主流程，仅记录
  void insertEmployeeAuthLog({
    id: `eal_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    action,
    ...data,
  }).catch(() => undefined)
}

/**
 * 员工登录链接：约定为「相对用户端部署 base 的路径」，不含 origin 与 /user 前缀。
 * 前端用 import.meta.env.BASE_URL + 当前域名拼成完整地址，后端不感知部署前缀。
 * code 统一在此做 URL 编码，前端解析时由路由 query 自动解码一次。
 */
function buildAuthorizationLink(code: string): string {
  return `/employee/login?code=${encodeURIComponent(code)}`
}

// ============================================
// 员工子账户管理
// ============================================

/**
 * 从会话中解析可操作的 userId：
 * - user 角色：强制使用本人 id，忽略请求体中的 userId（防止越权创建/查看他人员工）
 * - admin 角色：允许使用请求体指定的 userId
 */
function resolveUserId(req: Request, bodyUserId?: string): string | null {
  if (req.user?.role === 'admin') {
    return bodyUserId || null
  }
  return req.user?.id || null
}

/**
 * 归属校验：user 角色只能操作自己名下的员工；admin 可操作任意
 */
function canManageEmployee(req: Request, employee: { userId: string }): boolean {
  if (req.user?.role === 'admin') return true
  return employee.userId === req.user?.id
}

/** 脱敏：剔除 password 字段 */
function maskEmployee<T extends { password?: string }>(e: T): Omit<T, 'password'> {
  const { password, ...rest } = e
  return rest
}

/**
 * 创建员工子账户
 */
export const createEmployee = async (req: Request, res: Response): Promise<void> => {
  try {
    const { phone, password, nickname, expiresHours } = req.body
    const userId = resolveUserId(req, req.body.userId)

    if (!userId) {
      return sendError(res, '缺少用户ID', 1)
    }
    if (!phone || !/^1[3-9]\d{9}$/.test(phone)) {
      return sendError(res, '手机号格式不正确', 1)
    }
    if (!password || password.length < 6) {
      return sendError(res, '密码至少6位', 1)
    }
    if (!expiresHours || expiresHours < 1) {
      return sendError(res, '有效期至少1小时', 1)
    }

    const existing = await readEmployeeByPhone(phone)
    if (existing) {
      return sendError(res, '该手机号已被注册为员工', 1)
    }

    // 员工手机号与普通用户手机号一致性：同一手机号不得同时是普通用户和员工
    const existingUser = await readUserByPhone(phone)
    if (existingUser) {
      return sendError(res, '该手机号已注册为普通用户，请更换员工手机号', 1)
    }

    // 过期时间 = 当前时刻 + N 小时，用 Date 对象直传
    // mysql2 写入/读取 DATETIME 均按连接时区（+08:00），避免本地运算+toISOString 双重时区偏移
    const expiresAt = new Date(Date.now() + expiresHours * 3600 * 1000)

    const hashedPassword = await hashPassword(password)
    const employee: EmployeeInput = {
      id: `emp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      userId,
      phone,
      password: hashedPassword,
      nickname: nickname || `员工${phone.slice(-4)}`,
      expiresAt,
      status: 'active',
    }

    await insertEmployee(employee)

    sendSuccess(res, maskEmployee(employee), '创建成功')
  } catch (err) {
    sendServerError(res, err, '创建失败')
  }
}

/**
 * 获取当前用户的员工列表
 */
export const getEmployees = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = resolveUserId(req, req.query.userId as string | undefined)

    if (!userId) {
      return sendError(res, '缺少用户ID', 1)
    }

    const employees = await readEmployeesByUserId(userId)
    sendSuccess(res, employees.map(maskEmployee), 'success')
  } catch (err) {
    sendServerError(res, err, '获取失败')
  }
}

/**
 * 获取员工详情
 */
export const getEmployeeById = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string
    const employee = await readEmployeeById(id)
    if (!employee) {
      return sendError(res, '员工不存在', 1)
    }
    if (!canManageEmployee(req, employee)) {
      return sendError(res, '无权访问该员工', 403)
    }
    sendSuccess(res, maskEmployee(employee), 'success')
  } catch (err) {
    sendServerError(res, err, '获取失败')
  }
}

/**
 * 删除员工
 */
export const deleteEmployeeById = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string
    const employee = await readEmployeeById(id)
    if (!employee) {
      return sendError(res, '员工不存在', 1)
    }
    if (!canManageEmployee(req, employee)) {
      return sendError(res, '无权操作该员工', 403)
    }
    // 显式撤销 refresh token：删除后即便令牌仍在缓存也无法继续使用
    await revokeAllRefreshTokens('employee', id)
    await bumpEmployeeAuthVersion(id)
    await deleteEmployee(id)
    await deleteEmployeeAuthorizationArtifacts(id)
    audit('delete_employee', {
      userId: employee.userId,
      employeeId: id,
      ip: getClientIp(req),
      userAgent: getUserAgent(req),
      detail: '主账户删除员工并撤销其会话',
    })
    sendSuccess(res, null, '删除成功')
  } catch (err) {
    sendServerError(res, err, '删除失败')
  }
}

/**
 * 更新员工子账户（手机号不允许修改）
 */
export const updateEmployeeById = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string
    const { password, nickname, expiresHours } = req.body

    const employee = await readEmployeeById(id)
    if (!employee) {
      return sendError(res, '员工不存在', 1)
    }
    if (!canManageEmployee(req, employee)) {
      return sendError(res, '无权操作该员工', 403)
    }

    const updateFields: Record<string, unknown> = {}

    if (password && password.length >= 6) {
      updateFields.password = await hashPassword(password)
    }

    if (nickname) {
      updateFields.nickname = nickname
    }

    if (expiresHours && expiresHours >= 1) {
      // 同创建逻辑：Date 对象直传，避免双重时区偏移
      updateFields.expiresAt = new Date(Date.now() + expiresHours * 3600 * 1000)
    }

    if (Object.keys(updateFields).length === 0) {
      return sendError(res, '没有需要更新的字段', 1)
    }

    await updateEmployee(id, updateFields)

    // 管理员/主账户重置员工密码后，吊销该员工已签发的全部 refresh token，
    // 并递增会话版本，使已发出的 access token 在下一次请求也失效
    if (updateFields.password) {
      await bumpEmployeeAuthVersion(id)
      await revokeAllRefreshTokens('employee', id)
    }

    const updated = await readEmployeeById(id)
    sendSuccess(res, updated ? maskEmployee(updated) : null, '更新成功')
  } catch (err) {
    sendServerError(res, err, '更新失败')
  }
}

// ============================================
// 员工登录验证
// ============================================

/**
 * 员工登录验证
 */
export const employeeLogin = async (req: Request, res: Response): Promise<void> => {
  try {
    const { phone, password } = req.body
    
    if (!phone || !password) {
      return sendError(res, '请输入手机号和密码', 1)
    }
    
    const employee = await readEmployeeByPhone(phone)
    
    if (!employee) {
      return sendError(res, '手机号、密码错误或账户已过期', 1)
    }
    
    const passwordValid = await verifyPassword(password, employee.password)
    if (!passwordValid) {
      return sendError(res, '手机号、密码错误或账户已过期', 1)
    }
    
    const now = new Date()
    const expiresAt = new Date(employee.expiresAt as string)
    if (expiresAt < now || employee.status !== 'active') {
      return sendError(res, '手机号、密码错误或账户已过期', 1)
    }
    
    // 员工依赖主账户存在且启用：主账户被删除/禁用后不得继续登录
    const user = await readUser(employee.userId)
    if (!user || (user.status || 'active') !== 'active') {
      return sendError(res, '手机号、密码错误或账户已过期', 1)
    }

    // 强制授权：只允许在已绑定设备上密码登录；未授权设备一律重新授权
    const rawDeviceId = String(req.body.deviceId || '').trim()
    if (!rawDeviceId) {
      return sendError(res, '该设备未授权，请使用主账户提供的授权码登录', 1, 400, {
        reason: 'NEED_AUTHORIZATION',
      })
    }
    const device = await readActiveEmployeeDevice(employee.id, sha256(rawDeviceId))
    if (!device) {
      return sendError(res, '该设备未授权，请使用主账户提供的授权码登录', 1, 400, {
        reason: 'NEED_AUTHORIZATION',
      })
    }
    await touchEmployeeDevice(device.id)

    const authUser = {
      id: employee.id,
      phone: employee.phone,
      role: 'employee' as const,
      nickname: employee.nickname,
      userId: employee.userId,
      authVersion: String(employee.authVersion ?? 0),
      deviceId: device.id,
    }
    const tokens = await generateTokens(authUser)
    
    sendSuccess(res, {
      token: tokens.token,
      refreshToken: tokens.refreshToken,
      employee: { ...employee, password: '******' },
      user: { id: user.id, phone: user.phone, nickname: user.nickname }
    }, '登录成功')
  } catch (err) {
    sendServerError(res, err, '登录失败')
  }
}

/**
 * 检查员工账户是否有效
 */
export const validateEmployee = async (req: Request, res: Response): Promise<void> => {
  try {
    const { employeeId } = req.body
    
    if (!employeeId) {
      return sendError(res, '缺少员工ID', 1)
    }
    
    const employee = await readEmployeeById(employeeId)
    if (!employee || employee.status !== 'active') {
      return sendError(res, '账户不存在或已被禁用', 1)
    }

    // O12：仅允许本人、其所属账号或管理员查看，避免按 ID 枚举员工有效期
    const current = req.user
    const canView = !!current && (
      current.role === 'admin' ||
      current.id === employee.id ||
      current.id === employee.userId
    )
    if (!canView) {
      return sendError(res, '无权查看该员工', 1)
    }

    const now = new Date()
    const expiresAt = new Date(employee.expiresAt as string)
    
    if (expiresAt < now) {
      return sendError(res, '账户已过期', 1)
    }
    
    sendSuccess(res, { expiresAt: employee.expiresAt }, '账户有效')
  } catch (err) {
    sendServerError(res, err, '验证失败')
  }
}

// ============================================
// 主账户授权管理（生成 / 撤销 / 设备）
// ============================================

/**
 * 生成一次性授权码：明文只在本次响应返回，落库仅存哈希。
 * 同一员工生成新码会作废旧码，避免多码并存。
 */
export const createEmployeeAuthorization = async (req: Request, res: Response): Promise<void> => {
  try {
    const employeeId = req.params.id as string
    const employee = await readEmployeeById(employeeId)
    if (!employee) {
      return sendError(res, '员工不存在', 1)
    }
    if (!canManageEmployee(req, employee)) {
      return sendError(res, '无权操作该员工', 403)
    }
    if (employee.status !== 'active' || (employee.expiresAt && new Date(employee.expiresAt) < new Date())) {
      return sendError(res, '员工已停用或已过期，无法生成授权', 1)
    }
    const main = await readUser(employee.userId)
    if (!main || (main.status || 'active') !== 'active') {
      return sendError(res, '主账户已停用，无法生成授权', 1)
    }

    await revokeActiveEmployeeAuthorizations(employeeId, 'replaced_by_new_authorization')

    const code = createAuthorizationCode()
    const authorizationId = `eath_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
    const expiresAt = new Date(Date.now() + AUTHORIZATION_TTL_MINUTES * 60 * 1000)
    await insertEmployeeAuthorization({
      id: authorizationId,
      employeeId,
      userId: employee.userId,
      codeHash: sha256(code),
      expiresAt,
      createdBy: req.user?.id || '',
    })

    audit('generate', {
      userId: employee.userId,
      employeeId,
      authorizationId,
      ip: getClientIp(req),
      userAgent: getUserAgent(req),
      detail: `生成授权码，${AUTHORIZATION_TTL_MINUTES} 分钟内有效`,
    })

    sendSuccess(res, {
      authorizationId,
      code,
      link: buildAuthorizationLink(code),
      expiresAt: expiresAt.toISOString(),
      ttlMinutes: AUTHORIZATION_TTL_MINUTES,
    }, '授权码已生成')
  } catch (err) {
    sendServerError(res, err, '生成授权失败')
  }
}

/** 单次批量上限，避免误选全量造成过大响应 */
const BATCH_AUTHORIZATION_MAX = 50

/**
 * 批量生成一次性授权码：为多个现有员工各生成一个码。
 * 规则与单个生成一致：一次性、同一有效期、逐条审计、只返回本次明文。
 */
export const batchCreateEmployeeAuthorizations = async (req: Request, res: Response): Promise<void> => {
  try {
    const rawIds: unknown[] = Array.isArray(req.body.employeeIds) ? req.body.employeeIds : []
    const employeeIds: string[] = Array.from(new Set(
      rawIds
        .map((value) => String(value || '').trim())
        .filter((value) => value.length > 0)
    ))
    if (employeeIds.length === 0) {
      return sendError(res, '请选择要授权的员工', 1, 400)
    }
    if (employeeIds.length > BATCH_AUTHORIZATION_MAX) {
      return sendError(res, `单次最多为 ${BATCH_AUTHORIZATION_MAX} 名员工生成授权`, 1, 400)
    }

    const expiresAt = new Date(Date.now() + AUTHORIZATION_TTL_MINUTES * 60 * 1000)
    const items: Array<Record<string, unknown>> = []

    for (const employeeId of employeeIds) {
      const employee = await readEmployeeById(employeeId)
      if (!employee) {
        items.push({ employeeId, ok: false, message: '员工不存在' })
        continue
      }
      if (!canManageEmployee(req, employee)) {
        items.push({ employeeId, ok: false, message: '无权操作该员工' })
        continue
      }
      if (employee.status !== 'active' || (employee.expiresAt && new Date(employee.expiresAt) < new Date())) {
        items.push({ employeeId, ok: false, employeeName: employee.nickname, message: '员工已停用或已过期' })
        continue
      }
      const main = await readUser(employee.userId)
      if (!main || (main.status || 'active') !== 'active') {
        items.push({ employeeId, ok: false, employeeName: employee.nickname, message: '主账户已停用' })
        continue
      }

      await revokeActiveEmployeeAuthorizations(employeeId, 'replaced_by_batch_authorization')

      const code = createAuthorizationCode()
      const authorizationId = `eath_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
      await insertEmployeeAuthorization({
        id: authorizationId,
        employeeId,
        userId: employee.userId,
        codeHash: sha256(code),
        expiresAt,
        createdBy: req.user?.id || '',
      })
      audit('generate', {
        userId: employee.userId,
        employeeId,
        authorizationId,
        ip: getClientIp(req),
        userAgent: getUserAgent(req),
        detail: `批量生成授权码，${AUTHORIZATION_TTL_MINUTES} 分钟内有效`,
      })
      items.push({
        employeeId,
        ok: true,
        employeeName: employee.nickname,
        phone: employee.phone,
        authorizationId,
        code,
        link: buildAuthorizationLink(code),
        expiresAt: expiresAt.toISOString(),
      })
    }

    const successCount = items.filter((item) => item.ok === true).length
    sendSuccess(res, {
      total: employeeIds.length,
      successCount,
      failedCount: employeeIds.length - successCount,
      ttlMinutes: AUTHORIZATION_TTL_MINUTES,
      expiresAt: expiresAt.toISOString(),
      items,
    }, `已生成 ${successCount} 个授权码`)
  } catch (err) {
    sendServerError(res, err, '批量生成授权失败')
  }
}

/**
 * 查看员工授权记录（不返回授权码明文）
 */
export const listEmployeeAuthorizations = async (req: Request, res: Response): Promise<void> => {
  try {
    const employeeId = req.params.id as string
    const employee = await readEmployeeById(employeeId)
    if (!employee) {
      return sendError(res, '员工不存在', 1)
    }
    if (!canManageEmployee(req, employee)) {
      return sendError(res, '无权访问该员工', 403)
    }
    const rows = await readEmployeeAuthorizationsByEmployeeId(employeeId)
    sendSuccess(res, rows.map((row) => ({
      id: row.id,
      status: row.status,
      expiresAt: row.expiresAt,
      usedAt: row.usedAt || null,
      revokedAt: row.revokedAt || null,
      revokeReason: row.revokeReason || '',
      createdAt: row.createdAt,
    })), 'success')
  } catch (err) {
    sendServerError(res, err, '获取授权记录失败')
  }
}

/**
 * 撤销授权：立即失效该员工所有已登录会话（access + refresh）
 */
export const revokeEmployeeAuthorization = async (req: Request, res: Response): Promise<void> => {
  try {
    const authorizationId = req.params.authorizationId as string
    const authorization = await readEmployeeAuthorizationById(authorizationId)
    if (!authorization) {
      return sendError(res, '授权记录不存在', 1)
    }
    const employee = await readEmployeeById(authorization.employeeId)
    if (!employee) {
      return sendError(res, '员工不存在', 1)
    }
    if (!canManageEmployee(req, employee)) {
      return sendError(res, '无权操作该员工', 403)
    }
    const revoked = await revokeEmployeeAuthorizationById(authorizationId, 'revoked_by_owner')
    if (!revoked) {
      return sendError(res, '该授权已使用或已撤销', 1)
    }
    // 撤销的是尚未使用的一次性授权码，不影响已绑定设备的会话；
    // 需要让某台设备下线请使用「解绑设备」。
    audit('revoke', {
      userId: employee.userId,
      employeeId: employee.id,
      authorizationId,
      ip: getClientIp(req),
      userAgent: getUserAgent(req),
      detail: '主账户撤销未使用的授权码',
    })
    sendSuccess(res, null, '授权已撤销')
  } catch (err) {
    sendServerError(res, err, '撤销授权失败')
  }
}

/**
 * 员工已绑定设备列表
 */
export const listEmployeeDevices = async (req: Request, res: Response): Promise<void> => {
  try {
    const employeeId = req.params.id as string
    const employee = await readEmployeeById(employeeId)
    if (!employee) {
      return sendError(res, '员工不存在', 1)
    }
    if (!canManageEmployee(req, employee)) {
      return sendError(res, '无权访问该员工', 403)
    }
    const devices = await readEmployeeDevices(employeeId)
    sendSuccess(res, devices.map((device) => ({
      id: device.id,
      deviceName: device.deviceName || '',
      boundAt: device.boundAt,
      lastSeenAt: device.lastSeenAt || null,
    })), 'success')
  } catch (err) {
    sendServerError(res, err, '获取设备列表失败')
  }
}

/**
 * 解绑设备：该设备上的员工会话立即失效，再次登录需重新授权
 */
export const revokeEmployeeDevice = async (req: Request, res: Response): Promise<void> => {
  try {
    const employeeId = req.params.id as string
    const deviceId = req.params.deviceId as string
    const employee = await readEmployeeById(employeeId)
    if (!employee) {
      return sendError(res, '员工不存在', 1)
    }
    if (!canManageEmployee(req, employee)) {
      return sendError(res, '无权操作该员工', 403)
    }
    const revoked = await revokeEmployeeDeviceById(deviceId, employeeId)
    if (!revoked) {
      return sendError(res, '设备不存在或已解绑', 1)
    }
    // 多设备：只撤销本设备记录，该设备的 access/refresh 会在下一次校验失败；
    // 其它已绑定设备不受影响。
    audit('unbind_device', {
      userId: employee.userId,
      employeeId,
      ip: getClientIp(req),
      userAgent: getUserAgent(req),
      detail: `解绑设备 ${deviceId}（仅该设备失效）`,
    })
    sendSuccess(res, null, '设备已解绑')
  } catch (err) {
    sendServerError(res, err, '解绑设备失败')
  }
}

/**
 * 员工用授权码兑换登录：一次性核销 + 绑定设备 + 签发 token
 */
export const exchangeEmployeeAuthorization = async (req: Request, res: Response): Promise<void> => {
  const ip = getClientIp(req)
  const userAgent = getUserAgent(req)
  try {
    const code = String(req.body.code || '').trim()
    const deviceId = String(req.body.deviceId || '').trim()
    const deviceName = String(req.body.deviceName || '').trim().slice(0, 200)

    if (!code) {
      return sendError(res, '请输入授权码', 1, 400)
    }
    if (!deviceId) {
      return sendError(res, '设备标识缺失，请刷新页面重试', 1, 400)
    }

    const codeHash = sha256(code)
    const authorization = await readActiveAuthorizationByCodeHash(codeHash)
    if (!authorization) {
      audit('validate', {
        result: 'failure',
        ip,
        userAgent,
        detail: '授权码无效、已使用或已过期',
      })
      return sendError(res, '授权码无效、已使用或已过期，请向主账户重新获取', 1, 400)
    }

    const employee = await readEmployeeById(authorization.employeeId)
    if (!employee || employee.status !== 'active'
      || (employee.expiresAt && new Date(employee.expiresAt) < new Date())) {
      audit('validate', {
        userId: authorization.userId,
        employeeId: authorization.employeeId,
        authorizationId: authorization.id,
        result: 'failure',
        ip,
        userAgent,
        detail: '员工已停用或已过期',
      })
      return sendError(res, '员工账号已停用或已过期', 1, 400)
    }

    const main = await readUser(employee.userId)
    if (!main || (main.status || 'active') !== 'active') {
      audit('validate', {
        userId: employee.userId,
        employeeId: employee.id,
        authorizationId: authorization.id,
        result: 'failure',
        ip,
        userAgent,
        detail: '主账户已停用',
      })
      return sendError(res, '主账户已停用，无法授权登录', 1, 400)
    }

    const deviceRecordId = `edev_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
    const consumed = await consumeAuthorizationAndBindDevice({
      authorizationId: authorization.id,
      employeeId: employee.id,
      userId: employee.userId,
      deviceId: deviceRecordId,
      deviceIdHash: sha256(deviceId),
      deviceName,
      ip,
      userAgent,
    })
    if (!consumed) {
      // 并发下第二个请求会走到这里：授权码已被核销
      audit('validate', {
        userId: employee.userId,
        employeeId: employee.id,
        authorizationId: authorization.id,
        result: 'failure',
        ip,
        userAgent,
        detail: '授权码已被使用（并发核销）',
      })
      return sendError(res, '授权码已被使用，请向主账户重新获取', 1, 400)
    }

    const boundEmployee = await readEmployeeById(employee.id)
    const authUser = {
      id: employee.id,
      phone: employee.phone,
      role: 'employee' as const,
      nickname: employee.nickname,
      userId: employee.userId,
      authVersion: String(boundEmployee?.authVersion ?? 0),
      deviceId: deviceRecordId,
    }
    const tokens = await generateTokens(authUser)

    audit('bind', {
      userId: employee.userId,
      employeeId: employee.id,
      authorizationId: authorization.id,
      ip,
      userAgent: userAgent,
      detail: deviceName ? `绑定设备：${deviceName}` : '绑定设备',
    })

    sendSuccess(res, {
      token: tokens.token,
      refreshToken: tokens.refreshToken,
      employee: boundEmployee ? maskEmployee(boundEmployee) : null,
      user: { id: main.id, phone: main.phone, nickname: main.nickname },
    }, '授权成功')
  } catch (err) {
    sendServerError(res, err, '授权登录失败')
  }
}
