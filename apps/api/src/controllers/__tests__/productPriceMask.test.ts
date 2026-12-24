/**
 * 公开产品读接口：访客（无有效身份）不下发真实价格，登录用户保持原值
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import type { Product } from '@promo/shared/types'

const mocks = vi.hoisted(() => ({
  getProducts: vi.fn(),
  getProductById: vi.fn(),
  checkProduct: vi.fn(),
}))

vi.mock('../../services/index.js', () => ({
  productService: {
    getProducts: mocks.getProducts,
    getProductById: mocks.getProductById,
  },
}))

vi.mock('../../middleware/resourcePermission.js', () => ({
  ResourcePermissionChecker: { checkProduct: mocks.checkProduct },
}))

// 订单资源分配：价格脱敏与本用例无关，默认「全部团队可见」避免触库
const scopeMocks = vi.hoisted(() => ({
  resolveActorTeamName: vi.fn(async () => ''),
  isVisibleToTeam: vi.fn(async () => true),
}))

vi.mock('../../services/ProductTeamScopeService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ProductTeamScopeService.js')>()
  return { ...actual, productTeamScopeService: scopeMocks }
})

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import { getProducts, getProductById } from '../product.controller.js'

const product: Product = {
  id: 'p1',
  title: '测试产品',
  description: '',
  coverImage: '',
  price: 99,
  originalPrice: 129,
  category: 'c1',
  status: 'published',
  stock: 10,
  createdAt: '2026-01-01 00:00:00',
}

const createRes = () => {
  const res = { json: vi.fn() } as unknown as Response
  return res
}

const bodyOf = (res: Response) =>
  (res.json as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
    code: number
    data: {
      list?: Array<Record<string, unknown>>
      price?: number | null
      priceMasked?: boolean
      sales?: number
    }
  }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getProducts.mockResolvedValue({ list: [product], total: 1 })
  mocks.getProductById.mockImplementation((id: string) => ({
    product: { ...product, id },
    sales: 3,
  }))
  mocks.checkProduct.mockResolvedValue({ allowed: true })
})

describe('产品列表价格脱敏', () => {
  it('访客返回 price=null 且带 priceMasked 标记', async () => {
    const res = createRes()
    await getProducts({ query: {}, user: undefined } as unknown as Request, res)

    const body = bodyOf(res)
    expect(body.code).toBe(0)
    expect(body.data.list?.[0].price).toBeNull()
    expect(body.data.list?.[0].priceMasked).toBe(true)
    // 不修改服务层缓存中的产品对象
    expect(product.price).toBe(99)
  })

  it('登录用户仍返回真实价格', async () => {
    const res = createRes()
    await getProducts(
      { query: {}, user: { id: 'u1', role: 'user' } } as unknown as Request,
      res
    )

    const body = bodyOf(res)
    expect(body.data.list?.[0].price).toBe(99)
    expect(body.data.list?.[0].priceMasked).toBeUndefined()
  })
})

describe('产品详情价格脱敏', () => {
  it('访客返回 price=null，但保留销量与库存等信息', async () => {
    const res = createRes()
    await getProductById(
      { params: { id: 'p1' }, query: {}, user: undefined } as unknown as Request,
      res
    )

    const body = bodyOf(res)
    expect(body.data.price).toBeNull()
    expect(body.data.priceMasked).toBe(true)
    expect(body.data.sales).toBe(3)
  })

  it('经理仍返回真实价格', async () => {
    const res = createRes()
    await getProductById(
      { params: { id: 'p1' }, query: {}, user: { id: 'm1', role: 'manager' } } as unknown as Request,
      res
    )

    const body = bodyOf(res)
    expect(body.data.price).toBe(99)
    expect(body.data.priceMasked).toBeUndefined()
  })
})
