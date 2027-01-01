import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 佣金 AI 审单：匹配池截断 + 池外精确补查
 *
 * 线上问题：匹配池固定只取最近 2000 单，池外历史订单会被静默报成「未命中」。
 * 这里用粘贴导入通道（不经过 OCR）覆盖三个必须成立的行为：
 * 1) 池被截断时结果里带 poolTruncated 与批次警告；
 * 2) 池外精确补查命中的订单参与原有匹配规则，行变成「唯一命中」；
 * 3) 补查不到时仍然如实报「未命中」，并在原因里写明匹配范围受限。
 */
const dataMock = vi.hoisted(() => ({
  readOrder: vi.fn(),
  readCommissionAuditOrderPool: vi.fn(),
  readCommissionAuditOrdersOutsidePool: vi.fn(),
}))

const cacheMock = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  setNX: vi.fn(),
  delete: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMock)
vi.mock('../OrderService.js', () => ({ orderService: {} }))
vi.mock('../cache/index.js', () => ({ getCacheService: () => cacheMock }))
vi.mock('../AliyunOcrService.js', () => ({
  isAliyunOcrConfigured: () => false,
  recognizeRowText: vi.fn(),
  recognizeTableGrids: vi.fn(),
}))
vi.mock('../../utils/redisLock.js', () => ({ withRedisLock: vi.fn() }))
vi.mock('../../utils/commissionAuditStorage.js', () => ({
  hashImage: vi.fn(),
  saveCommissionAuditImage: vi.fn(),
}))
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), logError: vi.fn() },
}))

import { commissionAuditService } from '../CommissionAuditService.js'

/** 渠道「合格数据清单」的一段粘贴文本（姓名/号码明文，带表头） */
const PASTE_TEXT = ['证券名称\t姓名\t号码\t数据反馈', '中泰证券\t张三\t13800138000\t合格'].join('\n')

function orderRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'order-old-1',
    productName: '中行三方一拖三数据单',
    optionLabel: '中行三方一拖三数据单',
    userName: '张三',
    userPhone: '13800138000',
    remark: '',
    fundAccount: '',
    productPrice: 100,
    status: 'pending',
    createdAt: '2026-06-01 10:00:00',
    deleted: false,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  cacheMock.get.mockResolvedValue(null)
  cacheMock.set.mockResolvedValue(true)
})

describe('佣金 AI 审单匹配池', () => {
  it('池被截断且池外补查命中 -> poolTruncated=true、补查记录按原规则命中', async () => {
    dataMock.readCommissionAuditOrderPool.mockResolvedValue({
      rows: [],
      total: 5000,
      limit: 2000,
      truncated: true,
    })
    dataMock.readCommissionAuditOrdersOutsidePool.mockResolvedValue({
      rows: [orderRow()],
      truncated: false,
    })

    const result = await commissionAuditService.analyzeText({ managerId: 'm-1', text: PASTE_TEXT })

    expect(result.poolTruncated).toBe(true)
    expect(result.pool.total).toBe(5000)
    expect(result.pool.limit).toBe(2000)
    expect(result.pool.supplemented).toBe(1)
    expect(result.rows[0].status).toBe('matched')
    expect(result.rows[0].orderId).toBe('order-old-1')
    expect(result.rows[0].matchedFields).toContain('手机号')
    expect(result.warnings.some((item) => item.includes('匹配范围受限'))).toBe(true)

    // 补查必须排除池内已有订单，避免重复候选
    expect(dataMock.readCommissionAuditOrdersOutsidePool).toHaveBeenCalledTimes(1)
  })

  it('池被截断但池外补查不到 -> 仍如实报未命中，并写明匹配范围受限', async () => {
    dataMock.readCommissionAuditOrderPool.mockResolvedValue({
      rows: [],
      total: 5000,
      limit: 2000,
      truncated: true,
    })
    dataMock.readCommissionAuditOrdersOutsidePool.mockResolvedValue({ rows: [], truncated: false })

    const result = await commissionAuditService.analyzeText({ managerId: 'm-1', text: PASTE_TEXT })

    expect(result.poolTruncated).toBe(true)
    expect(result.pool.supplemented).toBe(0)
    expect(result.rows[0].status).toBe('not_found')
    expect(result.rows[0].reason).toContain('匹配池只覆盖最近 2000 单')
    expect(result.rows[0].reason).toContain('共 5000 单')
  })

  it('池未截断 -> poolTruncated=false，且不发起池外补查', async () => {
    dataMock.readCommissionAuditOrderPool.mockResolvedValue({
      rows: [orderRow()],
      total: 1,
      limit: 2000,
      truncated: false,
    })

    const result = await commissionAuditService.analyzeText({ managerId: 'm-1', text: PASTE_TEXT })

    expect(result.poolTruncated).toBe(false)
    expect(result.pool.supplemented).toBe(0)
    expect(dataMock.readCommissionAuditOrdersOutsidePool).not.toHaveBeenCalled()
    expect(result.rows[0].status).toBe('matched')
    expect(result.warnings.some((item) => item.includes('匹配范围受限'))).toBe(false)
  })
})
