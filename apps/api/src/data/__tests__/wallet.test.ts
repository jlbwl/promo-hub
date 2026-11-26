import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  insertWithdrawApplyIgnoreTx,
  listPendingWalletRecordsTx,
  listWalletMismatches,
  moveAvailableToFrozenTx,
  movePendingToAvailableTx,
  readWalletRecords,
} from '../wallet.js'

const conn = { query: vi.fn() }

describe('钱包余额桶移动', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    conn.query.mockResolvedValue([{ affectedRows: 1 }])
  })

  it('pending → available 使用增量 UPDATE 并递增 version', async () => {
    await movePendingToAvailableTx(conn as never, 'u1', 12000)

    expect(conn.query).toHaveBeenCalledWith(
      expect.stringContaining(
        'pendingCents = pendingCents - ?, availableCents = availableCents + ?'
      ),
      [12000, 12000, 'u1']
    )
    expect(String(conn.query.mock.calls[0][0])).toContain('version = version + 1')
  })

  it('available → frozen 参数顺序与占位符一致', async () => {
    await moveAvailableToFrozenTx(conn as never, 'u1', 10000)

    expect(conn.query).toHaveBeenCalledWith(
      expect.stringContaining(
        'availableCents = availableCents - ?, frozenCents = frozenCents + ?'
      ),
      [10000, 10000, 'u1']
    )
  })
})

describe('提现申请写入', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('INSERT IGNORE 未命中时返回 false', async () => {
    conn.query.mockResolvedValue([{ affectedRows: 0 }])

    const inserted = await insertWithdrawApplyIgnoreTx(conn as never, {
      id: 'wd_1',
      userId: 'u1',
      amountCents: 10000,
      customerId: 'c1',
      payMethodSnapshot: '支付宝',
      accountNameSnapshot: '张*',
      accountNameEnc: 'v1:name',
      accountNoMasked: '159****4400',
      accountNoEnc: 'v1:account',
      idempotencyKey: 'apply-key-0001',
    })

    expect(inserted).toBe(false)
    expect(conn.query.mock.calls[0][1]).toEqual([
      'wd_1',
      'u1',
      10000,
      'c1',
      '支付宝',
      '张*',
      'v1:name',
      '159****4400',
      'v1:account',
      'apply-key-0001',
    ])
  })
})

describe('日结与对账查询', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    conn.query.mockResolvedValue([[]])
  })

  it('日结只锁定到期的 pending 实盘流水', async () => {
    await listPendingWalletRecordsTx(conn as never, '2026-11-25', 500)

    const sql = String(conn.query.mock.calls[0][0])
    expect(sql).toContain("status = 'pending'")
    expect(sql).toContain('isShadow = 0')
    expect(sql).toContain('settleDate IS NULL OR settleDate <= ?')
    expect(sql).toContain('FOR UPDATE')
    expect(conn.query.mock.calls[0][1]).toEqual(['2026-11-25', 500])
  })

  it('对账 SQL 排除影子与已取消流水，并报出缺失钱包', async () => {
    dbMocks.query
      .mockResolvedValueOnce([
        {
          userId: 'u1',
          availableCents: '3000',
          pendingCents: '1000',
          frozenCents: 0,
          withdrawnCents: 0,
          netCents: '1000',
        },
      ])
      .mockResolvedValueOnce([{ userId: 'u1', orderId: 'o1' }])

    const rows = await listWalletMismatches(50)

    expect(rows).toEqual([
      {
        userId: 'u1',
        availableCents: 3000,
        pendingCents: 1000,
        frozenCents: 0,
        withdrawnCents: 0,
        netCents: 1000,
        orderIds: ['o1'],
      },
    ])
    const sql = String(dbMocks.query.mock.calls[0][0])
    expect(sql).toContain("status <> 'canceled' AND isShadow = 0")
    expect(sql).toContain('LEFT JOIN user_wallet')
    expect(dbMocks.query.mock.calls[0][1]).toEqual([50])
    const orderSql = String(dbMocks.query.mock.calls[1][0])
    expect(orderSql).toContain("orderId <> ''")
    expect(orderSql).toContain('isShadow = 0')
    expect(orderSql).toContain("status <> 'canceled'")
    expect(dbMocks.query.mock.calls[1][1]).toEqual(['u1'])
  })

  it('管理员流水列表默认排除影子流水并支持关键字', async () => {
    dbMocks.queryOne.mockResolvedValue({ count: 1 })
    dbMocks.query.mockResolvedValue([])

    await readWalletRecords({ keyword: '张', page: 2, pageSize: 20 })

    const countSql = String(dbMocks.queryOne.mock.calls[0][0])
    expect(countSql).toContain('r.isShadow = 0')
    expect(countSql).toContain('u.phone LIKE ?')
    const listSql = String(dbMocks.query.mock.calls[0][0])
    expect(listSql).toContain('LIMIT ? OFFSET ?')
    expect(dbMocks.query.mock.calls[0][1]).toEqual([
      '%张%',
      '%张%',
      '%张%',
      20,
      20,
    ])
  })
})