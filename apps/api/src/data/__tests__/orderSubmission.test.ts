import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock 数据库连接层：data/order.ts 依赖 ../db.js 的 query/queryOne/withTransaction
vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

import { query, queryOne, withTransaction } from '../../db.js'
import {
  markOrdersSubmitted,
  revokeSubmittedOrdersTx,
  readOrdersForRevoke,
  softDeleteStaleUnsubmittedOrders,
  readSubmissionSummary,
  readSubmissionCalendarCounts,
  getOrdersPaginated,
  saveUserOrderRemark,
} from '../order.js'

const mockQuery = vi.mocked(query)
const mockQueryOne = vi.mocked(queryOne)
const mockWithTransaction = vi.mocked(withTransaction)

// 从 withTransaction 的回调参数类型中提取连接类型，避免显式 any
type Conn = Parameters<Parameters<typeof withTransaction>[0]>[0]

/** conn.query 按调用顺序返回 [rows] 元组（SELECT 给行集，UPDATE 给 ResultSetHeader） */
function setupConn(results: unknown[][]) {
  const conn = {
    query: vi.fn(),
  } as unknown as Conn & { query: ReturnType<typeof vi.fn> }
  results.forEach((rows) => conn.query.mockResolvedValueOnce([rows]))
  mockWithTransaction.mockImplementation(async (fn) => fn(conn))
  return conn
}

const sqlsOf = (conn: { query: ReturnType<typeof vi.fn> }) =>
  conn.query.mock.calls.map((call) => String(call[0]))

describe('data/order.ts 用户端交单', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockQuery.mockResolvedValue({ affectedRows: 1 })
  })

  describe('saveUserOrderRemark 用户保存备注', () => {
    it('本人待审核且未收单的订单存在时只更新备注列', async () => {
      mockQuery.mockResolvedValueOnce([{ id: 'o_1' }])
      mockQuery.mockResolvedValueOnce({ affectedRows: 1 })

      const ok = await saveUserOrderRemark('u_1', 'o_1', '子任务A')

      expect(ok).toBe(true)
      // 已交单仍可改，已收单（daily_order_receipts）才锁定
      expect(String(mockQuery.mock.calls[0][0])).toContain('daily_order_receipts')
      expect(String(mockQuery.mock.calls[0][0])).not.toContain('submitted = 0')
      expect(String(mockQuery.mock.calls[1][0])).toContain('SET o.remark = ?')
      expect(mockQuery.mock.calls[1][1]).toEqual(['子任务A', 'o_1', 'u_1'])
    })

    it('订单不属于本人或已收单时不写备注', async () => {
      mockQuery.mockResolvedValueOnce([])

      const ok = await saveUserOrderRemark('u_1', 'o_x', '子任务A')

      expect(ok).toBe(false)
      expect(mockQuery).toHaveBeenCalledTimes(1)
    })
  })

  describe('markOrdersSubmitted 批量交单', () => {
    it('指定式：按 orderIds 锁定候选并批量标记', async () => {
      const conn = setupConn([
        [{ id: 'o_1', productName: '产品A', optionLabel: '选项1' }],
        [{ affectedRows: 1 }],
      ])

      const rows = await markOrdersSubmitted({ userId: 'u_1', orderIds: ['o_1'] })

      const sqls = sqlsOf(conn)
      expect(sqls[0]).toContain("status = 'pending'")
      expect(sqls[0]).toContain('submitted = 0')
      expect(sqls[0]).toContain('id IN (?)')
      expect(sqls[0]).toContain('FOR UPDATE')
      expect(sqls[1]).toContain('submitted = 1')
      expect(sqls[1]).toContain('submittedAt = NOW()')
      expect(rows).toHaveLength(1)
      expect(rows[0].productName).toBe('产品A')
    })

    it('排除式：excludeIds 生成 NOT IN，空数组时交全部', async () => {
      const conn = setupConn([
        [{ id: 'o_1', productName: '产品A', optionLabel: '' }, { id: 'o_2', productName: '产品B', optionLabel: '' }],
        [{ affectedRows: 2 }],
      ])

      const rows = await markOrdersSubmitted({ userId: 'u_1', excludeIds: ['o_x'] })

      const sqls = sqlsOf(conn)
      expect(sqls[0]).toContain('id NOT IN (?)')
      expect(rows).toHaveLength(2)
    })

    it('无候选订单时不执行 UPDATE', async () => {
      const conn = setupConn([[]])

      const rows = await markOrdersSubmitted({ userId: 'u_1', excludeIds: [] })

      expect(rows).toHaveLength(0)
      expect(sqlsOf(conn)).toHaveLength(1)
    })

    it('UPDATE 带状态复核条件：事务间隙被审核/删除的单不会误标', async () => {
      const conn = setupConn([
        [{ id: 'o_1', productName: '产品A', optionLabel: '' }],
        [{ affectedRows: 1 }],
      ])

      await markOrdersSubmitted({ userId: 'u_1', orderIds: ['o_1'] })

      const updateSql = sqlsOf(conn)[1]
      expect(updateSql).toContain("status = 'pending'")
      expect(updateSql).toContain('submitted = 0')
      expect(updateSql).toContain('deleted = 0')
    })

    it('复合码订单缺备注时整批拒绝，不执行交单 UPDATE', async () => {
      const conn = setupConn([
        [{ id: 'o_1', productName: '复合码产品', optionLabel: '任务A', isCompoundCode: 1 }],
        [{ affectedRows: 1 }],
      ])

      await expect(
        markOrdersSubmitted({ userId: 'u_1', orderIds: ['o_1'] })
      ).rejects.toThrow('复合码产品')

      // 只发生候选锁定查询，事务内直接拒绝，不会把 submitted 置 1
      expect(sqlsOf(conn)).toHaveLength(1)
    })

    it('复合码订单备注与交单标记同事务写入', async () => {
      const conn = setupConn([
        [{ id: 'o_1', productName: '复合码产品', optionLabel: '任务A', isCompoundCode: 1 }],
        [{ affectedRows: 1 }],
        [{ affectedRows: 1 }],
      ])

      const rows = await markOrdersSubmitted({
        userId: 'u_1',
        orderIds: ['o_1'],
        remarks: { o_1: '  子任务A  ' },
      })

      const sqls = sqlsOf(conn)
      expect(sqls).toHaveLength(3)
      expect(sqls[0]).toContain('isCompoundCode')
      expect(sqls[2]).toContain('SET remark = ?')
      expect(conn.query.mock.calls[2][1]).toEqual(['子任务A', 'o_1'])
      expect(rows).toHaveLength(1)
    })

    it('非复合码订单不传备注时保持原有两次查询', async () => {
      const conn = setupConn([
        [{ id: 'o_1', productName: '产品A', optionLabel: '', isCompoundCode: 0 }],
        [{ affectedRows: 1 }],
      ])

      await markOrdersSubmitted({ userId: 'u_1', orderIds: ['o_1'], remarks: {} })

      expect(sqlsOf(conn)).toHaveLength(2)
    })
  })

  describe('revokeSubmittedOrdersTx 一键撤销', () => {
    /** UPDATE 场景：mysql2 返回 [ResultSetHeader]，按真实结构构造连接 */
    const setupUpdateConn = (affectedRows: number) => {
      const conn = {
        query: vi.fn().mockResolvedValue([{ affectedRows }]),
      } as unknown as Conn & { query: ReturnType<typeof vi.fn> }
      mockWithTransaction.mockImplementation(async (fn) => fn(conn))
      return conn
    }

    it('单条 UPDATE 整批撤销，事务内复核已交单/未收单/无资金痕迹', async () => {
      const conn = setupUpdateConn(3)

      const revoked = await revokeSubmittedOrdersTx('u_1', ['o_1', 'o_2', 'o_3'])

      const sql = sqlsOf(conn)[0]
      expect(sqlsOf(conn)).toHaveLength(1)
      expect(sql).toContain('SET o.submitted = 0, o.submittedAt = NULL')
      expect(sql).toContain('o.userId = ?')
      expect(sql).toContain('o.submitted = 1')
      expect(sql).toContain("o.status = 'pending'")
      expect(sql).toContain('NOT EXISTS (SELECT 1 FROM daily_order_receipts')
      expect(sql).toContain('NOT EXISTS (SELECT 1 FROM commissions')
      expect(sql).toContain('NOT EXISTS (SELECT 1 FROM settlement_items')
      expect(sql).toContain('NOT EXISTS (SELECT 1 FROM commission_settlements')
      expect(revoked).toBe(3)
    })

    it('重复 ID 去重后只拼一份占位符', async () => {
      const conn = setupUpdateConn(1)

      await revokeSubmittedOrdersTx('u_1', ['o_1', 'o_1'])

      expect(conn.query.mock.calls[0][1]).toEqual(['u_1', 'o_1'])
    })

    it('空 ID 列表不开事务，直接返回 0', async () => {
      const revoked = await revokeSubmittedOrdersTx('u_1', [])

      expect(revoked).toBe(0)
      expect(mockWithTransaction).not.toHaveBeenCalled()
    })
  })

  describe('readOrdersForRevoke 撤销候选读取', () => {
    it('限定本人未删除订单，并把 submitted 归一为布尔', async () => {
      mockQuery.mockResolvedValueOnce([
        { id: 'o_1', status: 'pending', submitted: 1 },
        { id: 'o_2', status: 'pending', submitted: 0 },
      ])

      const rows = await readOrdersForRevoke('u_1', ['o_1', 'o_2'])

      const sql = String(mockQuery.mock.calls[0][0])
      expect(sql).toContain('userId = ?')
      expect(sql).toContain('deleted = 0')
      expect(sql).toContain('payoutBatchId')
      expect(rows.map((row) => row.submitted)).toEqual([true, false])
    })
  })

  describe('softDeleteStaleUnsubmittedOrders 保质期惰性清理', () => {
    it('只清理超期未交单的待审核订单，排除已收单，释放去重键', async () => {
      mockQuery.mockResolvedValueOnce({ affectedRows: 3 })

      const count = await softDeleteStaleUnsubmittedOrders('2026-12-02 00:00:00', 'u_1')

      const sql = String(mockQuery.mock.calls[0][0])
      expect(sql).toContain("o.status = 'pending'")
      expect(sql).toContain('o.submitted = 0')
      expect(sql).toContain('NOT EXISTS (SELECT 1 FROM daily_order_receipts')
      expect(sql).toContain('o.createdAt < ?')
      expect(sql).toContain('o.updatedAt < ?')
      expect(sql).toContain('o.dedupeKey = NULL')
      expect(sql).toContain('o.userId = ?')
      expect(count).toBe(3)
    })

    it('不传 userId 时全量清理（管理端触发）', async () => {
      mockQuery.mockResolvedValueOnce({ affectedRows: 10 })

      const count = await softDeleteStaleUnsubmittedOrders('2026-12-02 00:00:00')

      const sql = String(mockQuery.mock.calls[0][0])
      expect(sql).not.toContain('o.userId = ?')
      expect(count).toBe(10)
    })
  })

  describe('readSubmissionSummary 汇总计数', () => {
    it('返回未交单/待收单/已收单三个计数', async () => {
      mockQueryOne.mockResolvedValueOnce({ unsubmitted: '5', pendingReceipt: '2', received: '8' })

      const summary = await readSubmissionSummary('u_1')

      expect(summary).toEqual({ unsubmitted: 5, pendingReceipt: 2, received: 8 })
      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).toContain('daily_order_receipts')
      expect(sql).toContain("o.status <> 'merged'")
      // 待收单计数与页签、撤回守卫同口径：已驳回的单不算待收单
      expect(sql).toContain("o.status <> 'rejected'")
    })

    it('空结果返回全零', async () => {
      mockQueryOne.mockResolvedValueOnce(null)

      const summary = await readSubmissionSummary('u_1')

      expect(summary).toEqual({ unsubmitted: 0, pendingReceipt: 0, received: 0 })
    })

    it('待交单汇总与交单列表使用同一筛选口径', async () => {
      mockQueryOne.mockResolvedValueOnce({ unsubmitted: 3, pendingReceipt: 0, received: 0 })
      await readSubmissionSummary('u_1')
      const summarySql = String(mockQueryOne.mock.calls[0][0])

      mockQueryOne.mockResolvedValueOnce({ total: 3 })
      mockQuery.mockResolvedValueOnce([])
      await getOrdersPaginated({ userId: 'u_1', status: 'pending', submitted: false, pageSize: 10 })
      const listSql = String(mockQueryOne.mock.calls[1][0])
      const listParams = (mockQueryOne.mock.calls[1][1] || []) as unknown[]

      // 汇总侧：待审核 + 未交单；列表侧以参数化条件表达同一语义
      expect(summarySql).toContain("o.status = 'pending'")
      expect(summarySql).toContain('o.submitted = 0')
      expect(listSql).toContain('status = ?')
      expect(listSql).toContain('submitted = ?')
      expect(listParams).toEqual(['u_1', 'pending', 0])

      // 两侧共同排除已删除、已合并，并限定同一归属用户
      for (const fragment of ['deleted = 0', "status <> 'merged'", 'userId = ?']) {
        expect(summarySql).toContain(fragment)
        expect(listSql).toContain(fragment)
      }
    })
  })

  describe('getOrdersPaginated 排序与搜索', () => {
    it.each([
      ['submittedAt', 'ORDER BY submittedAt DESC, id DESC'],
      ['createdAt', 'ORDER BY createdAt DESC'],
    ] as const)('orderBy=%s 使用固定排序子句', async (orderBy, expected) => {
      mockQueryOne.mockResolvedValueOnce({ total: 1 })
      mockQuery.mockResolvedValueOnce([
        { id: 'o_1', productName: 'A', optionLabel: '', userName: '张三', userPhone: '138' },
      ])

      await getOrdersPaginated({ orderBy, pageSize: 10 })

      const listSql = String(mockQuery.mock.calls[0][0])
      expect(listSql).toContain(expected)
    })

    it('待收单页签（received=false）排除已驳回单，已收单页签不加该条件', async () => {
      mockQueryOne.mockResolvedValueOnce({ total: 0 })
      await getOrdersPaginated({ received: false, pageSize: 10 })
      const pendingSql = String(mockQueryOne.mock.calls.at(-1)?.[0])
      expect(pendingSql).toContain('NOT EXISTS (SELECT 1 FROM daily_order_receipts')
      // 已驳回的单审核已结束，不该再出现在待收单页签（也撤不掉）
      expect(pendingSql).toContain("status <> 'rejected'")

      mockQueryOne.mockResolvedValueOnce({ total: 0 })
      await getOrdersPaginated({ received: true, pageSize: 10 })
      const receivedSql = String(mockQueryOne.mock.calls.at(-1)?.[0])
      expect(receivedSql).toContain('EXISTS (SELECT 1 FROM daily_order_receipts')
      // 已收单页签是只读对账，口径不变
      expect(receivedSql).not.toContain("status <> 'rejected'")
    })

    it('keyword 同时覆盖产品、客户与订单号', async () => {
      mockQueryOne.mockResolvedValueOnce({ total: 0 })
      await getOrdersPaginated({ keyword: 'JLB20261214', pageSize: 10 })

      const countSql = String(mockQueryOne.mock.calls.at(-1)?.[0])
      expect(countSql).toContain('id LIKE ?')
      expect(countSql).toContain('userName LIKE ?')
      expect(countSql).toContain('userPhone LIKE ?')
    })

    it('已收单日期筛选按收单时间归日，两个边界合并进同一个 EXISTS', async () => {
      mockQueryOne.mockResolvedValueOnce({ total: 0 })

      await getOrdersPaginated({
        received: true,
        receivedStartDate: '2026-12-05',
        receivedEndDate: '2026-12-05',
        pageSize: 10,
      })

      const countSql = String(mockQueryOne.mock.calls[0][0])
      expect(countSql).toContain('daily_order_receipts r')
      expect(countSql).toContain('r.markedAt >= ?')
      expect(countSql).toContain('r.markedAt < DATE_ADD(?, INTERVAL 1 DAY)')
      expect(mockQueryOne.mock.calls[0][1]).toEqual([
        '2026-12-05 00:00:00',
        '2026-12-05 00:00:00',
      ])
      // total=0 时不再查列表
      expect(mockQuery).not.toHaveBeenCalled()
    })
  })

  describe('readSubmissionCalendarCounts 日历按天聚合', () => {
    it('待收单：按 submittedAt 归日，限定本人且排除已收单', async () => {
      mockQuery.mockResolvedValueOnce([
        { date: '2026-12-05', count: '2' },
        { date: '2026-12-06', count: 0 },
      ])

      const days = await readSubmissionCalendarCounts({
        userId: 'u_1',
        tab: 'pendingReceipt',
        start: '2026-12-01',
        end: '2026-12-31',
      })

      // 0 单日期不返回，计数转为数字
      expect(days).toEqual([{ date: '2026-12-05', count: 2 }])
      const sql = String(mockQuery.mock.calls[0][0])
      expect(sql).toContain("DATE_FORMAT(o.submittedAt, '%Y-%m-%d')")
      expect(sql).toContain('o.submitted = 1')
      expect(sql).toContain('NOT EXISTS')
      expect(sql).toContain('o.userId = ?')
      // 日期角标与页签同口径：已驳回的单不计入待收单天数
      expect(sql).toContain("o.status <> 'rejected'")
      expect(mockQuery.mock.calls[0][1]).toEqual([
        'u_1',
        '2026-12-01 00:00:00',
        '2026-12-31 00:00:00',
      ])
    })

    it('已收单：按收单记录 markedAt 归日，JOIN 订单限定本人', async () => {
      mockQuery.mockResolvedValueOnce([{ date: '2026-12-05', count: '4' }])

      const days = await readSubmissionCalendarCounts({
        userId: 'u_1',
        tab: 'received',
        start: '2026-12-01',
        end: '2026-12-31',
      })

      expect(days).toEqual([{ date: '2026-12-05', count: 4 }])
      const sql = String(mockQuery.mock.calls[0][0])
      expect(sql).toContain("DATE_FORMAT(r.markedAt, '%Y-%m-%d')")
      expect(sql).toContain('JOIN orders o ON o.id = r.orderId')
      expect(sql).toContain('o.userId = ?')
      expect(sql).toContain('r.markedAt < DATE_ADD(?, INTERVAL 1 DAY)')
    })

    it('空结果返回空数组', async () => {
      mockQuery.mockResolvedValueOnce([])
      await expect(
        readSubmissionCalendarCounts({
          userId: 'u_1',
          tab: 'received',
          start: '2026-12-01',
          end: '2026-12-31',
        })
      ).resolves.toEqual([])
    })
  })
})
