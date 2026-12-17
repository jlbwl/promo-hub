import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { DeletionBlocker } from '@promo/shared'
import { orderService } from '../OrderService.js'

vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

// Mock 数据层：撤销相关三个函数 + OrderService 其余引用占位（本文件不涉及其调用路径）
vi.mock('../../data/index.js', () => ({
  readUser: vi.fn(),
  readProducts: vi.fn(),
  readOrders: vi.fn(),
  readOrder: vi.fn(),
  getOrdersPaginated: vi.fn(),
  insertOrder: vi.fn(),
  readDeletedOrders: vi.fn(),
  restoreOrder: vi.fn(),
  restoreOrderStockTx: vi.fn(),
  purgeOrderTx: vi.fn(),
  readProduct: vi.fn(),
  readCommissionByOrderId: vi.fn(),
  updateOrder: vi.fn(),
  applyOrderReview: vi.fn(),
  applyOrderSettlement: vi.fn(),
  updateOrderIfStatus: vi.fn(),
  findPendingOrderByDedupeKey: vi.fn(),
  findRecentOrderForCompoundWindow: vi.fn(),
  findDuplicateOrder: vi.fn(),
  incrementOrderMergedCount: vi.fn(),
  applyOrderMerge: vi.fn(),
  insertCommissionSnapshotTx: vi.fn(),
  completeOrderTx: vi.fn(),
  rejectOrderSettlementTx: vi.fn(),
  readMergedOrders: vi.fn(),
  markOrdersSubmitted: vi.fn(),
  softDeleteStaleUnsubmittedOrders: vi.fn(),
  readSubmissionSummary: vi.fn(),
  saveUserOrderRemark: vi.fn(),
  readOrdersForRevoke: vi.fn(),
  revokeSubmittedOrdersTx: vi.fn(),
  readOrderReceiptsByOrderIds: vi.fn(),
}))

// 资金/审核阻断口径由删单守卫提供，这里只按需返回命中标签
vi.mock('../DeletionGuardService.js', () => ({
  getOrderDeletionBlockers: vi.fn(async () => new Map<string, DeletionBlocker[]>()),
  ORDER_FINANCIAL_REFERENCES: [],
}))

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

import {
  readOrderReceiptsByOrderIds,
  readOrdersForRevoke,
  revokeSubmittedOrdersTx,
} from '../../data/index.js'
import { getOrderDeletionBlockers } from '../DeletionGuardService.js'

const mockReadCandidates = vi.mocked(readOrdersForRevoke)
const mockRevokeTx = vi.mocked(revokeSubmittedOrdersTx)
const mockReceipts = vi.mocked(readOrderReceiptsByOrderIds)
const mockBlockers = vi.mocked(getOrderDeletionBlockers)

/** 候选订单最小视图：判定只用这些列 */
const candidate = (
  id: string,
  overrides: Partial<Awaited<ReturnType<typeof readOrdersForRevoke>>[number]> = {}
) => ({
  id,
  status: 'pending' as const,
  submitted: true,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  mockReadCandidates.mockResolvedValue([])
  mockRevokeTx.mockResolvedValue(0)
  mockReceipts.mockResolvedValue(new Map())
  mockBlockers.mockResolvedValue(new Map())
})

describe('OrderService 一键撤销交单', () => {
  it('整页批量撤销：全部符合条件时一次事务撤销，无跳过', async () => {
    mockReadCandidates.mockResolvedValue([candidate('o_1'), candidate('o_2'), candidate('o_3')])
    mockRevokeTx.mockResolvedValue(3)

    const result = await orderService.revokeAllSubmittedOrders('u_1', ['o_1', 'o_2', 'o_3'])

    // 整批一次性交给数据层事务，不逐单往返
    expect(mockRevokeTx).toHaveBeenCalledTimes(1)
    expect(mockRevokeTx).toHaveBeenCalledWith('u_1', ['o_1', 'o_2', 'o_3'])
    expect(result).toEqual({ revoked: 3, skipped: 0, skippedReasons: [] })
  })

  it('部分不符合条件：未交单/已收单/资金流程/不存在逐单跳过并说明原因', async () => {
    mockReadCandidates.mockResolvedValue([
      candidate('o_1'),
      candidate('o_2'),
      candidate('o_3', { submitted: false }),
      candidate('o_4'),
    ])
    mockReceipts.mockResolvedValue(
      new Map([['o_2', { orderId: 'o_2', markedBy: 'a', markedByName: '管理员', markedAt: '' }]])
    )
    mockBlockers.mockResolvedValue(
      new Map([['o_4', [{ label: '结算明细', count: 1 }]]])
    )
    mockRevokeTx.mockResolvedValue(1)

    const result = await orderService.revokeAllSubmittedOrders('u_1', [
      'o_1',
      'o_2',
      'o_3',
      'o_4',
      'o_missing',
    ])

    // 资金流程中的单不进入撤销批次
    expect(mockRevokeTx).toHaveBeenCalledWith('u_1', ['o_1'])
    expect(result.revoked).toBe(1)
    expect(result.skipped).toBe(4)
    expect(result.skippedReasons).toEqual([
      { reason: '未交单', count: 1, orderIds: ['o_3'] },
      { reason: '订单不存在或已删除', count: 1, orderIds: ['o_missing'] },
      { reason: '已收单，不可撤销', count: 1, orderIds: ['o_2'] },
      { reason: '已进入结算流程', count: 1, orderIds: ['o_4'] },
    ])
  })

  it('审核痕迹（已审核驳回）同样拦截，不静默撤销', async () => {
    mockReadCandidates.mockResolvedValue([candidate('o_1')])
    mockBlockers.mockResolvedValue(new Map([['o_1', [{ label: '已审核驳回', count: 0 }]]]))
    mockRevokeTx.mockResolvedValue(0)

    const result = await orderService.revokeAllSubmittedOrders('u_1', ['o_1'])

    expect(mockRevokeTx).toHaveBeenCalledWith('u_1', [])
    expect(result.revoked).toBe(0)
    expect(result.skippedReasons).toEqual([
      { reason: '已审核驳回', count: 1, orderIds: ['o_1'] },
    ])
  })

  it('重复点击幂等：订单已是未交单，成功数为 0 且全部按未交单跳过', async () => {
    mockReadCandidates.mockResolvedValue([
      candidate('o_1', { submitted: false }),
      candidate('o_2', { submitted: false }),
    ])

    const result = await orderService.revokeAllSubmittedOrders('u_1', ['o_1', 'o_2'])

    expect(mockRevokeTx).toHaveBeenCalledWith('u_1', [])
    expect(result.revoked).toBe(0)
    expect(result.skipped).toBe(2)
    expect(result.skippedReasons).toEqual([
      { reason: '未交单', count: 2, orderIds: ['o_1', 'o_2'] },
    ])
  })

  it('判定后落库前状态变化：撤销条数少于候选时归入「状态已变化」，不虚报成功数', async () => {
    mockReadCandidates
      // 第一次读候选：两单都可撤销
      .mockResolvedValueOnce([candidate('o_1'), candidate('o_2')])
      // 事务内复核后：o_2 仍是已交单（期间被收单），实际只撤销了 o_1
      .mockResolvedValueOnce([candidate('o_1', { submitted: false }), candidate('o_2')])
    mockRevokeTx.mockResolvedValue(1)

    const result = await orderService.revokeAllSubmittedOrders('u_1', ['o_1', 'o_2'])

    expect(result.revoked).toBe(1)
    expect(result.skippedReasons).toEqual([
      { reason: '状态已变化，未撤销', count: 1, orderIds: ['o_2'] },
    ])
    // 成功数 + 跳过数 = 请求数，账目自洽
    expect(result.revoked + result.skipped).toBe(2)
  })

  it('空 ID 列表直接拒绝，不触达数据层', async () => {
    await expect(orderService.revokeAllSubmittedOrders('u_1', [])).rejects.toThrow(
      '请选择要撤销的订单'
    )
    expect(mockReadCandidates).not.toHaveBeenCalled()
    expect(mockRevokeTx).not.toHaveBeenCalled()
  })

  it('重复 ID 去重后只判定一次', async () => {
    mockReadCandidates.mockResolvedValue([candidate('o_1')])
    mockRevokeTx.mockResolvedValue(1)

    await orderService.revokeAllSubmittedOrders('u_1', ['o_1', 'o_1'])

    expect(mockRevokeTx).toHaveBeenCalledWith('u_1', ['o_1'])
  })
})

describe('单条撤回与一键撤销同一守卫', () => {
  it('同一批订单两条通道结果一致：撤销数、跳过数与原因完全相同', async () => {
    mockReadCandidates.mockResolvedValue([candidate('o_1'), candidate('o_2'), candidate('o_3')])
    mockReceipts.mockResolvedValue(
      new Map([['o_2', { orderId: 'o_2', markedBy: 'a', markedByName: '管理员', markedAt: '' }]])
    )
    mockBlockers.mockResolvedValue(new Map([['o_3', [{ label: '已审核驳回', count: 0 }]]]))
    mockRevokeTx.mockResolvedValue(1)

    const revoked = await orderService.revokeAllSubmittedOrders('u_1', ['o_1', 'o_2', 'o_3'])
    const unsubmitted = await orderService.unsubmitOrders('u_1', ['o_1', 'o_2', 'o_3'])

    expect(unsubmitted.updated).toBe(revoked.revoked)
    expect(unsubmitted.skipped).toBe(revoked.skipped)
    expect(unsubmitted.skippedReasons).toEqual(revoked.skippedReasons)
    expect(unsubmitted.skippedReceived).toBe(1)
    // 只有未收单、未审核的 o_1 能撤回，两条通道都只交这一单进事务
    expect(mockRevokeTx).toHaveBeenLastCalledWith('u_1', ['o_1'])
  })

  it('已审核驳回的单在单条撤回通道同样被拦截，不再出现折不掉的待收单', async () => {
    mockReadCandidates.mockResolvedValue([
      candidate('o_1', { reviewedAt: '2026-12-16 10:00:00', rejectReason: '推广无效' }),
    ])
    mockBlockers.mockResolvedValue(new Map([['o_1', [{ label: '已审核驳回', count: 0 }]]]))

    const result = await orderService.unsubmitOrders('u_1', ['o_1'])

    expect(mockRevokeTx).toHaveBeenCalledWith('u_1', [])
    expect(result.updated).toBe(0)
    expect(result.skippedReceived).toBe(0)
    expect(result.skippedReasons).toEqual([
      { reason: '已审核驳回', count: 1, orderIds: ['o_1'] },
    ])
  })

  it('已收单的单两条通道都按「已收单，不可撤销」跳过，不写库', async () => {
    mockReadCandidates.mockResolvedValue([candidate('o_1')])
    mockReceipts.mockResolvedValue(
      new Map([['o_1', { orderId: 'o_1', markedBy: 'a', markedByName: '管理员', markedAt: '' }]])
    )

    const result = await orderService.unsubmitOrders('u_1', ['o_1'])

    // 空批次交给事务层自然返回 0 行，不落任何更新
    expect(mockRevokeTx).toHaveBeenCalledWith('u_1', [])
    expect(result.updated).toBe(0)
    expect(result.skippedReceived).toBe(1)
    expect(result.skippedReasons).toEqual([
      { reason: '已收单，不可撤销', count: 1, orderIds: ['o_1'] },
    ])
  })
})
