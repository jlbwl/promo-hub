/**
 * 经理端「一键下架」控制器：
 * - 只认 token 中的经理身份，忽略请求体里的 managerId/productIds；
 * - 非经理角色直接 403；
 * - 结果文案与成功/失败数量同源。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const mocks = vi.hoisted(() => ({
  offlineAllPublished: vi.fn(),
}))

vi.mock('../../services/index.js', () => ({
  productService: { offlineAllPublished: mocks.offlineAllPublished },
}))

vi.mock('../../services/ProductTeamScopeService.js', () => ({
  productTeamScopeService: {},
  shouldApplyTeamScope: () => false,
}))

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import { offlineAllProducts } from '../product.controller.js'

const createRes = () => {
  const res = { json: vi.fn(), status: vi.fn() } as unknown as Response
  ;(res.status as unknown as ReturnType<typeof vi.fn>).mockReturnValue(res)
  return res
}

const bodyOf = (res: Response) =>
  (res.json as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
    code: number
    message: string
    data: { total: number; successCount: number; failureCount: number; failures: unknown[] }
  }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.offlineAllPublished.mockResolvedValue({
    total: 2,
    successCount: 2,
    failureCount: 0,
    failures: [],
  })
})

describe('offlineAllProducts', () => {
  it('经理调用时只按 token 身份下架本人产品，忽略请求体中的 managerId/productIds', async () => {
    const req = {
      user: { id: 'm1', phone: '13800000000', role: 'manager' },
      body: { managerId: 'm2', productIds: ['p_other'] },
    } as unknown as Request
    const res = createRes()

    await offlineAllProducts(req, res)

    expect(mocks.offlineAllPublished).toHaveBeenCalledWith('m1')
    expect(bodyOf(res).code).toBe(0)
    expect(bodyOf(res).data).toEqual({
      total: 2,
      successCount: 2,
      failureCount: 0,
      failures: [],
    })
    expect(bodyOf(res).message).toBe('已下架 2 个产品')
  })

  it('部分失败时文案带回失败数量，失败明细原样返回', async () => {
    mocks.offlineAllPublished.mockResolvedValue({
      total: 2,
      successCount: 1,
      failureCount: 1,
      failures: [{ productId: 'p2', productTitle: '产品二', reason: '状态已变化' }],
    })
    const req = { user: { id: 'm1', phone: '', role: 'manager' } } as unknown as Request
    const res = createRes()

    await offlineAllProducts(req, res)

    expect(bodyOf(res).message).toBe('已下架 1 个，1 个失败')
    expect(bodyOf(res).data.failureCount).toBe(1)
  })

  it('没有已发布产品时返回 0 条且不提示成功下架', async () => {
    mocks.offlineAllPublished.mockResolvedValue({
      total: 0,
      successCount: 0,
      failureCount: 0,
      failures: [],
    })
    const req = { user: { id: 'm1', phone: '', role: 'manager' } } as unknown as Request
    const res = createRes()

    await offlineAllProducts(req, res)

    expect(bodyOf(res).code).toBe(0)
    expect(bodyOf(res).message).toBe('当前没有已发布的产品')
  })

  it('非经理角色直接 403，不触达服务层', async () => {
    const req = { user: { id: 'a1', phone: '', role: 'admin' } } as unknown as Request
    const res = createRes()

    await offlineAllProducts(req, res)

    expect(mocks.offlineAllPublished).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
    expect(bodyOf(res).code).toBe(403)
  })
})
