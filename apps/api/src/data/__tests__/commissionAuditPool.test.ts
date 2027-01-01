import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock 数据库连接层：匹配池与池外补查都只依赖 query/queryOne
vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

import { query, queryOne } from '../../db.js'
import {
  COMMISSION_AUDIT_POOL_LIMIT,
  COMMISSION_AUDIT_SUPPLEMENT_LIMIT,
  readCommissionAuditOrderPool,
  readCommissionAuditOrdersOutsidePool,
} from '../order.js'

const mockQuery = vi.mocked(query)
const mockQueryOne = vi.mocked(queryOne)

function dbRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'order-1',
    productName: '中行三方一拖三数据单',
    optionLabel: '中行三方一拖三数据单',
    userName: '张三',
    userPhone: '13800138000',
    remark: '中泰[卡277576]',
    fundAccount: '',
    productPrice: '100.00',
    productPriceCents: 10000,
    status: 'pending',
    createdAt: '2026-12-01 10:00:00',
    deleted: 0,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('readCommissionAuditOrderPool', () => {
  it('名下订单数超过上限 -> truncated=true，并如实返回上限与总数', async () => {
    mockQuery.mockResolvedValue([dbRow(), dbRow({ id: 'order-2' })])
    mockQueryOne.mockResolvedValue({ total: 5000 })

    const pool = await readCommissionAuditOrderPool('m-1')

    expect(pool.truncated).toBe(true)
    expect(pool.limit).toBe(COMMISSION_AUDIT_POOL_LIMIT)
    expect(pool.total).toBe(5000)
    expect(pool.rows).toHaveLength(2)
    // 池查询仍然是「本人 + 非 merged + 最近 N 单」
    expect(mockQuery.mock.calls[0][1]).toEqual(['m-1', COMMISSION_AUDIT_POOL_LIMIT])
    expect(String(mockQuery.mock.calls[0][0])).toContain('LIMIT ?')
    // 计数查询按 managerId 精确过滤（权限边界）
    expect(mockQueryOne.mock.calls[0][1]).toEqual(['m-1'])
  })

  it('名下订单数未超过上限 -> truncated=false', async () => {
    mockQuery.mockResolvedValue([dbRow(), dbRow({ id: 'order-2' })])
    mockQueryOne.mockResolvedValue({ total: 2 })

    const pool = await readCommissionAuditOrderPool('m-1')

    expect(pool.truncated).toBe(false)
    expect(pool.total).toBe(2)
  })

  it('计数为空（名下没有订单）时按 0 处理，不误判为截断', async () => {
    mockQuery.mockResolvedValue([])
    mockQueryOne.mockResolvedValue(null)

    const pool = await readCommissionAuditOrderPool('m-1')

    expect(pool.total).toBe(0)
    expect(pool.truncated).toBe(false)
  })
})

describe('readCommissionAuditOrdersOutsidePool', () => {
  it('按姓名/手机号/卡号可见段定向补查，并排除已在池内的订单', async () => {
    mockQuery.mockResolvedValue([dbRow({ id: 'old-1' }), dbRow({ id: 'in-pool' })])

    const result = await readCommissionAuditOrdersOutsidePool(
      'm-1',
      {
        nameScopes: [{ name: '鲁*锋', broker: '中泰' }],
        phones: ['137****0485'],
        numbers: ['277576'],
      },
      ['in-pool']
    )

    expect(result.rows.map((row) => row.id)).toEqual(['old-1'])
    expect(result.truncated).toBe(false)

    const sql = String(mockQuery.mock.calls[0][0])
    expect(sql).toContain('managerId = ?')
    expect(sql).toContain("status <> 'merged'")
    expect(sql).toContain('userName LIKE ?')
    expect(sql).toContain('userPhone LIKE ?')
    expect(sql).toContain('fundAccount LIKE ?')
    expect(sql).toContain('remark LIKE ?')
    expect(sql).toContain('id NOT IN (?)')
    expect(sql.indexOf('id NOT IN')).toBeLessThan(sql.indexOf('LIMIT ?'))

    const params = (mockQuery.mock.calls[0][1] as unknown[]) ?? []
    expect(params[0]).toBe('m-1')
    expect(params[1]).toBe('in-pool')
    // 脱敏姓名按首尾可见字收窄，并用截图券商限制宽度
    expect(params).toContain('鲁%锋')
    expect(params).toContain('%中泰%')
    // 手机号可见段按前缀+后缀
    expect(params).toContain('137%0485')
    // 卡号/营业部可见段按包含匹配（备注里常写 `中泰[卡277576]`）
    expect(params).toContain('%277576%')
    expect(params[params.length - 1]).toBe(COMMISSION_AUDIT_SUPPLEMENT_LIMIT)
  })

  it('多券商批次中的短脱敏姓名分别使用本行券商，不套用第一条券商', async () => {
    mockQuery.mockResolvedValue([])

    await readCommissionAuditOrdersOutsidePool('m-1', {
      nameScopes: [
        { name: '鲁*锋', broker: '中泰' },
        { name: '陈*明', broker: '国投' },
      ],
    }, [])

    const params = (mockQuery.mock.calls[0][1] as unknown[]) ?? []
    expect(params).toEqual([
      'm-1',
      '鲁%锋', '%中泰%', '%中泰%',
      '陈%明', '%国投%', '%国投%',
      COMMISSION_AUDIT_SUPPLEMENT_LIMIT,
    ])
  })

  it('没有可用的关键字段时不发起查询（不把整库拉进内存）', async () => {
    const result = await readCommissionAuditOrdersOutsidePool('m-1', { nameScopes: [{ name: '张' }], phones: [], numbers: [] }, [])

    expect(mockQuery).not.toHaveBeenCalled()
    expect(result).toEqual({ rows: [], truncated: false })
  })

  it('补查结果触顶时标记 truncated=true', async () => {
    mockQuery.mockResolvedValue([dbRow({ id: 'a' }), dbRow({ id: 'b' })])

    const result = await readCommissionAuditOrdersOutsidePool('m-1', { nameScopes: [{ name: '张三' }] }, [], 2)

    expect(result.rows).toHaveLength(2)
    expect(result.truncated).toBe(true)
  })
})
