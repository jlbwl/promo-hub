import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Request, Response } from 'express'

vi.hoisted(() => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
})

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
  },
  maskPhone: vi.fn((phone: string) => (phone ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : '')),
}))

vi.mock('../../data/index.js', () => ({
  readUser: vi.fn(),
  readUsersPaged: vi.fn(),
  readManagers: vi.fn(),
  readManager: vi.fn(),
  updateUser: vi.fn(),
  updateManager: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../utils/sms.js', () => ({
  verifySmsCode: vi.fn(),
  sendSmsCode: vi.fn(),
  generateSmsCode: vi.fn(),
  saveSmsCode: vi.fn(),
  deleteSmsCode: vi.fn(),
}))

vi.mock('../../utils/auditLog.js', () => ({
  logAdminOperation: vi.fn(),
}))

vi.mock('../../utils/auditDetail.js', () => ({
  buildAuditDetail: vi.fn(() => ({})),
  maskPhone: vi.fn((phone: string) => phone),
}))

vi.mock('../../services/UserService.js', () => ({
  userService: { disableUserAndPurge: vi.fn() },
}))

vi.mock('../../services/ManagerService.js', () => ({
  managerService: { updateManagerStatus: vi.fn() },
}))

vi.mock('../../services/DeletionGuardService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/DeletionGuardService.js')>()
  return {
    ...actual,
    getManagerDeletionBlockers: vi.fn(async () => new Map()),
    getUserDeletionBlockers: vi.fn(async () => new Map()),
  }
})

import { readUser, readUsersPaged, readManagers, readManager, withTransaction } from '../../data/index.js'
import { withTransaction as dbWithTransaction } from '../../db.js'
import { verifySmsCode } from '../../utils/sms.js'
import { getManagerDeletionBlockers, getUserDeletionBlockers } from '../../services/DeletionGuardService.js'
import { userService } from '../../services/UserService.js'
import { deleteUser, getUsers } from '../user-admin.controller.js'
import { deleteManagerWithCascade, getManagers } from '../manager.controller.js'

const makeRes = () => {
  const res = { status: vi.fn(), json: vi.fn(), setHeader: vi.fn() }
  res.status.mockReturnValue(res)
  return res as unknown as Response & typeof res
}

const bodyOf = (res: ReturnType<typeof makeRes>) => res.json.mock.calls[0]?.[0] as {
  code?: number
  message?: string
  data?: unknown
}

const adminRequest = (id: string, smsCode = '123456') => ({
  body: { smsCode },
  query: {},
  params: { id },
  user: { id: 'a_1', phone: '13900139000', role: 'admin' },
} as unknown as Request)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(verifySmsCode).mockReturnValue(true)
  vi.mocked(withTransaction).mockResolvedValue(undefined)
  vi.mocked(dbWithTransaction).mockResolvedValue(undefined)
  vi.mocked(getUserDeletionBlockers).mockResolvedValue(new Map())
  vi.mocked(getManagerDeletionBlockers).mockResolvedValue(new Map())
})

describe('渠道/团队删除受「有效业务数据」约束', () => {
  it('deleteUser：有有效业务数据时拒绝停用并给出可读原因', async () => {
    vi.mocked(readUser).mockResolvedValueOnce(
      { id: 'u_1', nickname: '张三', phone: '13800138000', teamName: '华东一区', status: 'active' } as never
    )
    vi.mocked(getUserDeletionBlockers).mockResolvedValueOnce(new Map([
      ['u_1', [{ label: '有效订单', count: 2 }, { label: '佣金记录', count: 1 }]],
    ]))

    const next = vi.fn()
    await deleteUser(adminRequest('u_1'), makeRes(), next)

    expect(next).toHaveBeenCalled()
    const error = next.mock.calls[0][0] as { statusCode?: number; message?: string }
    expect(error.statusCode).toBe(400)
    expect(error.message).toContain('团队「华东一区」')
    expect(error.message).toContain('存在 3 条关联业务数据')
    // 该接口实际只停用账号：提示按停用语义表述，不再说「不允许删除」
    expect(error.message).toContain('暂不支持停用账号')
    expect(error.message).toContain('订单与佣金等资金记录会保留')
    expect(error.message).not.toContain('不允许删除')
    // 守卫先于验证码核验：被拦下时不消费验证码
    expect(verifySmsCode).not.toHaveBeenCalled()
    expect(withTransaction).not.toHaveBeenCalled()
  })

  it('deleteUser：未命中守卫时先核验验证码，验证码错误仍按原样拒绝', async () => {
    vi.mocked(readUser).mockResolvedValueOnce(
      { id: 'u_1', nickname: '张三', phone: '13800138000', teamName: '华东一区', status: 'active' } as never
    )
    vi.mocked(verifySmsCode).mockReturnValueOnce(false)

    const next = vi.fn()
    await deleteUser(adminRequest('u_1'), makeRes(), next)

    const error = next.mock.calls[0][0] as { statusCode?: number; message?: string }
    expect(error.statusCode).toBe(400)
    expect(error.message).toContain('验证码错误、已过期或已被使用')
    expect(verifySmsCode).toHaveBeenCalledWith('admin-delete', '13900139000', '123456')
    expect(userService.disableUserAndPurge).not.toHaveBeenCalled()
  })

  it('deleteUser：无关联数据时先核验验证码再停用', async () => {
    vi.mocked(readUser).mockResolvedValueOnce(
      { id: 'u_1', nickname: '张三', phone: '13800138000', teamName: '华东一区', status: 'active' } as never
    )

    const res = makeRes()
    await deleteUser(adminRequest('u_1'), res, vi.fn())

    expect(bodyOf(res).code).toBe(0)
    expect(verifySmsCode).toHaveBeenCalledWith('admin-delete', '13900139000', '123456')
    expect(userService.disableUserAndPurge).toHaveBeenCalledWith('u_1')
    // 顺序：先查守卫，命中才核验验证码
    expect(vi.mocked(getUserDeletionBlockers).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(verifySmsCode).mock.invocationCallOrder[0])
  })

  it('deleteManagerWithCascade：有有效业务数据时拒绝删除并给出可读原因', async () => {
    vi.mocked(readManager).mockResolvedValueOnce({ id: 'm_1', name: '经理A', teamName: '华南二区' } as never)
    vi.mocked(getManagerDeletionBlockers).mockResolvedValueOnce(new Map([
      ['m_1', [{ label: '渠道产品', count: 1 }]],
    ]))

    const res = makeRes()
    await deleteManagerWithCascade(adminRequest('m_1'), res)

    expect(res.status).toHaveBeenCalledWith(400)
    const body = bodyOf(res)
    expect(body.code).toBe(400)
    expect(body.message).toContain('渠道「华南二区」')
    expect(body.message).toContain('存在 1 条关联业务数据')
    expect(body.message).toContain('不允许删除')
    expect(dbWithTransaction).not.toHaveBeenCalled()
  })

  it('deleteManagerWithCascade：无关联数据时仍按原流程删除', async () => {
    vi.mocked(readManager).mockResolvedValueOnce({ id: 'm_1', name: '经理A', teamName: '华南二区' } as never)

    const res = makeRes()
    await deleteManagerWithCascade(adminRequest('m_1'), res)

    expect(bodyOf(res).code).toBe(0)
    expect(dbWithTransaction).toHaveBeenCalledTimes(1)
  })
})

describe('列表接口返回删除可用性', () => {
  it('getManagers：标记仍有业务数据的渠道并附原因', async () => {
    vi.mocked(readManagers).mockResolvedValueOnce([
      { id: 'm1', teamName: '华东一区', name: '经理A', password: 'x' },
      { id: 'm2', teamName: '华南二区', name: '经理B', password: 'y' },
    ] as never)
    vi.mocked(getManagerDeletionBlockers).mockResolvedValueOnce(new Map([
      ['m1', [{ label: '有效订单', count: 2 }]],
    ]))

    const res = makeRes()
    await getManagers({} as Request, res)

    const list = bodyOf(res).data as Array<{ id: string; deleteBlocked: boolean; deleteBlockedReason: string; password?: string }>
    expect(list[0].deleteBlocked).toBe(true)
    expect(list[0].deleteBlockedReason).toContain('不允许删除')
    expect(list[1].deleteBlocked).toBe(false)
    expect(list[1].deleteBlockedReason).toBe('')
    expect(list[0].password).toBeUndefined()
  })

  it('getManagers：默认排除团队放单，accountType=all 时一并返回（Q9）', async () => {
    vi.mocked(readManagers).mockResolvedValue([
      { id: 'm1', teamName: '华东一区', name: '经理A', accountType: 'manager' },
      { id: 'm2', teamName: '', name: '团队放单B', accountType: 'publisher' },
    ] as never)

    const res = makeRes()
    await getManagers({ query: {} } as unknown as Request, res)

    const list = bodyOf(res).data as Array<{ id: string }>
    expect(list.map((item) => item.id)).toEqual(['m1'])

    const allRes = makeRes()
    await getManagers({ query: { accountType: 'all' } } as unknown as Request, allRes)

    const allList = bodyOf(allRes).data as Array<{ id: string }>
    expect(allList.map((item) => item.id)).toEqual(['m1', 'm2'])
  })

  it('getUsers：标记仍有业务数据的团队并附原因', async () => {
    vi.mocked(readUsersPaged).mockResolvedValueOnce({
      list: [
        { id: 'u1', nickname: '张三', phone: '13800138000', teamName: '华东一区', status: 'active', createdAt: '2026-01-01' },
        { id: 'u2', nickname: '李四', phone: '13900139000', teamName: '华南二区', status: 'active', createdAt: '2026-01-02' },
      ],
      total: 2,
    } as never)
    vi.mocked(getUserDeletionBlockers).mockResolvedValueOnce(new Map([
      ['u1', [{ label: '有效订单', count: 1 }]],
    ]))

    const res = makeRes()
    await getUsers({ query: {} } as unknown as Request, res, vi.fn())

    const data = bodyOf(res).data as { list: Array<{ id: string; deleteBlocked: boolean; deleteBlockedReason: string }> }
    expect(data.list[0].deleteBlocked).toBe(true)
    expect(data.list[0].deleteBlockedReason).toContain('团队「华东一区」')
    expect(data.list[0].deleteBlockedReason).toContain('暂不支持停用账号')
    expect(data.list[0].deleteBlockedReason).not.toContain('不允许删除')
    expect(data.list[1].deleteBlocked).toBe(false)
    expect(data.list[1].deleteBlockedReason).toBe('')
  })
})
