import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

/**
 * 跟进闭环（promo 侧）：只做校验与转发，事实源在 growth。
 * 重点覆盖：入参校验、operator 透传、响应不含手机号、撤回线索的错误码透传。
 */

vi.mock('../../data/leadSource.js', () => ({
  PII_REVEAL_LIMITS: { perActorHour: 20, perActorDay: 100, globalDay: 200 },
  countActorReveals: vi.fn(),
  countGlobalReveals: vi.fn(),
  findLeadForRevoke: vi.fn(),
  listLeadSources: vi.fn(),
  revealLeadPhone: vi.fn(),
  revokeLeadSource: vi.fn(),
  writePiiAccessLog: vi.fn(),
}))

vi.mock('../../services/growthLeadClient.js', () => ({
  revokeLeadInGrowth: vi.fn(),
  listLeadFollowLogs: vi.fn(),
  addLeadFollow: vi.fn(),
  updateLeadFollowStatus: vi.fn(),
}))

import { listLeadSources } from '../../data/leadSource.js'
import {
  addLeadFollow,
  listLeadFollowLogs,
  updateLeadFollowStatus,
} from '../../services/growthLeadClient.js'
import {
  addLeadFollowHandler,
  listLeadFollowLogsHandler,
  listLeadSourceHandler,
  updateLeadFollowStatusHandler,
} from '../leadSource.controller.js'

const makeReq = (body: Record<string, unknown> = {}, query: Record<string, unknown> = {}): Request =>
  ({
    params: { leadId: 'lead_1' },
    body,
    query,
    user: { id: 'manager_1', role: 'manager', phone: '13800000001', nickname: '渠道经理' },
    ip: '203.0.113.9',
    headers: { 'user-agent': 'Mozilla/5.0' },
  }) as unknown as Request

const makeRes = (): Response =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }) as unknown as Response

const state = {
  leadId: 'lead_1',
  followStatus: 1,
  lastFollowTime: '2026-12-17 10:00:00',
  revoked: false,
}

const followLog = {
  id: 'fwl_1',
  leadId: 'lead_1',
  followType: '电话',
  content: '已电话沟通',
  nextFollowTime: '2026-12-20 10:30:00',
  createdBy: '渠道经理',
  createdAt: '2026-12-17 10:00:00',
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(listLeadSources).mockResolvedValue({ list: [], total: 0 })
  vi.mocked(listLeadFollowLogs).mockResolvedValue({ ...state, logs: [followLog] })
  vi.mocked(addLeadFollow).mockResolvedValue({ ...state, log: followLog })
  vi.mocked(updateLeadFollowStatus).mockResolvedValue(state)
})

describe('POST /admin/leads/:leadId/follow', () => {
  it('校验通过后转发 growth，operator 取当前登录人昵称', async () => {
    const res = makeRes()
    await addLeadFollowHandler(
      makeReq({
        followType: '电话',
        content: '  已电话沟通  ',
        nextFollowTime: '2026-12-20 10:30:00',
      }),
      res
    )

    expect(addLeadFollow).toHaveBeenCalledWith({
      leadId: 'lead_1',
      followType: '电话',
      content: '已电话沟通',
      nextFollowTime: '2026-12-20 10:30:00',
      operator: '渠道经理',
    })
    const payload = vi.mocked(res.json).mock.calls[0][0] as {
      code: number
      data: { followStatus: number; leadId: string }
    }
    expect(payload.code).toBe(0)
    expect(payload.data.followStatus).toBe(1)
    // 响应不回显手机号 / 哈希 / 密文
    const serialized = JSON.stringify(payload)
    for (const forbidden of ['phone', 'phoneHash', 'phoneEnc', '13800000001']) {
      expect(serialized).not.toContain(forbidden)
    }
  })

  it('跟进方式不合法时 400，不调用 growth', async () => {
    await expect(
      addLeadFollowHandler(makeReq({ followType: '短信', content: 'x' }), makeRes())
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(addLeadFollow).not.toHaveBeenCalled()
  })

  it('跟进内容为空时 400', async () => {
    await expect(
      addLeadFollowHandler(makeReq({ followType: '微信', content: '   ' }), makeRes())
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(addLeadFollow).not.toHaveBeenCalled()
  })

  it('下次跟进时间格式不对时 400', async () => {
    await expect(
      addLeadFollowHandler(
        makeReq({ followType: '电话', content: '回访', nextFollowTime: '2026/12/20 10:00' }),
        makeRes()
      )
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(addLeadFollow).not.toHaveBeenCalled()
  })

  it('撤回线索的错误码与文案原样透传', async () => {
    vi.mocked(addLeadFollow).mockRejectedValue(
      Object.assign(new Error('该线索已撤回，不能再跟进'), { statusCode: 400, code: 6410 })
    )

    await expect(
      addLeadFollowHandler(makeReq({ followType: '电话', content: '回访' }), makeRes())
    ).rejects.toMatchObject({ statusCode: 400, code: 6410 })
  })
})

describe('PUT /admin/leads/:leadId/status', () => {
  it('标记已流失时转发 3', async () => {
    vi.mocked(updateLeadFollowStatus).mockResolvedValue({ ...state, followStatus: 3 })

    const res = makeRes()
    await updateLeadFollowStatusHandler(makeReq({ followStatus: 3 }), res)

    expect(updateLeadFollowStatus).toHaveBeenCalledWith('lead_1', 3)
    const payload = vi.mocked(res.json).mock.calls[0][0] as { data: { followStatus: number } }
    expect(payload.data.followStatus).toBe(3)
  })

  it('状态越界或缺失时 400', async () => {
    await expect(
      updateLeadFollowStatusHandler(makeReq({ followStatus: 9 }), makeRes())
    ).rejects.toMatchObject({ statusCode: 400 })
    await expect(updateLeadFollowStatusHandler(makeReq({}), makeRes())).rejects.toMatchObject({
      statusCode: 400,
    })
    expect(updateLeadFollowStatus).not.toHaveBeenCalled()
  })
})

describe('GET /admin/leads/:leadId/follow-logs', () => {
  it('返回 growth 的时间倒序记录', async () => {
    const res = makeRes()
    await listLeadFollowLogsHandler(makeReq(), res)

    expect(listLeadFollowLogs).toHaveBeenCalledWith('lead_1')
    const payload = vi.mocked(res.json).mock.calls[0][0] as {
      data: { logs: Array<{ id: string }> }
    }
    expect(payload.data.logs.map((item) => item.id)).toEqual(['fwl_1'])
  })
})

describe('GET /admin/leads 跟进状态筛选', () => {
  it('followStatus 透传到数据层', async () => {
    const res = makeRes()
    await listLeadSourceHandler(
      makeReq({}, { from: '2026-12-01', to: '2026-12-17', followStatus: '2' }),
      res
    )

    expect(listLeadSources).toHaveBeenCalledWith(
      expect.objectContaining({ followStatus: 2, from: '2026-12-01', to: '2026-12-17' })
    )
  })

  it('followStatus 为空表示全部；非法值 400', async () => {
    await listLeadSourceHandler(
      makeReq({}, { from: '2026-12-01', to: '2026-12-17', followStatus: '' }),
      makeRes()
    )
    expect(listLeadSources).toHaveBeenCalledWith(
      expect.objectContaining({ followStatus: undefined })
    )

    await expect(
      listLeadSourceHandler(
        makeReq({}, { from: '2026-12-01', to: '2026-12-17', followStatus: '9' }),
        makeRes()
      )
    ).rejects.toMatchObject({ statusCode: 400 })
  })
})
