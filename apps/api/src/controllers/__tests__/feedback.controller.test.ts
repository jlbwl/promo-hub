import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
    logRejection: vi.fn(),
  },
}))

vi.mock('../../utils/auditLog.js', () => ({
  logAdminOperation: vi.fn(),
}))

vi.mock('../../data/userFeedback.js', () => ({
  insertFeedback: vi.fn(),
  findFeedbackById: vi.fn(),
  listAdminFeedback: vi.fn(),
  countAdminFeedback: vi.fn(),
  updateFeedbackStatus: vi.fn(),
  countUnreadFeedback: vi.fn(),
}))

vi.mock('../../data/user.js', () => ({
  readUser: vi.fn(),
}))

vi.mock('../../data/employee.js', () => ({
  readEmployeeById: vi.fn(),
}))

import {
  countAdminFeedback,
  countUnreadFeedback,
  findFeedbackById,
  insertFeedback,
  listAdminFeedback,
  updateFeedbackStatus,
} from '../../data/userFeedback.js'
import { readUser } from '../../data/user.js'
import { readEmployeeById } from '../../data/employee.js'
import { logAdminOperation } from '../../utils/auditLog.js'
import {
  adminFeedbackUnreadCount,
  adminListFeedback,
  adminUpdateFeedbackStatus,
  submitFeedback,
} from '../feedback.controller.js'

const makeReq = (options: {
  body?: Record<string, unknown>
  params?: Record<string, string>
  query?: Record<string, unknown>
  user?: Record<string, unknown>
} = {}): Request =>
  ({
    body: options.body || {},
    params: options.params || {},
    query: options.query || {},
    user: options.user,
  }) as unknown as Request

const makeRes = (): Response =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }) as unknown as Response

const jsonPayload = (res: Response) =>
  vi.mocked(res.json).mock.calls[0][0] as { code: number; message: string; data: unknown }

const feedbackRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'fb_1',
  content: '希望增加批量导出功能',
  contact: '',
  submitterId: '',
  submitterRole: 'guest',
  submitterName: '',
  submitterPhone: '',
  teamName: '',
  source: 'banner',
  status: 'unread',
  handledBy: '',
  handledAt: null,
  createdAt: '2026-11-22 10:00:00',
  ...overrides,
})

describe('意见反馈提交', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('游客提交落 guest，且不查询用户表', async () => {
    vi.mocked(insertFeedback).mockResolvedValue(feedbackRow() as never)
    const res = makeRes()

    await submitFeedback(makeReq({ body: { content: '  希望增加批量导出功能  ' } }), res)

    expect(readUser).not.toHaveBeenCalled()
    expect(readEmployeeById).not.toHaveBeenCalled()
    expect(insertFeedback).toHaveBeenCalledWith(
      expect.stringMatching(/^fb_/),
      expect.objectContaining({
        content: '希望增加批量导出功能',
        submitterId: '',
        submitterRole: 'guest',
        source: 'banner',
      })
    )
    expect(jsonPayload(res).data).toEqual({ id: 'fb_1' })
  })

  it('登录用户提交时快照昵称、手机号与团队名', async () => {
    vi.mocked(readUser).mockResolvedValue({
      id: 'u_1',
      nickname: '张三',
      phone: '13800000000',
      teamName: '华东一队',
    } as never)
    vi.mocked(insertFeedback).mockResolvedValue(feedbackRow() as never)

    await submitFeedback(
      makeReq({
        body: { content: '建议增加团队排行榜', contact: '微信 abc123' },
        user: { id: 'u_1', phone: '13900000000', role: 'user' },
      }),
      makeRes()
    )

    expect(readUser).toHaveBeenCalledWith('u_1')
    expect(insertFeedback).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        contact: '微信 abc123',
        submitterId: 'u_1',
        submitterRole: 'user',
        submitterName: '张三',
        submitterPhone: '13800000000',
        teamName: '华东一队',
      })
    )
  })

  it('员工提交时身份为 employee，团队名取主账户', async () => {
    vi.mocked(readEmployeeById).mockResolvedValue({
      id: 'e_1',
      nickname: '小李',
      phone: '13700000000',
    } as never)
    vi.mocked(readUser).mockResolvedValue({
      id: 'u_1',
      nickname: '张三',
      phone: '13800000000',
      teamName: '华南二队',
    } as never)
    vi.mocked(insertFeedback).mockResolvedValue(feedbackRow() as never)

    await submitFeedback(
      makeReq({
        body: { content: '员工端希望支持快捷复制' },
        user: { id: 'e_1', phone: '13700000000', role: 'employee', userId: 'u_1' },
      }),
      makeRes()
    )

    expect(readEmployeeById).toHaveBeenCalledWith('e_1')
    expect(readUser).toHaveBeenCalledWith('u_1')
    expect(insertFeedback).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        submitterId: 'e_1',
        submitterRole: 'employee',
        submitterName: '小李',
        submitterPhone: '13700000000',
        teamName: '华南二队',
      })
    )
  })

  it('账号查询失败时降级为 guest，不阻断提交', async () => {
    vi.mocked(readUser).mockResolvedValue(null)
    vi.mocked(insertFeedback).mockResolvedValue(feedbackRow() as never)

    await submitFeedback(
      makeReq({
        body: { content: '账号被删也要能提建议' },
        user: { id: 'u_deleted', phone: '13600000000', role: 'user' },
      }),
      makeRes()
    )

    expect(insertFeedback).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        submitterRole: 'guest',
        submitterId: '',
        submitterPhone: '13600000000',
      })
    )
  })

  it('空白、过短与超长内容一律拒绝', async () => {
    await expect(
      submitFeedback(makeReq({ body: { content: '   ' } }), makeRes())
    ).rejects.toMatchObject({ statusCode: 400 })
    await expect(
      submitFeedback(makeReq({ body: { content: '太短' } }), makeRes())
    ).rejects.toMatchObject({ statusCode: 400 })
    await expect(
      submitFeedback(makeReq({ body: { content: 'x'.repeat(1001) } }), makeRes())
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(insertFeedback).not.toHaveBeenCalled()
  })
})

describe('后台意见反馈', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('列表返回分页结构', async () => {
    vi.mocked(listAdminFeedback).mockResolvedValue([feedbackRow()] as never)
    vi.mocked(countAdminFeedback).mockResolvedValue(1)
    const res = makeRes()

    await adminListFeedback(
      makeReq({ query: { status: 'unread', keyword: '导出', page: '1', pageSize: '20' } }),
      res
    )

    expect(listAdminFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'unread', keyword: '导出', page: 1, pageSize: 20 })
    )
    expect(jsonPayload(res).data).toMatchObject({ total: 1, page: 1, pageSize: 20 })
  })

  it('标记已处理时记录处理人并写审计日志（不含正文）', async () => {
    vi.mocked(findFeedbackById).mockResolvedValue(feedbackRow() as never)
    vi.mocked(updateFeedbackStatus).mockResolvedValue(
      feedbackRow({ status: 'processed', handledBy: '管理员', submitterName: '张三' }) as never
    )
    const res = makeRes()

    await adminUpdateFeedbackStatus(
      makeReq({
        params: { id: 'fb_1' },
        body: { status: 'processed' },
        user: { id: 'admin_1', phone: '13800000000', nickname: '管理员', role: 'admin' },
      }),
      res
    )

    expect(updateFeedbackStatus).toHaveBeenCalledWith('fb_1', 'processed', '管理员')
    expect(logAdminOperation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ targetType: 'feedback', targetId: 'fb_1' })
    )
    const auditInfo = vi.mocked(logAdminOperation).mock.calls[0][1]
    expect(JSON.stringify(auditInfo)).not.toContain('希望增加批量导出功能')
    expect(jsonPayload(res).message).toBe('已处理')
  })

  it('撤销处理回到未读', async () => {
    vi.mocked(findFeedbackById).mockResolvedValue(
      feedbackRow({ status: 'processed' }) as never
    )
    vi.mocked(updateFeedbackStatus).mockResolvedValue(feedbackRow() as never)

    await adminUpdateFeedbackStatus(
      makeReq({
        params: { id: 'fb_1' },
        body: { status: 'unread' },
        user: { id: 'admin_1', phone: '13800000000', role: 'admin' },
      }),
      makeRes()
    )

    expect(updateFeedbackStatus).toHaveBeenCalledWith('fb_1', 'unread', expect.any(String))
  })

  it('非法状态被拒绝，不写库', async () => {
    await expect(
      adminUpdateFeedbackStatus(
        makeReq({ params: { id: 'fb_1' }, body: { status: 'replied' } }),
        makeRes()
      )
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(updateFeedbackStatus).not.toHaveBeenCalled()
  })

  it('未读数返回 count', async () => {
    vi.mocked(countUnreadFeedback).mockResolvedValue(3)
    const res = makeRes()

    await adminFeedbackUnreadCount(makeReq(), res)

    expect(jsonPayload(res).data).toEqual({ count: 3 })
  })
})
