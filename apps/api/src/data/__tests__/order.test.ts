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
  purgeOrderTx,
  getOrderStats,
  getOrdersPaginated,
  readOrdersForExport,
  findPendingOrderByDedupeKey,
  findDuplicateOrder,
  findRecentOrderForCompoundWindow,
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

  describe('findDuplicateOrder 按选项与券商备注判重', () => {
    it('传入选项与券商备注时追加比较条件，首尾空白归一', async () => {
      mockQueryOne.mockResolvedValue({
        id: 'o0',
        productPrice: 9,
        productPriceCents: 900,
        optionLabel: '光大证券',
        remark: '国泰',
      } as never)

      const result = await findDuplicateOrder('13507027621', 'p1', 'o1', {
        optionLabel: ' 光大证券 ',
        remark: '  国泰 ',
      })

      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).toContain("TRIM(COALESCE(optionLabel, '')) = ?")
      expect(sql).toContain("TRIM(COALESCE(remark, '')) = ?")
      expect(mockQueryOne.mock.calls[0][1]).toEqual([
        'o1',
        '13507027621',
        'p1',
        '光大证券',
        '国泰',
      ])
      expect(result?.remark).toBe('国泰')
    })

    it('只传选项时不比较备注（非复合码订单）', async () => {
      mockQueryOne.mockResolvedValue(null)

      await findDuplicateOrder('13507027621', 'p1', 'o1', { optionLabel: '光大证券' })

      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).toContain("TRIM(COALESCE(optionLabel, '')) = ?")
      expect(sql).not.toContain("TRIM(COALESCE(remark, '')) = ?")
      expect(mockQueryOne.mock.calls[0][1]).toEqual(['o1', '13507027621', 'p1', '光大证券'])
    })

    it('不传任何条件时保持原口径', async () => {
      mockQueryOne.mockResolvedValue(null)

      await findDuplicateOrder('13507027621', 'p1', 'o1')

      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).not.toContain('optionLabel, \'\') = ?')
      expect(sql).not.toContain("TRIM(COALESCE(remark, '')) = ?")
      expect(mockQueryOne.mock.calls[0][1]).toEqual(['o1', '13507027621', 'p1'])
    })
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

    describe('purgeOrderTx 事务内物理删除', () => {
      const refTables = ['settlement_items', 'commissions', 'daily_order_receipts']

      /** 按语句顺序返回 mysql2 的 [rows] 元组首元素：SELECT 给行集，DELETE 给 ResultSetHeader */
      const purgeConn = (results: unknown[]) => {
        const conn = {
          query: vi.fn(),
        } as unknown as Conn & { query: ReturnType<typeof vi.fn> }
        results.forEach((rows) => conn.query.mockResolvedValueOnce([rows]))
        return conn
      }

      const sqlsOf = (conn: { query: ReturnType<typeof vi.fn> }) =>
        conn.query.mock.calls.map((call) => String(call[0]))

      it('锁行未命中时不复查引用，也不动任何数据', async () => {
        const conn = purgeConn([[]])

        const result = await purgeOrderTx(conn, { orderId: 'o_1', referenceTables: refTables })

        expect(result).toEqual({ ok: false, reason: 'ORDER_NOT_PURGEABLE' })
        expect(conn.query).toHaveBeenCalledTimes(1)
        expect(sqlsOf(conn)[0]).toContain("AND deleted = 1 AND status = 'pending' FOR UPDATE")
      })

      it('事务内复查发现资金引用时拒绝删除，且佣金快照未被销毁', async () => {
        // 锁命中 → EXISTS 复查命中：必须停在删除之前，否则回滚后仍是无快照订单
        const conn = purgeConn([[{ ok: 1 }], [{ hit: 1 }]])

        const result = await purgeOrderTx(conn, { orderId: 'o_1', referenceTables: refTables })

        expect(result).toEqual({ ok: false, reason: 'FINANCIAL_REFERENCE_APPEARED' })
        const sqls = sqlsOf(conn)
        expect(sqls).toHaveLength(2)
        expect(sqls.some((sql) => sql.includes('DELETE'))).toBe(false)
      })

      it('无引用时按锁行→复查→销毁快照→删订单的顺序执行', async () => {
        const conn = purgeConn([[{ ok: 1 }], [{ hit: 0 }, { hit: 0 }, { hit: 0 }], [], { affectedRows: 1 }])

        const result = await purgeOrderTx(conn, { orderId: 'o_1', referenceTables: refTables })

        expect(result).toEqual({ ok: true })
        const sqls = sqlsOf(conn)
        expect(sqls[1]).toContain('FROM settlement_items WHERE orderId = ?')
        expect(sqls[1]).toContain('FROM commissions WHERE orderId = ?')
        expect(sqls[1]).toContain('FROM daily_order_receipts WHERE orderId = ?')
        // 表名来自调用方常量，订单号一律走占位符
        expect(sqls[1]).not.toContain("'o_1'")
        expect(conn.query.mock.calls[1][1]).toEqual(['o_1', 'o_1', 'o_1'])
        expect(sqls[2]).toBe('DELETE FROM commission_snapshots WHERE orderId = ?')
        expect(sqls[3]).toBe('DELETE FROM orders WHERE id = ?')
      })

      it('订单删除影响行数不是 1 时返回不可删，交由调用方抛错回滚', async () => {
        const conn = purgeConn([[{ ok: 1 }], [{ hit: 0 }], [], { affectedRows: 0 }])

        const result = await purgeOrderTx(conn, { orderId: 'o_1', referenceTables: ['commissions'] })

        expect(result).toEqual({ ok: false, reason: 'ORDER_NOT_PURGEABLE' })
      })

      it('下单时扣减过库存的订单删除成功后回补一件', async () => {
        const conn = purgeConn([[{ ok: 1 }], [{ hit: 0 }], [], { affectedRows: 1 }, { affectedRows: 1 }])

        const result = await purgeOrderTx(conn, {
          orderId: 'o_1',
          referenceTables: ['commissions'],
          stockRestoreProductId: 'p_1',
        })

        expect(result).toEqual({ ok: true })
        const sqls = sqlsOf(conn)
        // 回补排在订单删除成功之后：先加库存会在删除失败回滚时留下凭空多出的库存
        expect(sqls[4]).toContain('UPDATE products SET stock = COALESCE(stock, 0) + 1')
        expect(conn.query.mock.calls[4][1]).toEqual(['p_1'])
      })

      it('未判定为扣减过库存的订单不回补，订单删除后也不追加语句', async () => {
        const conn = purgeConn([[{ ok: 1 }], [{ hit: 0 }], [], { affectedRows: 1 }])

        const result = await purgeOrderTx(conn, { orderId: 'o_1', referenceTables: ['commissions'] })

        expect(result).toEqual({ ok: true })
        expect(sqlsOf(conn).some((sql) => sql.includes('UPDATE products'))).toBe(false)
        expect(conn.query).toHaveBeenCalledTimes(4)
      })

      it('订单行没删掉时不回补库存', async () => {
        const conn = purgeConn([[{ ok: 1 }], [{ hit: 0 }], [], { affectedRows: 0 }])

        const result = await purgeOrderTx(conn, {
          orderId: 'o_1',
          referenceTables: ['commissions'],
          stockRestoreProductId: 'p_1',
        })

        expect(result).toEqual({ ok: false, reason: 'ORDER_NOT_PURGEABLE' })
        expect(conn.query).toHaveBeenCalledTimes(4)
      })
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

  describe('readOrdersForExport 按筛选条件导出', () => {
    it('不传筛选时导出全部有效订单，只保留 deleted/merged 基础条件', async () => {
      mockQuery.mockResolvedValueOnce([])

      await readOrdersForExport()

      const sql = lastSql()
      expect(sql).toContain('o.deleted = 0')
      expect(sql).toContain(`o.status <> 'merged'`)
      expect(sql).not.toContain('o.managerId = ?')
      expect(sql).not.toContain('o.teamName = ?')
      expect(lastParams()).toEqual([200])
    })

    it('经理/团队/状态/关键词/审核日期与列表同口径收敛，参数顺序与条件一致', async () => {
      mockQuery.mockResolvedValueOnce([])

      await readOrdersForExport(undefined, 200, {
        managerId: 'm_1',
        teamName: '团队A',
        status: 'pending,settled',
        keyword: '50%_off',
        reviewedStartDate: '2026-11-01',
        reviewedEndDate: '2026-11-30',
      })

      const sql = lastSql()
      expect(sql).toContain('o.managerId = ?')
      expect(sql).toContain('o.teamName = ?')
      expect(sql).toContain('o.status IN (?, ?)')
      expect(sql).toContain("o.productName LIKE ? ESCAPE '!'")
      expect(sql).toContain('o.reviewedAt >= ?')
      expect(sql).toContain('o.reviewedAt < DATE_ADD(?, INTERVAL 1 DAY)')

      const like = '%50!%!_off%'
      expect(lastParams()).toEqual([
        'm_1',
        '团队A',
        'pending',
        'settled',
        like,
        like,
        like,
        like,
        like,
        '2026-11-01 00:00:00',
        '2026-11-30 00:00:00',
        200,
      ])
    })
  })

  describe('重复单合并去重数据访问', () => {
    it('按去重键查询待审核主记录', async () => {
      mockQueryOne.mockResolvedValue({ id: 'o_master', productPrice: '88.50' })

      const master = await findPendingOrderByDedupeKey('key_1')

      // DECIMAL 读取后统一归一为 number；复合码标记归一为布尔；交单标记缺省归一为 false
      expect(master).toEqual({ id: 'o_master', productPrice: 88.5, isCompoundCode: false, submitted: false })
      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).toContain('dedupeKey = ?')
      expect(sql).toContain(`status = 'pending'`)
      expect(mockQueryOne.mock.calls[0][1]).toEqual(['key_1'])
    })

    it('空去重键不查询数据库', async () => {
      expect(await findPendingOrderByDedupeKey('')).toBeNull()
      expect(mockQueryOne).not.toHaveBeenCalled()
    })

    it('复合码订单读取时归一为布尔 true', async () => {
      mockQueryOne.mockResolvedValue({ id: 'o_compound', productPrice: '9.00', isCompoundCode: 1 })

      const master = await findPendingOrderByDedupeKey('key_2')

      expect(master).toEqual({ id: 'o_compound', productPrice: 9, isCompoundCode: true, submitted: false })
    })

    it('复合码 180 秒窗口按账号 + 产品 + 选项 + 客户查询', async () => {
      mockQueryOne.mockResolvedValue(null)

      const result = await findRecentOrderForCompoundWindow({
        userId: 'u1',
        productId: 'p1',
        optionLabel: '中行三方一拖三数据单',
        userName: '张三',
        userPhone: '13800000000',
        withinSeconds: 180,
      })

      expect(result).toBeNull()
      const sql = String(mockQueryOne.mock.calls[0][0])
      expect(sql).toContain('INTERVAL ? SECOND')
      expect(sql).toContain(`status = 'pending'`)
      expect(sql).toContain('userName = ?')
      expect(sql).toContain('userPhone = ?')
      expect(mockQueryOne.mock.calls[0][1]).toEqual([
        'u1',
        'p1',
        '中行三方一拖三数据单',
        '张三',
        '13800000000',
        180,
      ])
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

    it('关键词同时匹配产品、客户与订单号', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ keyword: '1163', pageSize: 10 })

      const sql = String(mockQueryOne.mock.calls[0][0])
      const params = (mockQueryOne.mock.calls[0][1] || []) as unknown[]

      expect(sql).toContain('productName LIKE ?')
      expect(sql).toContain('optionLabel LIKE ?')
      expect(sql).toContain('userName LIKE ?')
      expect(sql).toContain('userPhone LIKE ?')
      expect(sql).toContain('id LIKE ?')
      expect(params.filter(p => p === '%1163%')).toHaveLength(5)
    })

    it('关键词中的 LIKE 通配符会被转义，避免越界匹配', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ keyword: '50%_off', pageSize: 10 })

      const sql = String(mockQueryOne.mock.calls[0][0])
      const params = (mockQueryOne.mock.calls[0][1] || []) as unknown[]

      expect(sql).toContain("ESCAPE '!'")
      expect(params.filter(p => p === '%50!%!_off%')).toHaveLength(5)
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

    it('佣金检索条件（归属/关键词/做单日期/状态/交单标记）AND 叠加', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({
        userId: 'u_1',
        keyword: '张三',
        status: 'approved',
        createdStartDate: '2026-12-01',
        createdEndDate: '2026-12-18',
        submitted: true,
        pageSize: 10,
      })

      const sql = String(mockQueryOne.mock.calls[0][0])
      const params = (mockQueryOne.mock.calls[0][1] || []) as unknown[]

      expect(sql).toContain('userId = ?')
      expect(sql).toContain('status = ?')
      expect(sql).toContain('createdAt >= ?')
      expect(sql).toContain('createdAt < DATE_ADD(?, INTERVAL 1 DAY)')
      expect(sql).toContain('submitted = ?')
      expect(params).toContain('u_1')
      expect(params).toContain('approved')
      // 结束日按北京时间次晨 00:00 开区间，覆盖 12-18 全天
      expect(params).toContain('2026-12-01 00:00:00')
      expect(params).toContain('2026-12-18 00:00:00')
      expect(params).toContain(1)
      expect(params.filter((item) => item === '%张三%')).toHaveLength(5)
    })

    it('交单日期按自然日边界过滤，单日与区间共用同一条件', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 })

      await getOrdersPaginated({ submittedStartDate: '2026-12-05', submittedEndDate: '2026-12-05' })

      const sql = String(mockQueryOne.mock.calls[0][0])
      const params = (mockQueryOne.mock.calls[0][1] || []) as unknown[]

      expect(sql).toContain('submittedAt >= ?')
      expect(sql).toContain('submittedAt < DATE_ADD(?, INTERVAL 1 DAY)')
      expect(params).toContain('2026-12-05 00:00:00')
      // 交单日期不会混入做单/审核时间条件
      expect(sql).not.toContain('createdAt >=')
      expect(sql).not.toContain('reviewedAt')

      mockQueryOne.mockClear()
      await getOrdersPaginated({ submittedStartDate: '2026-12-01', submittedEndDate: '2026-12-05' })

      const rangeParams = (mockQueryOne.mock.calls[0][1] || []) as unknown[]
      expect(rangeParams).toContain('2026-12-01 00:00:00')
      expect(rangeParams).toContain('2026-12-05 00:00:00') // 结束日整天覆盖
    })

    it('orderBy=submittedAt 时按交单时间倒序，默认仍按做单时间倒序', async () => {
      mockQueryOne.mockResolvedValue({ total: 1 })
      mockQuery.mockResolvedValue([])

      await getOrdersPaginated({ submittedStartDate: '2026-12-05', submittedEndDate: '2026-12-05', orderBy: 'submittedAt', pageSize: 10 })
      expect(lastSql()).toContain('ORDER BY submittedAt DESC, id DESC')

      mockQuery.mockClear()
      await getOrdersPaginated({ pageSize: 10 })
      expect(lastSql()).toContain('ORDER BY createdAt DESC')
    })

    it('orderBy=userName 时按姓名 + 手机号 + id 组合键排序，翻页稳定', async () => {
      mockQueryOne.mockResolvedValue({ total: 1 })
      mockQuery.mockResolvedValue([])

      await getOrdersPaginated({ orderBy: 'userName', sortOrder: 'asc', pageSize: 10 })
      expect(lastSql()).toContain('ORDER BY userName ASC, userPhone ASC, id ASC')

      mockQuery.mockClear()
      await getOrdersPaginated({ orderBy: 'userName', sortOrder: 'desc', pageSize: 10 })
      expect(lastSql()).toContain('ORDER BY userName DESC, userPhone DESC, id DESC')

      // 未传方向时默认升序
      mockQuery.mockClear()
      await getOrdersPaginated({ orderBy: 'userName', pageSize: 10 })
      expect(lastSql()).toContain('ORDER BY userName ASC, userPhone ASC, id ASC')
    })

    it('待交单列表显式返回产品名称与选项，客户分组行可展示产品', async () => {
      mockQueryOne.mockResolvedValue({ total: 1 })
      mockQuery.mockResolvedValue([
        {
          id: 'o_1',
          productName: '产品A',
          optionLabel: '选项A',
          userName: '张三',
          userPhone: '13800000000',
          status: 'pending',
          createdAt: '2026-12-14 10:00:00',
        },
      ])

      const result = await getOrdersPaginated({ submitted: false, pageSize: 10 })

      expect(lastSql()).toContain('productName')
      expect(lastSql()).toContain('optionLabel')
      expect(result.list[0].productName).toBe('产品A')
      expect(result.list[0].optionLabel).toBe('选项A')
    })
  })
})
