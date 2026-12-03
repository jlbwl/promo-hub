import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMock = vi.hoisted(() => ({
  queryOne: vi.fn(),
  updateProduct: vi.fn(),
  findProductListingRequestById: vi.fn(),
  findPendingListingRequestByProductId: vi.fn(),
  upsertPendingListingRequest: vi.fn(),
  listProductListingRequests: vi.fn(),
  countProductListingRequests: vi.fn(),
  countPendingListingRequests: vi.fn(),
  reviewProductListingRequest: vi.fn(),
}))

const cacheMock = vi.hoisted(() => ({
  delete: vi.fn(async () => undefined),
  deletePattern: vi.fn(async () => undefined),
}))

vi.mock('../../data/index.js', () => dataMock)

vi.mock('../cache/index.js', () => ({
  CacheKeys: { PRODUCT_DETAIL: (id: string) => `product:${id}` },
  getCacheService: () => cacheMock,
}))

vi.mock('../../utils/logger.js', () => ({
  default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

import { productListingRequestService } from '../ProductListingRequestService.js'

const pendingRequest = {
  id: 'plr_1',
  productId: 'p1',
  productTitle: '测试商品',
  managerId: 'm1',
  managerName: '张经理',
  status: 'pending',
  requestNote: '',
  adminRemark: '',
  handledBy: '',
  handledAt: null,
  createdAt: '2026-12-03 10:00:00',
  updatedAt: '2026-12-03 10:00:00',
}

describe('ProductListingRequestService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('提交时快照经理名称并复用 pending 工单', async () => {
    dataMock.queryOne.mockResolvedValueOnce({ name: '张经理' })
    dataMock.upsertPendingListingRequest.mockResolvedValue(pendingRequest)

    const result = await productListingRequestService.submitForProduct({
      productId: 'p1',
      productTitle: '测试商品',
      managerId: 'm1',
    })

    expect(dataMock.upsertPendingListingRequest).toHaveBeenCalledWith({
      productId: 'p1',
      productTitle: '测试商品',
      managerId: 'm1',
      managerName: '张经理',
      requestNote: undefined,
    })
    expect(result.id).toBe('plr_1')
  })

  it('审核通过后商品状态转为 published 并清理缓存', async () => {
    dataMock.findProductListingRequestById.mockResolvedValue(pendingRequest)
    dataMock.queryOne.mockResolvedValueOnce({
      id: 'p1',
      title: '测试商品',
      status: 'admin_offline',
      publishedAt: null,
    })
    dataMock.updateProduct.mockResolvedValue(undefined)
    dataMock.reviewProductListingRequest.mockResolvedValue({
      ...pendingRequest,
      status: 'approved',
    })

    const result = await productListingRequestService.review('plr_1', 'approve', '', '管理员')

    expect(dataMock.updateProduct).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ status: 'published', offlineReason: '', offlineAt: null })
    )
    expect(dataMock.reviewProductListingRequest).toHaveBeenCalledWith(
      'plr_1',
      'approved',
      '',
      '管理员'
    )
    expect(cacheMock.delete).toHaveBeenCalledWith('product:p1')
    expect(cacheMock.deletePattern).toHaveBeenCalledWith('product:list:*')
    expect(result.action).toBe('approve')
  })

  it('驳回时商品保持 admin_offline，审核意见回写为下架理由', async () => {
    dataMock.findProductListingRequestById.mockResolvedValue(pendingRequest)
    dataMock.queryOne.mockResolvedValueOnce({
      id: 'p1',
      title: '测试商品',
      status: 'admin_offline',
      publishedAt: null,
    })
    dataMock.updateProduct.mockResolvedValue(undefined)
    dataMock.reviewProductListingRequest.mockResolvedValue({
      ...pendingRequest,
      status: 'rejected',
      adminRemark: '仍不符合上架条件',
    })

    const result = await productListingRequestService.review(
      'plr_1',
      'reject',
      '仍不符合上架条件',
      '管理员'
    )

    expect(dataMock.updateProduct).toHaveBeenCalledWith('p1', {
      offlineReason: '仍不符合上架条件',
    })
    expect(dataMock.reviewProductListingRequest).toHaveBeenCalledWith(
      'plr_1',
      'rejected',
      '仍不符合上架条件',
      '管理员'
    )
    expect(result.action).toBe('reject')
  })

  it('已处理的工单不能重复审核', async () => {
    dataMock.findProductListingRequestById.mockResolvedValue({
      ...pendingRequest,
      status: 'approved',
    })

    await expect(
      productListingRequestService.review('plr_1', 'approve', '', '管理员')
    ).rejects.toThrow('该工单已处理')
    expect(dataMock.updateProduct).not.toHaveBeenCalled()
  })
})
