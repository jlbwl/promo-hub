/**
 * 用户端产品大厅变更水印：仅用户/访客列表附加 dispatchTag，
 * 管理员/经理视图不附加；快照读取失败时降级为无标签。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import type { Product } from '@promo/shared/types'

const mocks = vi.hoisted(() => ({
  getProducts: vi.fn(),
  readTags: vi.fn(),
}))

vi.mock('../../services/index.js', () => ({
  productService: {
    getProducts: mocks.getProducts,
    getProductById: vi.fn(),
  },
}))

vi.mock('../../data/dispatchSnapshot.js', () => ({
  readDispatchTagByProductId: mocks.readTags,
}))

// 订单资源分配：水印用例不关心团队可见性，默认全部团队可见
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

import { getProducts } from '../product.controller.js'

const product = (id: string, price = 10): Product => ({
  id,
  title: `产品-${id}`,
  description: '',
  coverImage: '',
  price,
  category: 'c1',
  status: 'published',
  createdAt: '2026-01-01 00:00:00',
})

const createRes = () => ({ json: vi.fn() } as unknown as Response)

const listOf = (res: Response) =>
  (res.json as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0].data.list as Array<Record<string, unknown>>

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getProducts.mockResolvedValue({ list: [product('p1'), product('p2')], total: 2 })
  mocks.readTags.mockResolvedValue(new Map([['p1', 'file']]))
})

describe('产品列表派单变更水印', () => {
  it('用户端列表按 productId 附加标签，无变更产品不带字段', async () => {
    const res = createRes()
    await getProducts({ query: {}, user: { id: 'u1', role: 'user' } } as unknown as Request, res)

    const list = listOf(res)
    expect(list[0].dispatchTag).toBe('file')
    expect(list[1].dispatchTag).toBeUndefined()
  })

  it('访客列表同样附加标签（价格脱敏不影响水印）', async () => {
    const res = createRes()
    await getProducts({ query: {}, user: undefined } as unknown as Request, res)

    const list = listOf(res)
    expect(list[0].price).toBeNull()
    expect(list[0].dispatchTag).toBe('file')
  })

  it('管理员/经理视图不读取也不附加水印', async () => {
    const res = createRes()
    await getProducts(
      { query: { adminMode: 'true' }, user: { id: 'a1', role: 'admin' } } as unknown as Request,
      res
    )

    expect(mocks.readTags).not.toHaveBeenCalled()
    expect(listOf(res).every(item => item.dispatchTag === undefined)).toBe(true)
  })

  it('快照读取失败时降级为无标签，列表照常返回', async () => {
    mocks.readTags.mockRejectedValue(new Error('db down'))
    const res = createRes()
    await getProducts({ query: {}, user: { id: 'u1', role: 'user' } } as unknown as Request, res)

    expect(listOf(res)).toHaveLength(2)
    expect(listOf(res)[0].dispatchTag).toBeUndefined()
  })
})
