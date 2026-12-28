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
  // 同链接冲突校验依赖：默认无同链接已上架产品
  readPublishedProductsForLinkCheck: vi.fn(async () => []),
  readManager: vi.fn(async () => null),
  insertOperationLog: vi.fn(async () => undefined),
}))

const cacheMock = vi.hoisted(() => {
  const store = new Map<string, unknown>()
  return {
    store,
    delete: vi.fn(async () => undefined),
    deletePattern: vi.fn(async () => undefined),
    // 发布锁依赖：带真实 SET NX 语义，单测里按进程内互斥处理
    setIfAbsent: vi.fn(async (key: string, value: unknown) => {
      if (store.has(key)) return false
      store.set(key, value)
      return true
    }),
    releaseIfMatch: vi.fn(async (key: string, value: unknown) => {
      if (store.get(key) !== value) return false
      store.delete(key)
      return true
    }),
    clearLocks: () => store.clear(),
  }
})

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
      source: undefined,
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

  it('审核通过时同链接已存在更高价产品：阻止上架、商品保持原状态', async () => {
    dataMock.findProductListingRequestById.mockResolvedValue(pendingRequest)
    dataMock.queryOne.mockResolvedValueOnce({
      id: 'p1',
      title: '低价二手单',
      status: 'admin_offline',
      publishedAt: null,
      price: 98,
      options: JSON.stringify([{ label: '资料A', redirectUrl: 'https://form.example.com/do?id=1' }]),
    })
    dataMock.readPublishedProductsForLinkCheck.mockResolvedValueOnce([
      {
        id: 'p_old',
        title: '一手单产品',
        managerId: 'm2',
        managerName: '李经理',
        price: 168,
        options: [{ label: '资料A', redirectUrl: 'https://form.example.com/do?id=1' }],
      },
    ])

    const error = await productListingRequestService
      .review('plr_1', 'approve', '', '管理员')
      .catch((err) => err as { code: number; message: string })

    expect(error.code).toBe(3007)
    expect(error.message).toContain('疑似二手单')
    expect(dataMock.updateProduct).not.toHaveBeenCalled()
    expect(dataMock.reviewProductListingRequest).not.toHaveBeenCalled()
  })

  it('审核通过且同链接已上架产品价格更低：放行并自动下架低价产品', async () => {
    dataMock.findProductListingRequestById.mockResolvedValue(pendingRequest)
    dataMock.queryOne.mockResolvedValueOnce({
      id: 'p1',
      title: '高价一手单',
      status: 'admin_offline',
      publishedAt: null,
      price: 168,
      options: JSON.stringify([{ label: '资料A', redirectUrl: 'https://form.example.com/do?id=1' }]),
    })
    dataMock.readPublishedProductsForLinkCheck.mockResolvedValueOnce([
      {
        id: 'p_old',
        title: '低价产品',
        managerId: 'm2',
        managerName: '李经理',
        price: 98,
        options: [{ label: '资料A', redirectUrl: 'https://form.example.com/do?id=1' }],
      },
    ])
    dataMock.updateProduct.mockResolvedValue(undefined)
    dataMock.reviewProductListingRequest.mockResolvedValue({
      ...pendingRequest,
      status: 'approved',
    })

    const result = await productListingRequestService.review('plr_1', 'approve', '', '管理员')

    expect(dataMock.updateProduct).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ status: 'published' })
    )
    expect(dataMock.updateProduct).toHaveBeenCalledWith(
      'p_old',
      expect.objectContaining({ status: 'offline', offlineReason: expect.stringContaining('疑似二手单') })
    )
    expect(result.linkConflictNotice).toContain('已自动下架低价产品')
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

  it('AI 工作台草稿（draft）审核通过后转为 published', async () => {
    dataMock.findProductListingRequestById.mockResolvedValue({
      ...pendingRequest,
      source: 'ai_workbench',
    })
    dataMock.queryOne.mockResolvedValueOnce({
      id: 'p1',
      title: '测试商品',
      status: 'draft',
      publishedAt: null,
    })
    dataMock.reviewProductListingRequest.mockResolvedValue({
      ...pendingRequest,
      source: 'ai_workbench',
      status: 'approved',
    })

    const result = await productListingRequestService.review('plr_1', 'approve', '', '管理员')

    expect(dataMock.updateProduct).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({
        status: 'published',
        offlineReason: '',
        offlineAt: null,
        publishedAt: expect.any(Date),
      })
    )
    expect(dataMock.reviewProductListingRequest).toHaveBeenCalledWith(
      'plr_1',
      'approved',
      '',
      '管理员'
    )
    expect(cacheMock.delete).toHaveBeenCalledWith('product:p1')
    expect(result.productId).toBe('p1')
  })

  it('AI 工作台草稿被驳回：落到 admin_offline 并回写驳回原因供经理查看', async () => {
    dataMock.findProductListingRequestById.mockResolvedValue({
      ...pendingRequest,
      source: 'ai_workbench',
    })
    dataMock.queryOne.mockResolvedValueOnce({
      id: 'p1',
      title: '测试商品',
      status: 'draft',
      publishedAt: null,
    })
    dataMock.reviewProductListingRequest.mockResolvedValue({
      ...pendingRequest,
      source: 'ai_workbench',
      status: 'rejected',
      adminRemark: '缺少落地页',
    })

    const result = await productListingRequestService.review(
      'plr_1',
      'reject',
      '缺少落地页',
      '管理员'
    )

    expect(dataMock.updateProduct).toHaveBeenCalledWith('p1', {
      status: 'admin_offline',
      offlineReason: '缺少落地页',
    })
    expect(dataMock.reviewProductListingRequest).toHaveBeenCalledWith(
      'plr_1',
      'rejected',
      '缺少落地页',
      '管理员'
    )
    // 驳回后必须清理缓存，避免用户端/管理端继续读到草稿态
    expect(cacheMock.delete).toHaveBeenCalledWith('product:p1')
    expect(cacheMock.deletePattern).toHaveBeenCalledWith('product:list:*')
    expect(result.action).toBe('reject')
  })

  it('商品状态不支持上架时拒绝审核', async () => {
    dataMock.findProductListingRequestById.mockResolvedValue(pendingRequest)
    dataMock.queryOne.mockResolvedValueOnce({
      id: 'p1',
      title: '测试商品',
      status: 'archived',
      publishedAt: null,
    })

    await expect(
      productListingRequestService.review('plr_1', 'approve', '', '管理员')
    ).rejects.toThrow('商品当前状态不支持审核上架')
    expect(dataMock.updateProduct).not.toHaveBeenCalled()
  })
})
