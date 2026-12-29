/**
 * 入驻审核与既有短信登录链路的衔接：
 * - 审核通过后，提交的法人实名手机号可以接收验证码并登录渠道经理后台；
 * - 未审核 / 已驳回的手机号不存在可用账号，短信登录失败（与既有防枚举口径一致）。
 *
 * 这里用内存数组模拟 managers / manager_applications 两张表，
 * 走真实的 service + managerSmsLogin 控制器，只 mock 持久化与短信网关。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

interface ApplicationRow {
  id: string
  phone: string
  licenseStorageKey: string
  licenseFileName: string
  licenseMime: string
  licenseSize: number
  idCardStorageKey: string
  idCardFileName: string
  idCardMime: string
  idCardSize: number
  teamName: string
  status: 'pending' | 'approved' | 'rejected'
  rejectReason: string
  handledBy: string
  handledAt: string | null
  managerId: string
  createdAt: string
  updatedAt: string
}

interface ManagerRow {
  id: string
  username: string
  password: string
  name: string
  phone: string
  teamName: string
  role: string
  status: string
  createdAt?: string
  updatedAt?: string
}

const store = vi.hoisted(() => ({
  applications: [] as ApplicationRow[],
  managers: [] as ManagerRow[],
}))

vi.mock('../../data/index.js', () => ({
  readManagers: vi.fn(async () => store.managers),
  readManager: vi.fn(async (id: string) => store.managers.find((m) => m.id === id) || null),
  readManagerByPhone: vi.fn(
    async (phone: string) => store.managers.find((m) => m.phone === phone) || null
  ),
  readUsers: vi.fn(async () => []),
  insertManager: vi.fn(async (manager: ManagerRow) => {
    store.managers.push({ ...manager })
  }),
  updateManager: vi.fn(async (id: string, fields: Partial<ManagerRow>) => {
    const target = store.managers.find((m) => m.id === id)
    if (target) Object.assign(target, fields)
  }),
  findManagerApplicationById: vi.fn(
    async (id: string) => store.applications.find((item) => item.id === id) || null
  ),
  findPendingManagerApplicationByPhone: vi.fn(
    async (phone: string) =>
      store.applications.find((item) => item.phone === phone && item.status === 'pending') || null
  ),
  // 进度查询取同一手机号最新一条申请
  findLatestManagerApplicationByPhone: vi.fn(async (phone: string) => {
    const matched = store.applications.filter((item) => item.phone === phone)
    return matched[matched.length - 1] || null
  }),
  insertManagerApplication: vi.fn(async (input: Record<string, unknown>) => {
    const row: ApplicationRow = {
      id: `ma_${store.applications.length + 1}`,
      phone: String(input.phone),
      licenseStorageKey: String(input.licenseStorageKey),
      licenseFileName: String(input.licenseFileName),
      licenseMime: String(input.licenseMime),
      licenseSize: Number(input.licenseSize),
      idCardStorageKey: String(input.idCardStorageKey),
      idCardFileName: String(input.idCardFileName),
      idCardMime: String(input.idCardMime),
      idCardSize: Number(input.idCardSize),
      teamName: String(input.teamName || ''),
      status: 'pending',
      rejectReason: '',
      handledBy: '',
      handledAt: null,
      managerId: '',
      createdAt: '2026-12-29 10:00:00',
      updatedAt: '2026-12-29 10:00:00',
    }
    store.applications.push(row)
    return row
  }),
  reviewManagerApplication: vi.fn(
    async (
      id: string,
      input: {
        status: 'approved' | 'rejected'
        rejectReason?: string
        handledBy: string
        managerId?: string
      }
    ) => {
      const row = store.applications.find((item) => item.id === id)
      if (!row || row.status !== 'pending') return false
      row.status = input.status
      row.rejectReason = input.rejectReason || ''
      row.handledBy = input.handledBy
      row.managerId = input.managerId || ''
      row.handledAt = '2026-12-29 11:00:00'
      return true
    }
  ),
  listManagerApplications: vi.fn(async () => store.applications),
  countManagerApplications: vi.fn(async () => store.applications.length),
  countPendingManagerApplications: vi.fn(
    async () => store.applications.filter((item) => item.status === 'pending').length
  ),
}))

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../middleware/auth.js', () => ({
  generateTokens: vi.fn(async () => ({ token: 'token-1', refreshToken: 'refresh-1' })),
  revokeAllRefreshTokens: vi.fn(),
}))

vi.mock('../../utils/sms.js', () => ({
  sendSmsCode: vi.fn(),
  generateSmsCode: vi.fn(),
  saveSmsCode: vi.fn(),
  verifySmsCode: vi.fn(async () => true),
  deleteSmsCode: vi.fn(),
}))

vi.mock('../../utils/auditLog.js', () => ({ logAdminOperation: vi.fn() }))

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), logError: vi.fn() },
}))

vi.mock('../../utils/password.js', () => ({
  hashPassword: vi.fn(),
  verifyPassword: vi.fn(),
}))

vi.mock('../../services/TeamNameService.js', () => ({
  renameTeamName: vi.fn(),
  ensureValidTeamName: (name: string) => String(name).trim(),
  withTeamNameReservation: async (
    _name: string,
    _ownerType: string,
    _ownerId: string,
    fn: (conn?: unknown) => Promise<unknown>
  ) => fn(undefined),
}))

vi.mock('../../services/ManagerService.js', () => ({ managerService: {} }))

vi.mock('../../services/DeletionGuardService.js', () => ({
  getManagerDeletionBlockers: vi.fn(),
  formatDeletionBlockedMessage: vi.fn(),
}))

vi.mock('../../services/cache/index.js', () => ({
  getCacheService: vi.fn(() => ({ set: vi.fn(), get: vi.fn(), delete: vi.fn() })),
}))

import { generateTokens } from '../../middleware/auth.js'
import { verifySmsCode, sendSmsCode } from '../../utils/sms.js'
import { managerApplicationService } from '../ManagerApplicationService.js'
import { managerSmsLogin, sendManagerSmsCode } from '../../controllers/manager.controller.js'

const mockGenerateTokens = vi.mocked(generateTokens)
const mockVerifySmsCode = vi.mocked(verifySmsCode)
const mockSendSmsCode = vi.mocked(sendSmsCode)

const makeRes = () => {
  const res = { status: vi.fn(), json: vi.fn(), setHeader: vi.fn() }
  res.status.mockReturnValue(res)
  return res as unknown as Response & typeof res
}

const loginReq = (phone: string): Request =>
  ({ body: { phone, code: '123456' }, params: {}, query: {} }) as unknown as Request

const responseBody = (res: ReturnType<typeof makeRes>) =>
  res.json.mock.calls[0]?.[0] as {
    code?: number
    message?: string
    data?: { token?: string; manager?: { phone?: string } }
  }

const seedPendingApplication = (phone: string): ApplicationRow => {
  const row: ApplicationRow = {
    id: `ma_${store.applications.length + 1}`,
    phone,
    licenseStorageKey: 'license.jpg',
    licenseFileName: '营业执照.jpg',
    licenseMime: 'image/jpeg',
    licenseSize: 1024,
    idCardStorageKey: 'idcard.jpg',
    idCardFileName: '身份证.jpg',
    idCardMime: 'image/jpeg',
    idCardSize: 1024,
    teamName: '',
    status: 'pending',
    rejectReason: '',
    handledBy: '',
    handledAt: null,
    managerId: '',
    createdAt: '2026-12-29 10:00:00',
    updatedAt: '2026-12-29 10:00:00',
  }
  store.applications.push(row)
  return row
}

beforeEach(() => {
  store.applications = []
  store.managers = []
  vi.clearAllMocks()
  mockVerifySmsCode.mockResolvedValue(true)
})

describe('入驻审核与短信登录', () => {
  it('审核通过后，提交的法人实名手机号可短信验证码登录', async () => {
    const application = seedPendingApplication('13900139000')

    await managerApplicationService.review({
      id: application.id,
      action: 'approve',
      teamName: '新渠道A',
      handledBy: '管理员',
    })

    const res = makeRes()
    await managerSmsLogin(loginReq('13900139000'), res)
    const body = responseBody(res)

    expect(res.status).not.toHaveBeenCalled()
    expect(body.code).toBe(0)
    expect(body.data?.token).toBe('token-1')
    expect(body.data?.manager?.phone).toBe('13900139000')
    expect(mockGenerateTokens).toHaveBeenCalledWith(
      expect.objectContaining({ phone: '13900139000', role: 'manager' })
    )
  })

  it('未审核的手机号不能登录，并明确提示未通过入驻审核', async () => {
    seedPendingApplication('13900139000')

    const res = makeRes()
    await managerSmsLogin(loginReq('13900139000'), res)
    const body = responseBody(res)

    expect(res.status).toHaveBeenCalledWith(403)
    expect(body.message).toBe('暂未通过入驻审核，请稍后再试')
    expect(body.data).toBeNull()
    // 未通过审核不校验验证码
    expect(mockVerifySmsCode).not.toHaveBeenCalled()
  })

  it('已驳回的手机号不能登录，并明确提示未通过入驻审核', async () => {
    const application = seedPendingApplication('13900139000')
    await managerApplicationService.review({
      id: application.id,
      action: 'reject',
      rejectReason: '证照不清晰',
      handledBy: '管理员',
    })

    const res = makeRes()
    await managerSmsLogin(loginReq('13900139000'), res)

    expect(res.status).toHaveBeenCalledWith(403)
    expect(responseBody(res).message).toBe('暂未通过入驻审核，请稍后再试')
  })

  it('未通过审核的手机号请求发码被拒绝，且不发送短信', async () => {
    const application = seedPendingApplication('13900139000')
    await managerApplicationService.review({
      id: application.id,
      action: 'reject',
      rejectReason: '证照不清晰',
      handledBy: '管理员',
    })

    const res = makeRes()
    await sendManagerSmsCode(loginReq('13900139000'), res)

    expect(res.status).toHaveBeenCalledWith(403)
    expect(responseBody(res).message).toBe('暂未通过入驻审核，请稍后再试')
    expect(mockSendSmsCode).not.toHaveBeenCalled()
  })

  it('进度查询：待审核、通过、驳回分别返回对应状态', async () => {
    const application = seedPendingApplication('13900139000')

    const pending = await managerApplicationService.progress('13900139000')
    expect(pending).toMatchObject({ found: true, status: 'pending', rejectReason: '' })

    await managerApplicationService.review({
      id: application.id,
      action: 'reject',
      rejectReason: '证照不清晰',
      handledBy: '管理员',
    })
    const rejected = await managerApplicationService.progress('13900139000')
    expect(rejected).toMatchObject({ found: true, status: 'rejected', rejectReason: '证照不清晰' })
  })

  it('进度查询：审核通过后返回已通过与渠道名称', async () => {
    const application = seedPendingApplication('13900139000')
    await managerApplicationService.review({
      id: application.id,
      action: 'approve',
      teamName: '新渠道A',
      handledBy: '管理员',
    })

    const progress = await managerApplicationService.progress('13900139000')
    expect(progress).toMatchObject({ found: true, status: 'approved', teamName: '新渠道A' })
  })

  it('进度查询：无申请记录返回 none，历史启用态渠道也视为已通过', async () => {
    const none = await managerApplicationService.progress('13900139100')
    expect(none).toMatchObject({ found: false, status: 'none' })

    store.managers.push({
      id: 'm_old', username: '老渠道', password: '', name: '老渠道', phone: '13900139200',
      teamName: '老渠道', role: 'manager', status: 'active',
    })
    const legacy = await managerApplicationService.progress('13900139200')
    expect(legacy).toMatchObject({ found: true, status: 'approved', teamName: '老渠道' })
  })

  it('审核通过创建的账号为启用态且不再保留明文密码', async () => {
    const application = seedPendingApplication('13900139000')

    await managerApplicationService.review({
      id: application.id,
      action: 'approve',
      handledBy: '管理员',
    })

    const manager = store.managers.find((item) => item.phone === '13900139000')
    expect(manager).toMatchObject({ status: 'active', role: 'manager', password: '' })
    // 通过短信登录的是同一个账号：只建一条，不另起一套登录体系
    expect(store.managers).toHaveLength(1)
  })
})
