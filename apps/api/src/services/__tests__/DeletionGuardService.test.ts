import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../db.js', () => ({
  query: vi.fn(),
}))

import { query } from '../../db.js'
import {
  getManagerDeletionBlockers,
  getUserDeletionBlockers,
  getOrderDeletionBlockers,
  formatDeletionBlockedMessage,
} from '../DeletionGuardService.js'

const mockQuery = vi.mocked(query)

/** 按 SQL 中的表名返回对应统计行，并记录 SQL 便于断言过滤口径 */
const stubCounts = (tables: Record<string, Array<{ ownerId: string; count: number | string }>>) => {
  const sqls: string[] = []
  mockQuery.mockImplementation((async (sql: string) => {
    sqls.push(sql)
    const table = Object.keys(tables).find(name => new RegExp(`FROM ${name}\\b`).test(sql))
    return table ? tables[table] : []
  }) as never)
  return sqls
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('渠道删除前的关联业务数据统计', () => {
  it('按订单/佣金/结算批次/产品分别统计并合并', async () => {
    const sqls = stubCounts({
      orders: [{ ownerId: 'm1', count: '3' }],
      commissions: [{ ownerId: 'm1', count: 2 }],
      settlement_batches: [],
      products: [{ ownerId: 'm2', count: '1' }],
    })

    const blockers = await getManagerDeletionBlockers(['m1', 'm2'])

    expect(blockers.get('m1')).toEqual([
      { label: '有效订单', count: 3 },
      { label: '佣金记录', count: 2 },
    ])
    expect(blockers.get('m2')).toEqual([{ label: '渠道产品', count: 1 }])

    // 口径：排除软删除与合并去重订单、排除已撤销结算批次
    expect(sqls.some(sql => sql.includes('FROM orders') && sql.includes('deleted = 0') && sql.includes("status <> 'merged'"))).toBe(true)
    expect(sqls.some(sql => sql.includes('FROM settlement_batches') && sql.includes("status <> 'canceled'"))).toBe(true)
  })

  it('没有任何关联数据时不返回阻塞项', async () => {
    stubCounts({ orders: [], commissions: [], settlement_batches: [], products: [] })

    const blockers = await getManagerDeletionBlockers(['m1'])

    expect(blockers.size).toBe(0)
  })

  it('空 ID 列表不查询数据库', async () => {
    const blockers = await getManagerDeletionBlockers([])

    expect(blockers.size).toBe(0)
    expect(mockQuery).not.toHaveBeenCalled()
  })
})

describe('团队删除前的关联业务数据统计', () => {
  it('统计有效订单、佣金与有效结算明细', async () => {
    const sqls = stubCounts({
      orders: [{ ownerId: 'u1', count: 1 }],
      commissions: [{ ownerId: 'u1', count: 4 }],
      settlement_items: [{ ownerId: 'u1', count: 2 }],
    })

    const blockers = await getUserDeletionBlockers(['u1'])

    expect(blockers.get('u1')).toEqual([
      { label: '有效订单', count: 1 },
      { label: '佣金记录', count: 4 },
      { label: '结算明细', count: 2 },
    ])
    expect(sqls.some(sql => sql.includes('FROM orders') && sql.includes('deleted = 0') && sql.includes("status <> 'merged'"))).toBe(true)
    expect(sqls.some(sql => sql.includes('FROM settlement_items') && sql.includes('active = 1'))).toBe(true)
  })
})

describe('拒绝删除的可读原因', () => {
  it('汇总总条数并逐项列出关联数据', () => {
    const message = formatDeletionBlockedMessage('渠道', '华南二区', [
      { label: '有效订单', count: 3 },
      { label: '佣金记录', count: 2 },
    ])

    expect(message).toContain('渠道「华南二区」')
    expect(message).toContain('存在 5 条关联业务数据')
    expect(message).toContain('有效订单 3 条')
    expect(message).toContain('佣金记录 2 条')
    expect(message).toContain('不允许删除')
    expect(message).toContain('启用/禁用')
  })

  it('传入 blockedTail 时按调用场景替换后半句（账号停用不说成删除）', () => {
    const message = formatDeletionBlockedMessage(
      '团队',
      '华东一区',
      [{ label: '有效订单', count: 2 }],
      '暂不支持停用账号；如需停用，请使用列表中的「禁用」，订单与佣金等资金记录会保留',
    )

    expect(message).toContain('团队「华东一区」存在 2 条关联业务数据')
    expect(message).toContain('暂不支持停用账号')
    expect(message).toContain('订单与佣金等资金记录会保留')
    expect(message).not.toContain('不允许删除')
  })
})

describe('订单删除前的进度痕迹与资金引用', () => {
  const order = (overrides: Record<string, unknown> = {}) =>
    ({ id: 'o_1', status: 'pending', userId: 'u_1', ...overrides }) as never

  it.each([
    ['已进入结算流程', { status: 'approved' }],
    ['已进入结算流程', { status: 'pending_payment' }],
    ['已进入结算流程', { status: 'settled' }],
    ['已进入结算流程', { status: 'pending', settledAt: '2026-11-20 10:00:00' }],
    ['已进入结算流程', { status: 'pending', addedToPaymentAt: '2026-11-20 10:00:00' }],
    ['已进入结算流程', { status: 'pending', payoutBatchId: 'pb_1' }],
    ['已审核驳回', { status: 'rejected' }],
    ['已作为重复单并入主记录', { status: 'merged' }],
    ['已有审核记录', { status: 'pending', reviewedAt: '2026-11-20 10:00:00' }],
    ['已有审核记录', { status: 'pending', rejectReason: '推广无效' }],
  ])('%s：状态痕迹直接判为不可删除，不再查引用表', async (label, overrides) => {
    const blockers = await getOrderDeletionBlockers([order(overrides)])

    expect(blockers.get('o_1')).toEqual([{ label, count: 0 }])
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('无进度痕迹时一条 SQL 扫完 9 张资金引用表', async () => {
    mockQuery.mockResolvedValue([
      { orderId: 'o_1', label: '收单记录', count: '2' },
      { orderId: 'o_1', label: '佣金记录', count: 1 },
      { orderId: 'o_1', label: '退款记录', count: 0 },
      { label: '漏了 orderId 的脏行', count: 3 },
    ] as never)

    const blockers = await getOrderDeletionBlockers([order()])

    const sql = String(mockQuery.mock.calls[0]?.[0])
    for (const table of [
      'settlement_items', 'commission_settlements', 'commission_settlement_operations',
      'commission_settlement_vouchers', 'commissions', 'daily_order_receipts',
      'order_refunds', 'prepay_refund_tasks', 'team_tail_settlement_items',
    ]) {
      expect(sql).toContain(`FROM ${table} WHERE orderId IN (`)
    }
    // 佣金快照下单即写，计入会让回收站永远清不空
    expect(sql).not.toContain('commission_snapshots')
    expect(mockQuery).toHaveBeenCalledTimes(1)
    // 条数为 0 与缺少 orderId 的行都不算阻断
    expect(blockers.get('o_1')).toEqual([
      { label: '收单记录', count: 2 },
      { label: '佣金记录', count: 1 },
    ])
  })

  it('干净订单返回空清单即允许删除', async () => {
    mockQuery.mockResolvedValue([] as never)

    const blockers = await getOrderDeletionBlockers([order()])

    expect(blockers.get('o_1')).toEqual([])
  })

  it('空列表不查库', async () => {
    await expect(getOrderDeletionBlockers([])).resolves.toEqual(new Map())

    expect(mockQuery).not.toHaveBeenCalled()
  })
})
