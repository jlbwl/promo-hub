/**
 * 上架审核通过时写入订单资源分配：
 * - 提交了分配：归一化后落库，并在结果里带回可读团队名（供操作日志使用）；
 * - 未提交分配：保持产品原有分配（存量=全部团队可见）；
 * - 分配非法：先 400，不产生「已上架但分配没写」的半成品状态。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMocks = vi.hoisted(() => ({
  findProductListingRequestById: vi.fn(),
  reviewProductListingRequest: vi.fn(),
  updateProduct: vi.fn(),
  queryOne: vi.fn(),
  upsertPendingListingRequest: vi.fn(),
  listProductListingRequests: vi.fn(),
  countProductListingRequests: vi.fn(),
  countPendingListingRequests: vi.fn(),
}))

const scopeMock = vi.hoisted(() => ({
  setScope: vi.fn(),
  getScope: vi.fn(),
  isVisibleToTeam: vi.fn(),
  visibleProductIds: vi.fn(),
  listTeamOptions: vi.fn(),
  resolveActorTeamName: vi.fn(),
  ensureReady: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../ProductTeamScopeService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ProductTeamScopeService.js')>()
  return { ...actual, productTeamScopeService: scopeMock }
})
vi.mock('../cache/index.js', () => ({
  getCacheService: () => ({ delete: vi.fn(), deletePattern: vi.fn() }),
  CacheKeys: { PRODUCT_DETAIL: (id: string) => `product:${id}` },
}))
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { productListingRequestService } from '../ProductListingRequestService.js'

const pendingRequest = {
  id: 'plr_1',
  productId: 'p1',
  productTitle: '测试产品',
  managerId: 'm1',
  managerName: '经理',
  status: 'pending',
  source: 'manager',
  requestNote: '',
  adminRemark: '',
  handledBy: '',
  handledAt: null,
  createdAt: '2026-12-24 10:00:00',
  updatedAt: '2026-12-24 10:00:00',
}

beforeEach(() => {
  vi.clearAllMocks()
  dataMocks.findProductListingRequestById.mockResolvedValue({ ...pendingRequest })
  dataMocks.reviewProductListingRequest.mockResolvedValue({
    ...pendingRequest,
    status: 'approved',
  })
  dataMocks.updateProduct.mockResolvedValue(undefined)
  dataMocks.queryOne.mockResolvedValue({
    id: 'p1',
    title: '测试产品',
    status: 'admin_offline',
    publishedAt: null,
  })
  scopeMock.setScope.mockResolvedValue({
    mode: 'specified',
    teams: [
      { teamKey: '团队a', teamName: '团队A' },
      { teamKey: '团队b', teamName: '团队B' },
    ],
  })
  scopeMock.ensureReady.mockResolvedValue(undefined)
})

describe('ProductListingRequestService.review + 订单资源分配', () => {
  it('审核通过并提交分配时写入，结果带回团队名', async () => {
    const result = await productListingRequestService.review('plr_1', 'approve', '', '管理员', {
      mode: 'specified',
      teamNames: [' 团队A ', '团队B'],
    })

    expect(dataMocks.updateProduct).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ status: 'published' })
    )
    expect(scopeMock.setScope).toHaveBeenCalledWith('p1', {
      mode: 'specified',
      teamNames: ['团队A', '团队B'],
    })
    expect(result.teamScope).toEqual({ mode: 'specified', teamNames: ['团队A', '团队B'] })
  })

  it('未提交分配时保持产品原有分配', async () => {
    const result = await productListingRequestService.review('plr_1', 'approve', '', '管理员')

    expect(scopeMock.setScope).not.toHaveBeenCalled()
    expect(result.teamScope).toBeUndefined()
  })

  it('指定团队但没勾选任何团队时先 400，不产生已上架半成品', async () => {
    await expect(
      productListingRequestService.review('plr_1', 'approve', '', '管理员', {
        mode: 'specified',
        teamNames: [],
      })
    ).rejects.toThrow('请至少选择一个可见团队')

    expect(dataMocks.updateProduct).not.toHaveBeenCalled()
    expect(scopeMock.setScope).not.toHaveBeenCalled()
  })

  it('迁移未执行时提前报错，不出现已上架但分配未落库的中间态', async () => {
    scopeMock.ensureReady.mockRejectedValue(new Error('订单资源分配尚未启用（数据库迁移未执行）'))

    await expect(
      productListingRequestService.review('plr_1', 'approve', '', '管理员', { mode: 'all' })
    ).rejects.toThrow('订单资源分配尚未启用')

    expect(dataMocks.updateProduct).not.toHaveBeenCalled()
    expect(dataMocks.reviewProductListingRequest).not.toHaveBeenCalled()
  })

  it('驳回不写分配', async () => {
    dataMocks.reviewProductListingRequest.mockResolvedValue({ ...pendingRequest, status: 'rejected' })

    await productListingRequestService.review('plr_1', 'reject', '资料不全', '管理员', {
      mode: 'all',
    })

    expect(scopeMock.setScope).not.toHaveBeenCalled()
  })
})
