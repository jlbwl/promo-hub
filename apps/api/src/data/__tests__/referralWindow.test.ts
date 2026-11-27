import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  activateRelationTx,
  countInviteeSettledOrdersTx,
  expireNode2Waiting,
} from '../referral.js'

const conn = { query: vi.fn() }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('节点 2 窗口起点', () => {
  it('按节点 1 审核通过时间计固定窗口，而不是绑定时间或滚动窗口', async () => {
    conn.query.mockResolvedValueOnce([[{ total: '3' }]])

    const count = await countInviteeSettledOrdersTx(
      conn as never,
      'invitee1',
      '2026-11-10 00:00:00',
      90
    )

    expect(count).toBe(3)
    const [sql, params] = conn.query.mock.calls[0] as [string, unknown[]]
    expect(sql).toContain('COALESCE(settledAt, updatedAt) >= ?')
    expect(sql).toContain('COALESCE(settledAt, updatedAt) < DATE_ADD(?, INTERVAL ? DAY)')
    expect(sql).not.toContain('DATE_SUB(NOW()')
    expect(params).toEqual(['invitee1', '2026-11-10 00:00:00', '2026-11-10 00:00:00', 90])
  })

  it('未记录激活时间时不统计订单，避免退回到绑定时间口径', async () => {
    const count = await countInviteeSettledOrdersTx(conn as never, 'invitee1', null, 90)

    expect(count).toBe(0)
    expect(conn.query).not.toHaveBeenCalled()
  })

  it('激活关系时写入 activatedAt，重复激活不覆盖原值', async () => {
    conn.query.mockResolvedValueOnce([{ affectedRows: 1 }])

    const activated = await activateRelationTx(conn as never, 'rel1')

    expect(activated).toBe(true)
    const [sql] = conn.query.mock.calls[0] as [string]
    expect(sql).toContain('activatedAt = COALESCE(activatedAt, NOW())')
  })

  it('过期任务只处理已激活且超窗的关系，未激活关系不提前过期', async () => {
    dbMocks.query.mockResolvedValueOnce({ affectedRows: 2 })

    const expired = await expireNode2Waiting(90)

    expect(expired).toBe(2)
    const [sql, params] = dbMocks.query.mock.calls[0] as [string, unknown[]]
    expect(sql).toContain('activatedAt IS NOT NULL')
    expect(sql).toContain("status IN ('active', 'frozen')")
    expect(sql).toContain('boundAt < DATE_SUB(NOW(), INTERVAL ? DAY)')
    expect(params).toEqual([90, 90])
  })
})