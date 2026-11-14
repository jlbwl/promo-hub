import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock 内存数据读写层：避免测试读取/写入真实 data 目录
vi.mock('../_shared.js', () => ({
  readFileData: vi.fn(),
  writeFileData: vi.fn(),
}))

import { readFileData } from '../_shared.js'
import { getOrdersPaginated } from '../orders.js'

const mockReadFileData = vi.mocked(readFileData)

const createOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o_1',
  userId: '',
  productId: 'p_1',
  // 通用名称与具体产品名分别落在 productName / optionLabel
  productName: '平安不限三任意卡-数据',
  optionLabel: '平安不限三任意卡-1163',
  userName: '吴丽娟',
  userPhone: '19100006286',
  productPrice: 12,
  status: 'pending',
  teamName: '',
  createdAt: '2026-11-12 11:25:00',
  deleted: 0,
  ...overrides,
}) as never

describe('data-memory getOrdersPaginated 审核日期筛选', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const withReviewedAt = (id: string, reviewedAt?: string) =>
    createOrder({ id, reviewedAt })

  const ids = (list: { id?: string }[]) => list.map((o) => o.id)

  it('单日筛选只命中当天审核的订单', async () => {
    mockReadFileData.mockReturnValue([
      withReviewedAt('same_day', '2026-11-12 09:00:00'),
      withReviewedAt('prev_day', '2026-11-11 23:59:59'),
      withReviewedAt('next_day', '2026-11-13 00:00:00'),
    ])

    const result = await getOrdersPaginated({ reviewedStartDate: '2026-11-12', reviewedEndDate: '2026-11-12' })

    expect(result.total).toBe(1)
    expect(ids(result.list)).toEqual(['same_day'])
  })

  it('区间筛选包含起止自然日', async () => {
    mockReadFileData.mockReturnValue([
      withReviewedAt('start_boundary', '2026-11-10 00:00:00'),
      withReviewedAt('inside', '2026-11-11 12:30:00'),
      withReviewedAt('end_boundary', '2026-11-12 23:59:59'),
      withReviewedAt('out_of_range', '2026-11-13 00:00:00'),
    ])

    const result = await getOrdersPaginated({ reviewedStartDate: '2026-11-10', reviewedEndDate: '2026-11-12' })

    expect(result.total).toBe(3)
    expect(ids(result.list).sort()).toEqual(['end_boundary', 'inside', 'start_boundary'])
  })

  it('无审核时间的历史订单不会命中审核日期筛选', async () => {
    mockReadFileData.mockReturnValue([
      withReviewedAt('no_reviewed_at', undefined),
      withReviewedAt('empty_reviewed_at', ''),
      withReviewedAt('matched', '2026-11-12 10:00:00'),
    ])

    const result = await getOrdersPaginated({ reviewedStartDate: '2026-11-12', reviewedEndDate: '2026-11-12' })

    expect(result.total).toBe(1)
    expect(ids(result.list)).toEqual(['matched'])
  })
})

describe('data-memory getOrdersPaginated 做单日期筛选', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const withCreatedAt = (id: string, createdAt: string, overrides: Record<string, unknown> = {}) =>
    createOrder({ id, createdAt, ...overrides })

  const ids = (list: { id?: string }[]) => list.map((o) => o.id)

  it('单日筛选整天覆盖：00:00:00 与 23:59:59 都命中，相邻日不命中', async () => {
    mockReadFileData.mockReturnValue([
      withCreatedAt('start_of_day', '2026-11-12 00:00:00'),
      withCreatedAt('end_of_day', '2026-11-12 23:59:59'),
      withCreatedAt('prev_day', '2026-11-11 23:59:59'),
      withCreatedAt('next_day', '2026-11-13 00:00:00'),
    ])

    const result = await getOrdersPaginated({ createdStartDate: '2026-11-12', createdEndDate: '2026-11-12' })

    expect(result.total).toBe(2)
    expect(ids(result.list).sort()).toEqual(['end_of_day', 'start_of_day'])
  })

  it('区间筛选包含起止自然日', async () => {
    mockReadFileData.mockReturnValue([
      withCreatedAt('start_boundary', '2026-11-10 00:00:00'),
      withCreatedAt('inside', '2026-11-11 12:30:00'),
      withCreatedAt('end_boundary', '2026-11-12 23:59:59'),
      withCreatedAt('out_of_range', '2026-11-13 00:00:00'),
    ])

    const result = await getOrdersPaginated({ createdStartDate: '2026-11-10', createdEndDate: '2026-11-12' })

    expect(result.total).toBe(3)
    expect(ids(result.list).sort()).toEqual(['end_boundary', 'inside', 'start_boundary'])
  })

  it('与状态、审核日期条件叠加，互不干扰', async () => {
    mockReadFileData.mockReturnValue([
      withCreatedAt('match', '2026-11-10 00:00:00', { status: 'pending', reviewedAt: '2026-11-12 09:00:00' }),
      withCreatedAt('wrong_status', '2026-11-12 23:59:59', { status: 'approved', reviewedAt: '2026-11-12 09:00:00' }),
      withCreatedAt('out_of_created', '2026-11-13 00:00:00', { status: 'pending', reviewedAt: '2026-11-12 09:00:00' }),
      withCreatedAt('out_of_reviewed', '2026-11-12 10:00:00', { status: 'pending', reviewedAt: '2026-11-13 00:00:00' }),
    ])

    const result = await getOrdersPaginated({
      status: 'pending',
      reviewedStartDate: '2026-11-12',
      reviewedEndDate: '2026-11-12',
      createdStartDate: '2026-11-10',
      createdEndDate: '2026-11-12',
    })

    expect(result.total).toBe(1)
    expect(ids(result.list)).toEqual(['match'])
  })

  it('未传做单日期时不参与过滤', async () => {
    mockReadFileData.mockReturnValue([
      withCreatedAt('a', '2026-11-01 10:00:00'),
      withCreatedAt('b', '2026-12-01 10:00:00'),
    ])

    const result = await getOrdersPaginated({})

    expect(result.total).toBe(2)
  })
})

describe('data-memory getOrdersPaginated 关键词模糊匹配', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('片段关键词同时命中具体产品名（optionLabel）与通用产品名（productName）', async () => {
    mockReadFileData.mockReturnValue([createOrder()])

    const bySpecificName = await getOrdersPaginated({ keyword: '1163' })
    const byGenericName = await getOrdersPaginated({ keyword: '数据' })
    const notMatched = await getOrdersPaginated({ keyword: '9999' })

    expect(bySpecificName.total).toBe(1)
    expect(byGenericName.total).toBe(1)
    expect(notMatched.total).toBe(0)
  })
})

describe('data-memory getOrdersPaginated 多状态筛选', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const withStatus = (id: string, status: string) => createOrder({ id, status })
  const ids = (list: { id?: string }[]) => list.map((o) => o.id)

  it('逗号分隔的待发放组合返回 approved + pending_payment 并集', async () => {
    mockReadFileData.mockReturnValue([
      withStatus('approved', 'approved'),
      withStatus('pending_payment', 'pending_payment'),
      withStatus('pending', 'pending'),
      withStatus('settled', 'settled'),
      withStatus('rejected', 'rejected'),
    ])

    const result = await getOrdersPaginated({ status: 'approved,pending_payment' })

    expect(result.total).toBe(2)
    expect(ids(result.list)).toEqual(['approved', 'pending_payment'])
  })

  it('单状态筛选行为保持不变', async () => {
    mockReadFileData.mockReturnValue([
      withStatus('approved', 'approved'),
      withStatus('pending_payment', 'pending_payment'),
    ])

    const approved = await getOrdersPaginated({ status: 'approved' })
    const pendingPayment = await getOrdersPaginated({ status: 'pending_payment' })

    expect(ids(approved.list)).toEqual(['approved'])
    expect(ids(pendingPayment.list)).toEqual(['pending_payment'])
  })
})

describe('data-memory 重复单合并去重口径', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const ids = (list: { id?: string }[]) => list.map((o) => o.id)

  it('被合并掉的 merged 记录不出现在列表、统计与用户筛选项来源中', async () => {
    mockReadFileData.mockReturnValue([
      createOrder({ id: 'master', mergedCount: 1 }),
      createOrder({ id: 'merged_row', status: 'merged', mergedIntoId: 'master' }),
    ])

    const list = await getOrdersPaginated({})
    expect(ids(list.list)).toEqual(['master'])
    expect(list.total).toBe(1)
  })

  it('onlyDuplicate 新语义：只返回被合并过的主记录', async () => {
    mockReadFileData.mockReturnValue([
      createOrder({ id: 'merged_master', mergedCount: 2 }),
      createOrder({ id: 'plain_pending', mergedCount: 0 }),
      createOrder({ id: 'merged_row', status: 'merged', mergedIntoId: 'merged_master' }),
    ])

    const result = await getOrdersPaginated({ onlyDuplicate: true })

    expect(result.total).toBe(1)
    expect(ids(result.list)).toEqual(['merged_master'])
  })

  it('onlyDuplicate 可与状态、关键词条件叠加', async () => {
    mockReadFileData.mockReturnValue([
      createOrder({ id: 'match', mergedCount: 1, status: 'pending', userName: '张三' }),
      createOrder({ id: 'wrong_status', mergedCount: 1, status: 'approved', userName: '张三' }),
      createOrder({ id: 'wrong_keyword', mergedCount: 1, status: 'pending', userName: '李四' }),
    ])

    const result = await getOrdersPaginated({ onlyDuplicate: true, status: 'pending', keyword: '张三' })

    expect(result.total).toBe(1)
    expect(ids(result.list)).toEqual(['match'])
  })

  it('没有合并记录时不报错且返回空列表', async () => {
    mockReadFileData.mockReturnValue([createOrder({ id: 'plain', mergedCount: 0 })])

    const result = await getOrdersPaginated({ onlyDuplicate: true })

    expect(result.total).toBe(0)
    expect(result.list).toEqual([])
  })
})
