import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  countUnreadNotificationBatches,
  insertNotifications,
  markNotificationRead,
  readNotificationOwnership,
  readNotifications,
  readSettlementNotifyTargets,
} from '../notification.js'

type Call = [string, unknown[]?]

const calls = (): Call[] => dbMocks.query.mock.calls as unknown as Call[]

beforeEach(() => {
  vi.clearAllMocks()
})

describe('notifications 数据层', () => {
  it('列表查询带 userId 条件、按时间倒序，并映射已读与 ISO 时间', async () => {
    dbMocks.query.mockResolvedValue([
      {
        id: 'ntf_1',
        type: 'settlement',
        title: '结算款已打款',
        content: '订单「产品A」的结算款（尾款）¥12.00 已打款到账，请注意查收。',
        isRead: 0,
        createdAt: '2026-12-20 10:30:00',
      },
    ])
    dbMocks.queryOne.mockResolvedValue({ count: '1' })

    const result = await readNotifications('u1', { limit: 20, offset: 0 })

    const [sql, params] = calls()[0]
    expect(sql).toContain('WHERE userId = ?')
    expect(sql).toContain('ORDER BY createdAt DESC')
    expect(params).toEqual(['u1', 20, 0])
    expect(result.total).toBe(1)
    expect(result.list[0]).toMatchObject({
      id: 'ntf_1',
      type: 'settlement',
      isRead: false,
      createdAt: '2026-12-20T02:30:00.000Z',
    })
  })

  it('未读角标按批次数统计：同批次多条只算 1，已读不计入', async () => {
    dbMocks.queryOne.mockResolvedValue({ count: 2 })
    await expect(countUnreadNotificationBatches('u1')).resolves.toBe(2)
    const [sql, params] = dbMocks.queryOne.mock.calls[0] as unknown as Call
    expect(sql).toContain('COUNT(DISTINCT')
    expect(sql).toContain('batchNo')
    expect(sql).toContain('userId = ?')
    expect(sql).toContain('isRead = 0')
    expect(params).toEqual(['u1'])
  })

  it('无批次未读折叠为稳定虚拟批次，不随条数变化', async () => {
    dbMocks.queryOne.mockResolvedValue({ count: 1 })
    await countUnreadNotificationBatches('u1')
    const [sql] = dbMocks.queryOne.mock.calls[0] as unknown as Call
    expect(sql).toContain("COALESCE(NULLIF(batchNo, ''), '__NO_BATCH__')")
  })

  it('标记已读的 UPDATE 同样带 userId，防止跨账号改写', async () => {
    dbMocks.query.mockResolvedValue([{ affectedRows: 1 }])
    await markNotificationRead('u1', 'ntf_1')
    const [sql, params] = calls()[0]
    expect(sql).toContain('SET isRead = 1')
    expect(sql).toContain('WHERE id = ? AND userId = ?')
    expect(params).toEqual(['ntf_1', 'u1'])
  })

  it('归属查询按 id + userId 命中，查不到返回 null', async () => {
    dbMocks.queryOne.mockResolvedValueOnce({ id: 'ntf_1', isRead: 1 })
    dbMocks.queryOne.mockResolvedValueOnce(null)

    await expect(readNotificationOwnership('u1', 'ntf_1')).resolves.toEqual({
      id: 'ntf_1',
      isRead: true,
    })
    await expect(readNotificationOwnership('u1', 'ntf_x')).resolves.toBeNull()
    const [sql, params] = dbMocks.queryOne.mock.calls[0] as unknown as Call
    expect(sql).toContain('userId = ?')
    expect(params).toEqual(['ntf_1', 'u1'])
  })

  it('批量写入跳过无归属用户的行，并在一条 INSERT 中完成', async () => {
    dbMocks.query.mockResolvedValue([{ affectedRows: 2 }])

    const inserted = await insertNotifications([
      { userId: 'u1', type: 'prepayment', title: '预付款已打款', content: 'a' },
      { userId: '', type: 'settlement', title: '垃圾行', content: 'b' },
      { userId: 'u2', type: 'settlement', title: '结算款已打款', content: 'c' },
    ])

    expect(inserted).toBe(2)
    expect(calls()).toHaveLength(1)
    const [sql, params] = calls()[0]
    expect(sql).toContain('INSERT INTO notifications')
    expect(sql).toContain('batchNo')
    expect(sql.match(/\(\?, \?, \?, \?, \?, 0, \?, NOW\(\)\)/g)).toHaveLength(2)
    expect(params).not.toContain('')
  })

  it('按结算单读取收款目标：过滤空 ID、只认真实用户账号，并带出客户姓名/手机号', async () => {
    dbMocks.query.mockResolvedValue([
      {
        settlementId: 'cs_1',
        orderId: 'o1',
        settleStage: 'tail',
        amountCents: '1200',
        productNameSnapshot: '产品A',
        userId: 'u1',
        userName: '张三',
        userPhone: '13800138000',
        batchNo: 'ST20261220103000123',
      },
    ])

    const targets = await readSettlementNotifyTargets(['cs_1', 'cs_1', ''])

    const [sql, params] = calls()[0]
    expect(sql).toContain('commission_settlements')
    expect(sql).toContain('o.userName, o.userPhone')
    expect(sql).toContain('LEFT JOIN settlement_batches b ON b.id = o.payoutBatchId')
    expect(sql).toContain('b.batchNo')
    expect(sql).toContain('EXISTS (SELECT 1 FROM users u WHERE u.id = o.userId)')
    expect(sql).toContain('o.deleted = 0')
    // 去重后只查一条
    expect(params).toEqual(['cs_1'])
    expect(targets[0]).toEqual({
      settlementId: 'cs_1',
      orderId: 'o1',
      userId: 'u1',
      settleStage: 'tail',
      amountCents: 1200,
      productName: '产品A',
      userName: '张三',
      userPhone: '13800138000',
      batchNo: 'ST20261220103000123',
    })
  })

  it('系统提示类通知按 system 返回，不被归为预付款', async () => {
    dbMocks.query.mockResolvedValue([
      {
        id: 'ntf_bk_sum_u1',
        type: 'system',
        title: '历史资金记录已补记',
        content: '已将 2 条历史资金记录补记到消息中心。',
        isRead: 0,
        createdAt: '2026-12-21 10:00:00',
      },
    ])
    dbMocks.queryOne.mockResolvedValue({ count: '1' })

    const result = await readNotifications('u1', { limit: 20, offset: 0 })

    expect(result.list[0]?.type).toBe('system')
    expect(result.list[0]?.isRead).toBe(false)
  })

  it('结算单 ID 全为空时不查库', async () => {
    await expect(readSettlementNotifyTargets([])).resolves.toEqual([])
    expect(dbMocks.query).not.toHaveBeenCalled()
  })
})
