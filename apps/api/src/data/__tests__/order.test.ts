import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock 数据库连接层：data/order.ts 依赖 ../db.js 的 query/queryOne/withTransaction
vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

import { query, queryOne, withTransaction } from '../../db.js'
import {
  updateOrder,
  updateOrderIfStatus,
  applyOrderReview,
  deleteOrder,
  restoreOrder,
  purgeOrder,
  getOrderStats,
  getOrdersPaginated,
  findPendingOrderByDedupeKey,
  incrementOrderMergedCount,
  applyOrderMerge,
} from '../order.js'

const mockQuery = vi.mocked(query)
const mockQueryOne = vi.mocked(queryOne)
const mockWithTransaction = vi.mocked(withTransaction)

const lastSql = (): string => {
  const calls = mockQuery.mock.calls
  return String(calls[calls.length - 1]?.[0])
}

const lastParams = (): unknown[] => {
  const calls = mockQuery.mock.calls
  return (calls[calls.length - 1]?.[1] as unknown[]) ?? []
}

// 从 withTransaction 的回调参数类型中提取连接类型，避免显式 any
type Conn = Parameters<Parameters<typeof withTransaction>[0]>[0]

function setupTransaction(connResult: { affectedRows: number }[] = [{ affectedRows: 1 }]) {
  const conn = {
    query: vi.fn().mockResolvedValue(connResult),
    execute: vi.fn().mockResolvedValue([]),
  } as unknown as Conn & { query: ReturnType<typeof vi.fn> }
  mockWithTransaction.mockImplementation(async (fn) => fn(conn))
  return conn
}

describe('data/order.ts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockQuery.mockResolvedValue({ affectedRows: 1 })
  })

  describe('updateOrder 动态 UPDATE', () => {
    it('普通字段生成参数化 SET 子句，null 保持 null', async () => {
      await updateOrder('o_1', { status: 'approved', rejectReason: null })

      expect(lastSql()).toContain('UPDATE orders SET')
      expect(lastSql()).toContain('status = ?')
      expect(lastSql()).toContain('rejectReason = ?')
      expect(lastSql()).toContain('WHERE id = ?')
      expect(lastParams()).toEqual(['approved', null, 'o_1'])
    })

    it('id 字段被跳过，不允许更新主键', async () => {
      await updateOrder('o_1', { id: 'o_hacked', status: 'approved' })

      // SET 子句仅含 status，id 仅出现在 WHERE 子句；'o_hacked' 不得进入参数
      expect(lastSql()).toBe('UPDATE orders SET status = ? WHERE id = ?')
      expect(lastParams()).toEqual(['approved', 'o_1'])
    })

    it('空更新对象不执行 SQL', async () => {
      await updateOrder('o_1', {})

      expect(mockQuery).not.toHaveBeenCalled()
    })

    it('非白名单字段被过滤，不拼进 SQL', async () => {
      await updateOrder('o_1', {
        teamName: '新团队',
        password: 'leaked',
        isAdmin: true,
      })

      const sql = lastSql()
      expect(sql).toContain('teamName = ?')
      expect(sql).not.toContain('password')
      expect(sql).not.toContain('isAdmin')
      expect(lastParams()).toEqual(['新团队', 'o_1'])
    })
  })

  describe('updateOrderIfStatus 条件更新', () => {
    it('命中时生成 WHERE id = ? AND status = ? 并返回 true', async () => {
      mockQuery.mockResolvedValue({ affectedRows: 1 })

      const result = await updateOrderIfStatus(
        'o_1',
        { status: 'approved', reviewedAt: '2026-09-29 08:00:00' },
        'pending'
      )

      expect(result).toBe(true)
      expect(lastSql()).toContain('WHERE id = ? AND status = ?')
      // status 不进入普通 SET，作为目标状态参数在倒数第二位
      expect(lastParams()).toEqual(['2026-09-29 08:00:00', 'approved', 'o_1', 'pending'])
    })

    it('affectedRows 为 0（并发下已被处理）返回 false', async () => {
      mockQuery.mockResolvedValue({ affectedRows: 0 })

      const result = await updateOrderIfStatus('o_1', { status: 'approved' }, 'pending')

      expect(result).toBe(false)
    })

    it('查询结果异常时安全返回 false', async () => {
      mockQuery.mockResolvedValue(null)

      const result = await updateOrderIfStatus('o_1', { status: 'approved' }, 'pending')

      expect(result).toBe(false)
    })

    it('除 status 外无有效字段时不执行 SQL 并返回 false', async () => {
      const result = await updateOrderIfStatus('o_1', { status: 'approved' }, 'pending')

      expect(result).toBe(false)
      expect(mockQuery).not.toHaveBeenCalled()
    })

    it('仅含 id 与 status 时无有效 SET 字段，返回 false 且不执行 SQL', async () => {
      const result = await updateOrderIfStatus('o_1', { id: 'o_hacked', status: 'settled' }, 'approved')

      expect(result).toBe(false)
      expect(mockQuery).not.toHaveBeenCalled()
    })
  })

  describe('applyOrderReview 事务审核', () => {
    it('条件更新命中时插入佣金并回补库存，返回 true', async () => {
      const conn = setupTransaction([{ affectedRows: 1 }])

      const result = await applyOrderReview(
        'o_1',
        { reviewedAt: '2026-09-29 08:00:00' },
        'pending',
        'approved',
        {
          id: 'c_1',
          orderId: 'o_1',
          userId: 'u_1',
          managerId: 'm_1',
          productName: '产品',
          amount: 50,
          status: 'pending',
        },
        'p_1'
      )

      expect(result).toBe(true)
      expect(mockWithTransaction).toHaveBeenCalledTimes(1)
      const sqls = conn.query.mock.calls.map(c => String(c[0]))
      expect(sqls[0]).toContain('UPDATE orders SET status = ?')
      expect(sqls[0]).toContain('dedupeKey = NULL')
      expect(sqls[0]).toContain('WHERE id = ? AND status = ?')
      expect(sqls[1]).toContain('INSERT INTO commissions')
      expect(sqls[2]).toContain('stock = COALESCE(stock, 0) + 1')
    })

    it('条件更新未命中（并发已审核）返回 false 且不插入佣金、不回补库存', async () => {
      const conn = setupTransaction([{ affectedRows: 0 }])

      const result = await applyOrderReview(
        'o_1',
        { reviewedAt: '2026-09-29 08:00:00' },
        'pending',
        'approved',
        { id: 'c_1', orderId: 'o_1', amount: 50 },
        'p_1'
      )

      expect(result).toBe(false)
      expect(conn.query).toHaveBeenCalledTimes(1)
    })

    it('佣金字段缺省时使用默认值', async () => {
      const conn = setupTransaction([{ affectedRows: 1 }])

      await applyOrderReview('o_1', {}, 'pending', 'approved', { id: 'c_1', orderId: 'o_1' })

      const insertCall = conn.query.mock.calls[1]
      expect(String(insertCall[0])).toContain('INSERT INTO commissions')
      const values = insertCall[1] as unknown[]
      expect(values[2]).toBe('') // userId 缺省
      expect(values[3]).toBe('') // managerId 缺省
      expect(values[5]).toBe(0) // amount 缺省
      expect(values[6]).toBe(0) // amountCents 缺省（双写镜像）
      expect(values[7]).toBe('pending') // status 缺省
    })

    it('结算副作用与审核在同一事务内执行', async () => {
      const conn = setupTransaction([{ affectedRows: 1 }])
      const effect = vi.fn().mockResolvedValue(undefined)

      const result = await applyOrderReview(
        'o_1',
        {},
        'pending',
        'approved',
        undefined,
        undefined,
        effect
      )

      expect(result).toBe(true)
      expect(effect).toHaveBeenCalledTimes(1)
      expect(effect).toHaveBeenCalledWith(conn)
    })
  })

  describe('软删除/恢复/物理删除', () => {
    it('deleteOrder 软删除（deleted = 1）并释放去重键', async () => {
      await deleteOrder('o_1')

      expect(lastSql()).toContain('deleted = 1')
      expect(lastSql()).toContain('deletedAt = NOW()')
      expect(lastSql()).toContain('dedupeKey = NULL')
      expect(lastParams()).toEqual(['o_1'])
    })

    it('restoreOrder 恢复（deleted = 0）并可重建去重键', async () => {
      await restoreOrder('o_1', 'abc123')

      expect(lastSql()).toContain('deleted = 0')
      expect(lastSql()).toContain('deletedAt = NULL')
      expect(lastParams()).toEqual(['abc123', 'o_1'])
    })

    it('purgeOrder 先锁行确认可删，再随单销毁佣金快照', async () => {
      const conn = setupTransaction([{ affectedRows: 1 }])

      const purged = await purgeOrder('o_1')

      expect(purged).toBe(true)
      const sqls = conn.query.mock.calls.map((c) => String(c[0]))
      expect(sqls[0]).toContain("AND deleted = 1 AND status = 'pending' FOR UPDATE")
      expect(sqls[1]).toBe('DELETE FROM commission_snapshots WHERE orderId = ?')
      expect(sqls[2]).toBe('DELETE FROM orders WHERE id = ?')
    })

    it('锁行未命中时返回 false 且不动快照', async () => {
      const conn = setupTransaction([{ affectedRows: 1 }])
      conn.query.mockResolvedValueOnce([[]])

      await expect(purgeOrder('o_1')).resolves.toBe(false)
      expect(conn.query).toHaveBeenCalledTimes(1)
    })
  })

  describe('getOrderStats 统计聚合', () => {
    it('字符串数字转 Number、null 转 0', async () => {
      mockQueryOne.mockResolvedValue({
        total: '10',
        pending: '3',
        approved: '2',
        pendingPayment: null,
        settled: null,
        settledAmount: '125.5',
        rejected: '1',
      })

      const stats = await getOrderStats()

      expect(stats).toEqual({
        total: 10,
        pending: 3,
        approved: 2,
        pendingPayment: 0,
        settled: 0,
        settledAmount: 125.5,
        rejected: 1,
      })
    })

    it('传入 managerId 时附加过滤条件', async () => {
      mockQueryOne.mockResolvedValue(null)

      await getOrderStats('m_1')

      expect(mockQueryOne).toHaveBeenCalledTimes(1)
      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).toContain('managerId = ?')
      expect(mockQueryOne.mock.calls[0][1]).toEqual(['m_1'])
    })

    it('统计口径排除被合并掉的 merged 记录', async () => {
      mockQueryOne.mockResolvedValue({ total: 1 })

      await getOrderStats()

      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).toContain(`status <> 'merged'`)
      expect(sql).toContain('deleted = 0')
    })
  })

  describe('重复单合并去重数据访问', () => {
    it('按去重键查询待审核主记录', async () => {
      mockQueryOne.mockResolvedValue({ id: 'o_master', productPrice: '88.50' })

      const master = await findPendingOrderByDedupeKey('key_1')

      // DECIMAL 读取后统一归一为 number
      expect(master).toEqual({ id: 'o_master', productPrice: 88.5 })
      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).toContain('dedupeKey = ?')
      expect(sql).toContain(`status = 'pending'`)
      expect(mockQueryOne.mock.calls[0][1]).toEqual(['key_1'])
    })

    it('空去重键不查询数据库', async () => {
      expect(await findPendingOrderByDedupeKey('')).toBeNull()
      expect(mockQueryOne).not.toHaveBeenCalled()
    })

    it('主记录合并计数 +1', async () => {
      await incrementOrderMergedCount('o_master')

      expect(lastSql()).toContain('mergedCount = COALESCE(mergedCount, 0) + 1')
      expect(lastParams()).toEqual(['o_master'])
    })

    it('被合并记录标记 merged 并指向主记录、释放去重键', async () => {
      await applyOrderMerge('o_dup', 'o_master')

      expect(lastSql()).toContain(`status = 'merged'`)
      expect(lastSql()).toContain('mergedIntoId = ?')
      expect(lastSql()).toContain('dedupeKey = NULL')
      expect(lastParams()).toEqual(['o_master', 'o_dup'])
    })
  })

  describe('getOrdersPaginated 合并去重筛选', () => {
    it('onlyDuplicate 新语义：筛选被合并过的主记录（mergedCount > 0）', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ onlyDuplicate: true })

      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).toContain('mergedCount > 0')
      expect(sql).not.toContain('EXISTS')
      expect(sql).not.toContain(`dup.status <> 'rejected'`)
    })

    it('onlyDuplicate 与状态、关键词条件 AND 叠加', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ onlyDuplicate: true, status: 'pending', keyword: '张三' })

      const sql = String(mockQueryOne.mock.calls[0][0])
      const params = (mockQueryOne.mock.calls[0][1] || []) as unknown[]

      expect(sql).toContain('mergedCount > 0')
      expect(sql).toContain('status = ?')
      expect(sql).toContain('productName LIKE ?')
      expect(params).toContain('pending')
      expect(params).toContain('%张三%')
    })

    it('列表基础条件排除已被合并掉的 merged 记录', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ pageSize: 10 })

      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).toContain(`status <> 'merged'`)
      expect(sql).toContain('deleted = 0')
    })

    it('关键词同时匹配通用产品名与具体产品名（optionLabel）', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ keyword: '1163', pageSize: 10 })

      const sql = String(mockQueryOne.mock.calls[0][0])
      const params = (mockQueryOne.mock.calls[0][1] || []) as unknown[]

      expect(sql).toContain('productName LIKE ?')
      expect(sql).toContain('optionLabel LIKE ?')
      expect(sql).toContain('userName LIKE ?')
      expect(sql).toContain('userPhone LIKE ?')
      expect(params.filter(p => p === '%1163%')).toHaveLength(4)
    })

    it('关键词中的 LIKE 通配符会被转义，避免越界匹配', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ keyword: '50%_off', pageSize: 10 })

      const sql = String(mockQueryOne.mock.calls[0][0])
      const params = (mockQueryOne.mock.calls[0][1] || []) as unknown[]

      expect(sql).toContain("ESCAPE '!'")
      expect(params.filter(p => p === '%50!%!_off%')).toHaveLength(4)
      expect(params).not.toContain('%50%_off%')
    })

    it('审核日期按自然日边界过滤，单日与区间共用同一条件', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ reviewedStartDate: '2026-11-12', reviewedEndDate: '2026-11-12' })

      const sql = String(mockQueryOne.mock.calls[0][0])
      const params = (mockQueryOne.mock.calls[0][1] || []) as unknown[]

      expect(sql).toContain('reviewedAt >= ?')
      expect(sql).toContain('reviewedAt < DATE_ADD(?, INTERVAL 1 DAY)')
      expect(params).toContain('2026-11-12 00:00:00')

      mockQueryOne.mockClear()
      await getOrdersPaginated({ reviewedStartDate: '2026-11-10', reviewedEndDate: '2026-11-12' })

      const rangeParams = (mockQueryOne.mock.calls[0][1] || []) as unknown[]
      expect(rangeParams).toContain('2026-11-10 00:00:00')
      expect(rangeParams).toContain('2026-11-12 00:00:00')
    })

    it('未传审核日期时不追加审核时间条件', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ pageSize: 10 })

      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).not.toContain('reviewedAt')
    })

    it('做单日期按自然日边界过滤，单日与区间共用同一条件', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ createdStartDate: '2026-11-12', createdEndDate: '2026-11-12' })

      const sql = String(mockQueryOne.mock.calls[0][0])
      const params = (mockQueryOne.mock.calls[0][1] || []) as unknown[]

      expect(sql).toContain('createdAt >= ?')
      expect(sql).toContain('createdAt < DATE_ADD(?, INTERVAL 1 DAY)')
      expect(params).toContain('2026-11-12 00:00:00')
      // 未传审核日期时不会混入审核时间条件
      expect(sql).not.toContain('reviewedAt')

      mockQueryOne.mockClear()
      await getOrdersPaginated({ createdStartDate: '2026-11-10', createdEndDate: '2026-11-12' })

      const rangeParams = (mockQueryOne.mock.calls[0][1] || []) as unknown[]
      expect(rangeParams).toContain('2026-11-10 00:00:00')
      expect(rangeParams).toContain('2026-11-12 00:00:00') // 结束日整天覆盖
    })

    it('做单日期与审核日期、状态条件 AND 叠加', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({
        status: 'pending',
        reviewedStartDate: '2026-11-12',
        reviewedEndDate: '2026-11-12',
        createdStartDate: '2026-11-10',
        createdEndDate: '2026-11-12',
        pageSize: 10,
      })

      const sql = String(mockQueryOne.mock.calls[0][0])
      const params = (mockQueryOne.mock.calls[0][1] || []) as unknown[]

      expect(sql).toContain('status = ?')
      expect(sql).toContain('reviewedAt >= ?')
      expect(sql).toContain('createdAt >= ?')
      expect(sql).toContain('createdAt < DATE_ADD(?, INTERVAL 1 DAY)')
      expect(params).toContain('pending')
      expect(params).toContain('2026-11-10 00:00:00')
      expect(params).toContain('2026-11-12 00:00:00')
    })

    it('未传做单日期时不追加订单创建时间条件', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ pageSize: 10 })

      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).not.toContain('createdAt >=')
    })
  })
})
