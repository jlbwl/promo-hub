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
  markNotificationsRead,
  readNotificationBatchGroups,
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
    expect(sql).toContain('batchType')
    expect(sql).toContain('amountCents')
    expect(params).toEqual(['u1', 20, 0])
    expect(result.total).toBe(1)
    expect(result.list[0]).toMatchObject({
      id: 'ntf_1',
      type: 'settlement',
      isRead: false,
      createdAt: '2026-12-20T02:30:00.000Z',
      batchType: 'settlement',
      batchNo: null,
      amountCents: null,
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
    expect(sql).toContain("'__NO_BATCH__'")
    expect(sql).toContain('batchType')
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
      {
        userId: 'u1',
        type: 'prepayment',
        title: '预付款已打款',
        content: 'a',
        batchType: 'prepay',
        batchNo: 'PAY20261220-BABCDEF',
        amountCents: 3000,
      },
      { userId: '', type: 'settlement', title: '垃圾行', content: 'b' },
      { userId: 'u2', type: 'settlement', title: '结算款已打款', content: 'c' },
    ])

    expect(inserted).toBe(2)
    expect(calls()).toHaveLength(1)
    const [sql, params] = calls()[0]
    expect(sql).toContain('INSERT INTO notifications')
    expect(sql).toContain('batchNo')
    expect(sql).toContain('batchType')
    expect(sql).toContain('amountCents')
    expect(sql.match(/\(\?, \?, \?, \?, \?, 0, \?, \?, \?, NOW\(\)\)/g)).toHaveLength(2)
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

  it('结算中心按批次聚合：预付/尾款两类批次各自汇总，未读条数单独统计', async () => {
    dbMocks.query
      .mockResolvedValueOnce([
        {
          batchType: 'prepay',
          batchNo: 'PAY20261220-BABCDEF',
          count: '2',
          unreadCount: '1',
          amountCents: '5000',
          latestAt: '2026-12-20 21:00:00',
        },
        {
          batchType: 'settlement',
          batchNo: 'ST20261215000001',
          count: '1',
          unreadCount: '0',
          amountCents: '1200',
          latestAt: '2026-12-15 18:00:00',
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'ntf_1',
          type: 'prepayment',
          title: '预付款已打款',
          content: 'a',
          isRead: 0,
          createdAt: '2026-12-20 21:00:00',
          batchType: 'prepay',
          batchNo: 'PAY20261220-BABCDEF',
          amountCents: '3000',
        },
        {
          id: 'ntf_2',
          type: 'settlement',
          title: '结算款已打款',
          content: 'b',
          isRead: 1,
          createdAt: '2026-12-15 18:00:00',
          batchType: 'settlement',
          batchNo: 'ST20261215000001',
          amountCents: '1200',
        },
      ])
    dbMocks.queryOne.mockResolvedValue({ count: '2' })

    const result = await readNotificationBatchGroups('u1', { limit: 10, offset: 0 })

    const [groupSql, groupParams] = calls()[0]
    expect(groupSql).toContain('GROUP BY')
    expect(groupSql).toContain('SUM(CASE WHEN isRead = 0')
    expect(groupSql).toContain('ORDER BY MAX(createdAt) DESC')
    expect(groupParams).toEqual(['u1', 10, 0])
    expect(result.total).toBe(2)
    expect(result.list).toHaveLength(2)
    expect(result.list[0]).toMatchObject({
      batchType: 'prepay',
      batchNo: 'PAY20261220-BABCDEF',
      count: 2,
      unreadCount: 1,
      amountCents: 5000,
    })
    expect(result.list[1]).toMatchObject({
      batchType: 'settlement',
      batchNo: 'ST20261215000001',
      count: 1,
      unreadCount: 0,
      amountCents: 1200,
    })
    // 明细按批次归属回填，不会把两类批次混在一起
    expect(result.list[0].list.map((item) => item.id)).toEqual(['ntf_1'])
    expect(result.list[1].list.map((item) => item.id)).toEqual(['ntf_2'])
  })

  it('批量标记已读带 userId 且只更新未读行', async () => {
    dbMocks.query.mockResolvedValue({ affectedRows: 2 })

    await expect(markNotificationsRead('u1', ['ntf_1', 'ntf_2', 'ntf_1'])).resolves.toBe(2)

    const [sql, params] = calls()[0]
    expect(sql).toContain('UPDATE notifications SET isRead = 1')
    expect(sql).toContain('WHERE userId = ?')
    expect(sql).toContain('AND isRead = 0')
    // 去重后只传两个 ID
    expect(params).toEqual(['u1', 'ntf_1', 'ntf_2'])
  })
})
