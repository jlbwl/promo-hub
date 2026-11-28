import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Request } from 'express'

vi.mock('../logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
  },
}))

vi.mock('../../data/index.js', () => ({
  insertOperationLog: vi.fn(),
  readAdminById: vi.fn(),
  readManager: vi.fn(),
  readEmployeeById: vi.fn(),
  readUser: vi.fn(),
}))

import {
  insertOperationLog,
  readAdminById,
  readManager,
  readEmployeeById,
  readUser,
} from '../../data/index.js'
import { logAdminOperation } from '../auditLog.js'

const info = {
  operationType: 'update' as const,
  targetType: 'user' as const,
  targetId: 'u_1',
  targetName: '测试用户',
}

function makeReq(user: NonNullable<Request['user']>): Request {
  return { user } as Request
}

describe('logAdminOperation 操作人姓名', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('管理员 access token 无 nickname 时回查 admins 表姓名', async () => {
    vi.mocked(readAdminById).mockResolvedValue({ id: 'admin_1', name: '超级管理员' } as never)

    await logAdminOperation(makeReq({ id: 'admin_1', phone: '13800000000', role: 'admin' }), info)

    expect(readAdminById).toHaveBeenCalledWith('admin_1')
    expect(insertOperationLog).toHaveBeenCalledWith(
      expect.objectContaining({ adminId: 'admin_1', adminName: '超级管理员' })
    )
  })

  it('渠道经理回查 managers 表姓名', async () => {
    vi.mocked(readManager).mockResolvedValue({ id: 'm_1', name: '渠道_亿壹' } as never)

    await logAdminOperation(makeReq({ id: 'm_1', phone: '13900000000', role: 'manager' }), info)

    expect(insertOperationLog).toHaveBeenCalledWith(
      expect.objectContaining({ adminName: '渠道_亿壹' })
    )
  })

  it('员工与普通用户回查各自账号昵称', async () => {
    vi.mocked(readEmployeeById).mockResolvedValue({ id: 'emp_1', nickname: '员工4401' } as never)
    vi.mocked(readUser).mockResolvedValue({ id: 'u_1', nickname: '用户3503' } as never)

    await logAdminOperation(makeReq({ id: 'emp_1', phone: '13700000000', role: 'employee' }), info)
    await logAdminOperation(makeReq({ id: 'u_1', phone: '13600000000', role: 'user' }), info)

    expect(insertOperationLog).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ adminName: '员工4401' })
    )
    expect(insertOperationLog).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ adminName: '用户3503' })
    )
  })

  it('账号查不到时回退手机号，不写「未知管理员」', async () => {
    vi.mocked(readAdminById).mockResolvedValue(null)

    await logAdminOperation(makeReq({ id: 'admin_x', phone: '13500000000', role: 'admin' }), info)

    expect(insertOperationLog).toHaveBeenCalledWith(
      expect.objectContaining({ adminName: '13500000000' })
    )
  })

  it('回查异常不阻塞审计写入，回退手机号', async () => {
    vi.mocked(readAdminById).mockRejectedValue(new Error('db down'))

    await logAdminOperation(makeReq({ id: 'admin_1', phone: '13400000000', role: 'admin' }), info)

    expect(insertOperationLog).toHaveBeenCalledWith(
      expect.objectContaining({ adminName: '13400000000' })
    )
  })
})
