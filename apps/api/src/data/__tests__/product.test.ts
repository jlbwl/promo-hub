import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock 数据库连接层：data/product.ts 与 data/utils.ts（columnExists）均依赖 ../db.js
vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

// Mock 日志：验证降级门禁的 fallback 标记
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// Mock 内存降级存储：降级门禁测试用空表即可覆盖路径选择
vi.mock('../../data-memory.js', () => ({
  readProducts: vi.fn(async () => []),
  readOrders: vi.fn(async () => []),
}))

// 下架出口会联动清理排单队列：这里只验证「是否被调用」，队列本身另有独立测试
vi.mock('../orderQueue.js', () => ({
  removeQueueItemsByProductId: vi.fn(async () => 0),
}))

import { query, queryOne } from '../../db.js'
import logger from '../../utils/logger.js'
import { readProducts as memReadProducts } from '../../data-memory.js'
import { removeQueueItemsByProductId } from '../orderQueue.js'
import {
  updateProduct,
  insertProduct,
  readProducts,
  readProduct,
  incrementProductStock,
  deleteProduct,
  getProductsPaginated,
} from '../product.js'

// 通过 INFORMATION_SCHEMA 查询的参数控制 columnExists 结果：
// params = [tableName, columnName]，仅 categoryId 列视为存在
const mockQueryOne = vi.mocked(queryOne)
const mockQuery = vi.mocked(query)

function setupColumnExists(options: { categoryId?: boolean; categoryNameSnapshot?: boolean } = {}) {
  mockQueryOne.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql.includes('INFORMATION_SCHEMA')) {
      const column = params?.[1]
      if (column === 'categoryId') return options.categoryId ? { COLUMN_NAME: 'categoryId' } : null
      if (column === 'categoryNameSnapshot')
        return options.categoryNameSnapshot ? { COLUMN_NAME: 'categoryNameSnapshot' } : null
      return null
    }
    return null
  })
}

const lastSql = (): string => {
  const calls = mockQuery.mock.calls
  const last = calls[calls.length - 1]
  return String(last?.[0])
}

const lastParams = (): unknown[] => {
  const calls = mockQuery.mock.calls
  const last = calls[calls.length - 1]
  return (last?.[1] as unknown[]) ?? []
}

describe('data/product.ts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockQuery.mockResolvedValue({ affectedRows: 1 })
  })

  describe('updateProduct 动态 UPDATE', () => {
    it('普通字段生成参数化 SET 子句并追加 updatedAt = NOW()', async () => {
      setupColumnExists()
      await updateProduct('p_1', { title: '新产品', price: 199 })

      const sql = lastSql()
      expect(sql).toContain('UPDATE products SET')
      expect(sql).toContain('title = ?')
      expect(sql).toContain('price = ?')
      expect(sql).toContain('updatedAt = NOW()')
      expect(sql).toContain('WHERE id = ?')
      // 参数顺序：SET 值在前（price 后紧跟 priceCents 镜像），id 在最后
      expect(lastParams()).toEqual(['新产品', 199, 19900, 'p_1'])
    })

    it('只改非价格字段时 UPDATE 不触碰价格列（旧产品渠道价保持 NULL）', async () => {
      setupColumnExists()
      await updateProduct('p_1', { title: '新产品' })

      const sql = lastSql()
      expect(sql).not.toContain('channelPrice')
      expect(sql).not.toContain('price = ?')
      expect(lastParams()).toEqual(['新产品', 'p_1'])
    })

    it('写渠道价时同步写分镜像', async () => {
      setupColumnExists()
      await updateProduct('p_1', { channelPrice: 14 })

      const sql = lastSql()
      expect(sql).toContain('channelPrice = ?')
      expect(sql).toContain('channelPriceCents = ?')
      expect(lastParams()).toEqual([14, 1400, 'p_1'])
    })

    it('images/options 字段经 serialize 序列化为 JSON 字符串', async () => {
      setupColumnExists()
      await updateProduct('p_1', { images: ['https://a.png'], options: [{ label: '红' }] })

      expect(lastParams()[0]).toBe(JSON.stringify(['https://a.png']))
      expect(lastParams()[1]).toBe(JSON.stringify([{ label: '红' }]))
    })

    it('publishedAt/offlineAt 经 formatMySQLDateTime 转为北京时间 DATETIME，null 保持 null', async () => {
      setupColumnExists()
      await updateProduct('p_1', {
        publishedAt: '2026-09-29T08:30:00.000Z',
        offlineAt: null,
      })

      expect(lastParams()[0]).toBe('2026-09-29 16:30:00')
      expect(lastParams()[1]).toBeNull()
    })

    it('已有 publishedAt 往返写回保持原值，不再每次编辑减 8 小时', async () => {
      setupColumnExists()
      // mysql2 以 +08:00 读取 DATETIME '2026-11-27 21:30:00' 后得到该 Date 瞬时
      const existingPublishedAt = new Date('2026-11-27T13:30:00.000Z')
      await updateProduct('p_1', { publishedAt: existingPublishedAt })

      expect(lastParams()[0]).toBe('2026-11-27 21:30:00')
    })

    it('prepayRatio 为空写 NULL，0 原样保留（DECIMAL 不能写空串）', async () => {
      setupColumnExists()
      await updateProduct('p_1', { prepayRatio: null })

      expect(lastSql()).toContain('prepayRatio = ?')
      expect(lastParams()).toEqual([null, 'p_1'])

      vi.clearAllMocks()
      mockQuery.mockResolvedValue({ affectedRows: 1 })
      setupColumnExists()
      await updateProduct('p_1', { prepayRatio: 0 })

      expect(lastParams()).toEqual([0, 'p_1'])
    })

    it('布尔字段与 requireName/requirePhone 转换为 1/0', async () => {
      setupColumnExists()
      await updateProduct('p_1', { requireName: true, requirePhone: false })

      expect(lastParams()).toEqual([1, 0, 'p_1'])
    })

    it('null 值普通字段写入空字符串', async () => {
      setupColumnExists()
      await updateProduct('p_1', { offlineReason: null })

      expect(lastParams()).toEqual(['', 'p_1'])
    })

    it('id 与 updatedAt 字段被跳过，不允许更新主键和时间戳', async () => {
      setupColumnExists()
      await updateProduct('p_1', {
        id: 'p_hacked',
        updatedAt: '2026-01-01',
        title: '正常标题',
      } as Record<string, unknown>)

      const sql = lastSql()
      expect(sql).toContain('updatedAt = NOW()')
      // id 仅出现在 WHERE 子句，SET 子句中不含 id/updatedAt 字段
      expect(sql).not.toContain('id = ?,')
      expect(sql).not.toContain('updatedAt = ?')
      expect(lastParams()).toEqual(['正常标题', 'p_1'])
    })

    it('全部字段被跳过时（仅 id/updatedAt）不执行 SQL', async () => {
      setupColumnExists()
      await updateProduct('p_1', { id: 'p_hacked', updatedAt: '2026-01-01' } as Record<string, unknown>)

      expect(mockQuery).not.toHaveBeenCalled()
    })

    it('categoryId 列不存在时跳过该字段', async () => {
      setupColumnExists({ categoryId: false })
      await updateProduct('p_1', { categoryId: 'c_1', title: '标题' })

      expect(lastSql()).not.toContain('categoryId')
      expect(lastParams()).toEqual(['标题', 'p_1'])
    })

    it('categoryId 列存在时正常更新', async () => {
      setupColumnExists({ categoryId: true })
      await updateProduct('p_1', { categoryId: 'c_1' })

      expect(lastSql()).toContain('categoryId = ?')
      expect(lastParams()).toEqual(['c_1', 'p_1'])
    })

    it('空更新对象不执行 SQL', async () => {
      setupColumnExists()
      await updateProduct('p_1', {})

      expect(mockQuery).not.toHaveBeenCalled()
    })

    it('下架出口联动清理排单：状态改为非 published 时移除该产品的队列条目', async () => {
      setupColumnExists()
      await updateProduct('p_1', { status: 'offline' })

      expect(removeQueueItemsByProductId).toHaveBeenCalledWith('p_1')
    })

    it('上架 / 未改状态时不动排单队列', async () => {
      setupColumnExists()
      await updateProduct('p_1', { status: 'published' })
      expect(removeQueueItemsByProductId).not.toHaveBeenCalled()

      await updateProduct('p_1', { title: '只改标题' })
      expect(removeQueueItemsByProductId).not.toHaveBeenCalled()
    })

    it('非白名单字段被过滤，不拼进 SQL', async () => {
      setupColumnExists()
      await updateProduct('p_1', {
        title: '正常标题',
        createdAt: '2026-01-01',
        deleted: 1,
        malicious: 'x',
      })

      const sql = lastSql()
      expect(sql).toContain('title = ?')
      expect(sql).not.toContain('createdAt')
      expect(sql).not.toContain('deleted')
      expect(sql).not.toContain('malicious')
      expect(lastParams()).toEqual(['正常标题', 'p_1'])
    })
  })

  describe('insertProduct', () => {
    it('列数与占位符数一致，categoryId 列存在时纳入插入字段', async () => {
      setupColumnExists({ categoryId: true })
      await insertProduct({
        id: 'p_new',
        title: '测试产品',
        price: 100,
        images: [],
        options: [],
      } as unknown as Parameters<typeof insertProduct>[0])

      const sql = lastSql()
      expect(sql).toContain('INSERT INTO products')
      const columnPart = sql.match(/\(([^)]+)\)/)?.[1] ?? ''
      const columns = columnPart.split(',').map(c => c.trim())
      const placeholderPart = sql.match(/VALUES \(([^)]+)\)/)?.[1] ?? ''
      const placeholders = placeholderPart.split(',').map(p => p.trim())
      expect(columns.length).toBe(placeholders.length)
      expect(columns).toContain('categoryId')
      expect(lastParams()).toContain('p_new')
    })

    it('published 状态时 publishedAt 格式化为北京时间 DATETIME，draft 时为 null', async () => {
      setupColumnExists()
      await insertProduct({
        id: 'p_pub',
        title: '上架产品',
        status: 'published',
        publishedAt: '2026-09-29T08:00:00.000Z',
        images: [],
        options: [],
      } as unknown as Parameters<typeof insertProduct>[0])
      expect(lastParams()).toContain('2026-09-29 16:00:00')

      mockQuery.mockClear()
      await insertProduct({
        id: 'p_draft',
        title: '草稿产品',
        status: 'draft',
        publishedAt: '2026-09-29T08:00:00.000Z',
        images: [],
        options: [],
      } as unknown as Parameters<typeof insertProduct>[0])
      expect(lastParams()).toContain(null)
    })
  })

  describe('行读取映射', () => {
    const mockRow = {
      id: 'p_1',
      title: '产品',
      price: '99.9',
      originalPrice: null,
      prepayRatio: '30.00',
      stock: '5',
      requireName: 1,
      requirePhone: 0,
      images: '["https://a.png"]',
      options: null,
    }

    it('readProducts 将字符串数字转 Number、JSON 列反序列化、0/1 转 boolean', async () => {
      setupColumnExists()
      mockQueryOne.mockReset()
      mockQuery.mockResolvedValue([mockRow])

      const result = await readProducts()
      expect(result).toHaveLength(1)
      const p = result[0]
      expect(p.price).toBe(99.9)
      expect(p.stock).toBe(5)
      expect(p.originalPrice).toBe(0)
      expect(p.prepayRatio).toBe(30)
      expect(p.requireName).toBe(true)
      expect(p.requirePhone).toBe(false)
      expect(p.images).toEqual(['https://a.png'])
      expect(p.options).toEqual([])
    })

    it('readProduct 不存在时返回 null', async () => {
      setupColumnExists()
      mockQueryOne.mockResolvedValue(null)

      const result = await readProduct('p_missing')
      expect(result).toBeNull()
    })
  })

  describe('库存与删除', () => {
    it('incrementProductStock 使用 COALESCE 原子自增', async () => {
      await incrementProductStock('p_1', -2)

      expect(mockQuery).toHaveBeenCalledTimes(1)
      expect(lastSql()).toContain('stock = COALESCE(stock, 0) + ?')
      expect(lastParams()).toEqual([-2, 'p_1'])
    })

    it('deleteProduct 执行物理删除', async () => {
      await deleteProduct('p_1')

      expect(lastSql()).toBe('DELETE FROM products WHERE id = ?')
      expect(lastParams()).toEqual(['p_1'])
    })
  })

  describe('getProductsPaginated 排序', () => {
    it('经理端按已发布优先 + 最后编辑时间倒序', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 } as never)
      mockQuery.mockResolvedValue([])

      await getProductsPaginated({ managerId: 'm1', page: 1, pageSize: 10 })

      const sql = lastSql()
      expect(sql).toContain("WHEN 'published' THEN 0")
      expect(sql).toContain("WHEN 'draft' THEN 1")
      expect(sql).toContain("WHEN 'offline' THEN 2")
      expect(sql).toContain("WHEN 'admin_offline' THEN 3")
      expect(sql).toContain('updatedAt DESC')
      // 计数查询与列表查询共用同一 WHERE，总数不受排序影响
      const countSql = String(mockQueryOne.mock.calls[0]?.[0])
      expect(countSql).toContain('SELECT COUNT(1) as total FROM products WHERE managerId = ?')
    })

    it('关键词转义 LIKE 通配符并按字面匹配', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 } as never)
      mockQuery.mockResolvedValue([])

      await getProductsPaginated({ keyword: '50%_off!', status: 'published', page: 1, pageSize: 10 })

      const countSql = String(mockQueryOne.mock.calls[0]?.[0])
      const countParams = (mockQueryOne.mock.calls[0]?.[1] || []) as unknown[]
      expect(countSql).toContain("REPLACE(title, ?, '') LIKE ? ESCAPE '!'")
      expect(countParams).toContain('%50!%!_off!!%')
    })

    it('搜「限三」先剔除「不限三」再匹配，不命中否定写法', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 } as never)
      mockQuery.mockResolvedValue([])

      await getProductsPaginated({ keyword: '限三', status: 'published', page: 1, pageSize: 10 })

      const countSql = String(mockQueryOne.mock.calls[0]?.[0])
      const countParams = (mockQueryOne.mock.calls[0]?.[1] || []) as unknown[]
      expect(countSql).toContain("REPLACE(title, ?, '') LIKE ? ESCAPE '!'")
      expect(countSql).toContain("REPLACE(description, ?, '') LIKE ? ESCAPE '!'")
      expect(countParams).toEqual(['published', '不限三', '%限三%', '不限三', '%限三%'])
    })

    it('搜「不限三」保持原样包含匹配，仍能命中带否定前缀的产品', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 } as never)
      mockQuery.mockResolvedValue([])

      await getProductsPaginated({ keyword: '不限三', status: 'published', page: 1, pageSize: 10 })

      const countSql = String(mockQueryOne.mock.calls[0]?.[0])
      const countParams = (mockQueryOne.mock.calls[0]?.[1] || []) as unknown[]
      expect(countSql).toContain("title LIKE ? ESCAPE '!'")
      expect(countSql).not.toContain('REPLACE(')
      expect(countParams).toEqual(['published', '%不限三%', '%不限三%'])
    })

    it('销量只统计已通过/待发放/已结算订单', async () => {
      mockQueryOne.mockResolvedValue({ total: 1 } as never)
      mockQuery.mockResolvedValueOnce([
        {
          id: 'p1',
          title: '产品A',
          price: '10',
          originalPrice: '0',
          stock: 3,
          requireName: 0,
          requirePhone: 0,
          images: '[]',
          options: '[]',
          status: 'published',
        },
      ])
      mockQuery.mockResolvedValueOnce([{ productId: 'p1', salesCount: 2 }])

      const result = await getProductsPaginated({ page: 1, pageSize: 10 })

      const salesSql = lastSql()
      expect(salesSql).toContain("status IN ('approved','pending_payment','settled')")
      expect(result.list[0]?.sales).toBe(2)
    })

    it('非经理端（用户端）保持发布时间倒序不变', async () => {
      mockQueryOne.mockResolvedValue({ total: 0 } as never)
      mockQuery.mockResolvedValue([])

      await getProductsPaginated({ status: 'published', page: 1, pageSize: 10 })

      const sql = lastSql()
      expect(sql).toContain('ORDER BY COALESCE(publishedAt, createdAt) DESC')
      expect(sql).not.toContain('CASE status')
    })
  })

  describe('getProductsPaginated 降级门禁（P1 修复）', () => {
    it('V2-1/V2-4 生产模式：DB 错误直接抛错，不进入内存降级，日志标记 disabled_prod', async () => {
      const prev = process.env.NODE_ENV
      process.env.NODE_ENV = 'production'
      try {
        mockQueryOne.mockRejectedValueOnce(new Error('db down'))

        await expect(getProductsPaginated({ page: 1, pageSize: 10 })).rejects.toThrow('db down')

        // 未触碰降级存储
        expect(vi.mocked(memReadProducts)).not.toHaveBeenCalled()
        // 错误日志带生产禁用降级标记
        expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
          '[产品查询] 数据库错误:',
          expect.objectContaining({ fallback: 'disabled_prod' })
        )
      } finally {
        process.env.NODE_ENV = prev
      }
    })

    it('V2-3 非生产模式：DB 错误仍降级到内存存储，日志标记 memory', async () => {
      mockQueryOne.mockRejectedValueOnce(new Error('db down'))

      const result = await getProductsPaginated({ page: 1, pageSize: 10 })

      expect(result).toEqual({ list: [], total: 0 })
      expect(vi.mocked(memReadProducts)).toHaveBeenCalled()
      expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
        '[产品查询] 数据库错误:',
        expect.objectContaining({ fallback: 'memory' })
      )
    })

    it('降级到内存存储时同样不把「不限三」算进「限三」', async () => {
      mockQueryOne.mockRejectedValueOnce(new Error('db down'))
      vi.mocked(memReadProducts).mockResolvedValueOnce([
        { id: 'p1', title: '不限三养老年金', description: '', status: 'published', price: 100 },
        { id: 'p2', title: '限三养老年金', description: '', status: 'published', price: 100 },
        { id: 'p3', title: '不限制3户产品', description: '', status: 'published', price: 100 },
      ] as never)

      const result = await getProductsPaginated({ keyword: '限三', page: 1, pageSize: 10 })

      expect(result.list.map((product) => product.id)).toEqual(['p2'])
    })
  })
})
