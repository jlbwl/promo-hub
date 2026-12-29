/**
 * 一键通过上架审核工单：
 * - 逐条复用单条审核逻辑（商品置为 published + 工单闭环）；
 * - 单条失败只记入失败清单，不影响其它工单；
 * - 空列表直接返回全 0 结果。
 */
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
  readPublishedProductsForLinkCheck: vi.fn(async () => []),
  readManager: vi.fn(async () => null),
  insertOperationLog: vi.fn(async () => undefined),
}))

vi.mock('../../data/index.js', () => dataMock)

vi.mock('../cache/index.js', () => ({
  CacheKeys: { PRODUCT_DETAIL: (id: string) => `product:${id}` },
  getCacheService: () => ({
    delete: vi.fn(async () => undefined),
    deletePattern: vi.fn(async () => undefined),
  }),
}))

vi.mock('../../utils/logger.js', () => ({
  default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

import { productListingRequestService } from '../ProductListingRequestService.js'

function buildRequest(id: string, productId: string, productTitle: string) {
  return {
    id,
    productId,
    productTitle,
    managerId: 'm1',
    managerName: '张经理',
    status: 'pending' as const,
    source: 'manager' as const,
    requestNote: '',
    adminRemark: '',
    handledBy: '',
    handledAt: null,
    createdAt: '2026-12-24 10:00:00',
    updatedAt: '2026-12-24 10:00:00',
  }
}

const pendingRequests = [
  buildRequest('plr_1', 'p1', '产品一'),
  buildRequest('plr_2', 'p2', '产品二'),
  buildRequest('plr_3', 'p3', '产品三'),
]

beforeEach(() => {
  vi.clearAllMocks()
  dataMock.listProductListingRequests.mockResolvedValue([...pendingRequests])
  dataMock.countProductListingRequests.mockResolvedValue(pendingRequests.length)
  dataMock.findProductListingRequestById.mockImplementation(async (id: string) => {
    const hit = pendingRequests.find((item) => item.id === id)
    return hit ? { ...hit } : null
  })
  dataMock.queryOne.mockImplementation(async (_sql: string, params: string[]) => {
    const productId = params?.[0] || ''
    return {
      id: productId,
      title: `产品${productId}`,
      status: 'admin_offline',
      publishedAt: null,
      price: 10,
      priceCents: 1000,
      options: null,
    }
  })
  dataMock.updateProduct.mockResolvedValue(undefined)
  dataMock.reviewProductListingRequest.mockImplementation(async (id: string) => {
    const hit = pendingRequests.find((item) => item.id === id)
    return hit ? { ...hit, status: 'approved' } : null
  })
})

describe('ProductListingRequestService.approveAllPending', () => {
  it('全部成功：逐条复用审核通过逻辑并返回成功数量', async () => {
    const result = await productListingRequestService.approveAllPending('管理员')

    expect(result).toEqual({
      total: 3,
      successCount: 3,
      failureCount: 0,
      failures: [],
    })
    expect(dataMock.updateProduct).toHaveBeenCalledTimes(3)
    expect(dataMock.updateProduct).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ status: 'published' })
    )
    expect(dataMock.reviewProductListingRequest).toHaveBeenCalledTimes(3)
    expect(dataMock.reviewProductListingRequest).toHaveBeenCalledWith(
      'plr_1',
      'approved',
      '',
      '管理员'
    )
  })

  it('部分失败：失败条目不阻断其它工单，结果带回失败原因', async () => {
    dataMock.updateProduct.mockImplementation(async (id: string) => {
      if (id === 'p2') throw new Error('商品当前状态不支持审核上架')
      return undefined
    })

    const result = await productListingRequestService.approveAllPending('管理员')

    expect(result.total).toBe(3)
    expect(result.successCount).toBe(2)
    expect(result.failureCount).toBe(1)
    expect(result.failures).toEqual([
      {
        requestId: 'plr_2',
        productId: 'p2',
        productTitle: '产品二',
        reason: '商品当前状态不支持审核上架',
      },
    ])
    // p2 失败后 p3 仍继续处理
    expect(dataMock.updateProduct).toHaveBeenCalledWith(
      'p3',
      expect.objectContaining({ status: 'published' })
    )
    expect(dataMock.reviewProductListingRequest).toHaveBeenCalledTimes(2)
    expect(dataMock.reviewProductListingRequest).not.toHaveBeenCalledWith(
      'plr_2',
      expect.anything(),
      expect.anything(),
      expect.anything()
    )
  })

  it('空列表：返回全 0，不触发任何审核写入', async () => {
    dataMock.listProductListingRequests.mockResolvedValue([])
    dataMock.countProductListingRequests.mockResolvedValue(0)

    const result = await productListingRequestService.approveAllPending('管理员')

    expect(result).toEqual({ total: 0, successCount: 0, failureCount: 0, failures: [] })
    expect(dataMock.updateProduct).not.toHaveBeenCalled()
    expect(dataMock.reviewProductListingRequest).not.toHaveBeenCalled()
  })
})
