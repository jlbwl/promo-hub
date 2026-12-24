/**
 * 订单资源分配的可见性过滤：落在 API 层，列表下推 SQL 条件、详情二次校验。
 * 管理员/经理不受限；普通用户与访客按所属团队过滤（访客视为无团队）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import type { Product } from '@promo/shared/types'

const productMocks = vi.hoisted(() => ({
  getProducts: vi.fn(),
  getProductById: vi.fn(),
}))

const scopeMocks = vi.hoisted(() => ({
  resolveActorTeamName: vi.fn(),
  isVisibleToTeam: vi.fn(),
}))

const permissionMock = vi.hoisted(() => ({ checkProduct: vi.fn() }))

vi.mock('../../services/index.js', () => ({
  productService: {
    getProducts: productMocks.getProducts,
    getProductById: productMocks.getProductById,
  },
}))

vi.mock('../../services/ProductTeamScopeService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ProductTeamScopeService.js')>()
  return { ...actual, productTeamScopeService: scopeMocks }
})

vi.mock('../../middleware/resourcePermission.js', () => ({
  ResourcePermissionChecker: permissionMock,
}))

vi.mock('../../data/dispatchSnapshot.js', () => ({
  readDispatchTagByProductId: vi.fn(async () => new Map()),
}))

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { getProducts, getProductById } from '../product.controller.js'

const product: Product = {
  id: 'p1',
  title: '测试产品',
  description: '',
  coverImage: '',
  price: 99,
  category: 'c1',
  status: 'published',
  createdAt: '2026-01-01 00:00:00',
}

const createRes = () =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  }) as unknown as Response

const bodyOf = (res: Response) =>
  (res.json as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
    code: number
    message: string
    data: unknown
  }

beforeEach(() => {
  vi.clearAllMocks()
  productMocks.getProducts.mockResolvedValue({ list: [product], total: 1 })
  productMocks.getProductById.mockResolvedValue({ product, sales: 0 })
  scopeMocks.resolveActorTeamName.mockResolvedValue('TeamA')
  scopeMocks.isVisibleToTeam.mockResolvedValue(true)
  permissionMock.checkProduct.mockResolvedValue({ allowed: true })
})

describe('产品列表：团队可见性下推到查询条件', () => {
  it('普通用户按所属团队过滤', async () => {
    const res = createRes()
    await getProducts({ query: {}, user: { id: 'u1', role: 'user' } } as unknown as Request, res)

    expect(productMocks.getProducts).toHaveBeenCalledWith(
      expect.objectContaining({ teamKey: 'teama', status: 'published' })
    )
  })

  it('访客按「无团队」过滤，仍只看全部团队可见的产品', async () => {
    scopeMocks.resolveActorTeamName.mockResolvedValue('')
    const res = createRes()
    await getProducts({ query: {}, user: undefined } as unknown as Request, res)

    expect(productMocks.getProducts).toHaveBeenCalledWith(expect.objectContaining({ teamKey: '' }))
  })

  it('管理员与经理不受分配限制', async () => {
    await getProducts({ query: {}, user: { id: 'a1', role: 'admin' } } as unknown as Request, createRes())
    await getProducts({ query: {}, user: { id: 'm1', role: 'manager' } } as unknown as Request, createRes())

    const calls = productMocks.getProducts.mock.calls
    expect(calls[0][0].teamKey).toBeUndefined()
    expect(calls[1][0].teamKey).toBeUndefined()
  })
})

describe('产品详情：不可见团队直接拒绝', () => {
  it('不在可见范围内返回 403，而不是只从列表隐藏', async () => {
    scopeMocks.isVisibleToTeam.mockResolvedValue(false)
    const res = createRes()

    await getProductById(
      { params: { id: 'p1' }, query: {}, user: { id: 'u1', role: 'user' } } as unknown as Request,
      res
    )

    const body = bodyOf(res)
    expect(body.code).toBe(403)
    expect(body.message).toContain('暂未对您的团队开放')
  })

  it('命中可见团队时正常返回详情', async () => {
    const res = createRes()
    await getProductById(
      { params: { id: 'p1' }, query: {}, user: { id: 'u1', role: 'user' } } as unknown as Request,
      res
    )

    expect(bodyOf(res).code).toBe(0)
    expect(scopeMocks.isVisibleToTeam).toHaveBeenCalledWith('p1', 'TeamA')
  })

  it('管理员不参与可见性校验', async () => {
    const res = createRes()
    await getProductById(
      { params: { id: 'p1' }, query: {}, user: { id: 'a1', role: 'admin' } } as unknown as Request,
      res
    )

    expect(scopeMocks.isVisibleToTeam).not.toHaveBeenCalled()
  })
})
