/**
 * 收藏页（购物车列表）按团队可见性过滤：
 * 与产品大厅同口径 —— 全部团队可见 + 命中指定团队的产品保留，
 * 未对所属团队开放的产品整条不下发；管理员/经理不过滤。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const dataMocks = vi.hoisted(() => ({
  readCartItems: vi.fn(),
  readCartItem: vi.fn(),
  readCartByManagerId: vi.fn(),
  readUser: vi.fn(),
  readManager: vi.fn(),
  readProduct: vi.fn(),
  addToCart: vi.fn(),
  removeFromCart: vi.fn(),
  removeCartItems: vi.fn(),
  isInCart: vi.fn(),
  countCartItems: vi.fn(),
}))

const scopeMocks = vi.hoisted(() => ({
  resolveActorTeamName: vi.fn(),
  visibleProductIds: vi.fn(),
  isVisibleToTeam: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../../services/ProductTeamScopeService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ProductTeamScopeService.js')>()
  return { ...actual, productTeamScopeService: scopeMocks }
})
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { getCartItems } from '../cart.controller.js'

const cartItem = (productId: string) => ({
  id: `cart_${productId}`,
  userId: 'u1',
  managerId: 'm1',
  productId,
  productName: `产品-${productId}`,
  productPrice: 10,
  coverImage: '',
  optionLabel: '',
  redirectUrl: '',
  addedAt: '2026-12-24 10:00:00',
  productStatus: 'published',
})

const makeRes = () =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }) as unknown as Response

const listOf = (res: Response) =>
  (vi.mocked(res.json).mock.calls[0][0] as { data: Array<{ productId: string }> }).data

const makeReq = (role?: 'user' | 'manager' | 'admin'): Request =>
  ({
    body: {},
    params: {},
    query: {},
    user: role ? { id: 'u1', role } : undefined,
  }) as unknown as Request

beforeEach(() => {
  vi.clearAllMocks()
  dataMocks.readCartItems.mockResolvedValue([cartItem('p1'), cartItem('p2')])
  dataMocks.readUser.mockResolvedValue({ id: 'u1', teamName: '团队A' })
  scopeMocks.resolveActorTeamName.mockResolvedValue('团队A')
  scopeMocks.visibleProductIds.mockResolvedValue(new Set(['p1']))
})

describe('收藏列表按团队可见性过滤', () => {
  it('普通用户只下发对所属团队可见的收藏', async () => {
    const res = makeRes()
    await getCartItems(makeReq('user'), res)

    expect(scopeMocks.visibleProductIds).toHaveBeenCalledWith(['p1', 'p2'], '团队A')
    expect(listOf(res).map((item) => item.productId)).toEqual(['p1'])
  })

  it('访客按「无团队」过滤，只保留全部团队可见的产品', async () => {
    scopeMocks.resolveActorTeamName.mockResolvedValue('')
    const res = makeRes()

    // 访客携带 userId 读取购物车的既有行为不变，仅额外按团队过滤
    await getCartItems(
      { ...makeReq(), query: { userId: 'u1' } } as unknown as Request,
      res
    )

    expect(scopeMocks.visibleProductIds).toHaveBeenCalledWith(['p1', 'p2'], '')
    expect(listOf(res).map((item) => item.productId)).toEqual(['p1'])
  })

  it('管理员不过滤，全部收藏原样返回', async () => {
    const res = makeRes()
    // 管理员按既有行为需显式指定 userId（角色分支不做身份替换）
    await getCartItems(
      { ...makeReq('admin'), query: { userId: 'u1' } } as unknown as Request,
      res
    )

    expect(scopeMocks.visibleProductIds).not.toHaveBeenCalled()
    expect(listOf(res).map((item) => item.productId)).toEqual(['p1', 'p2'])
  })

  it('空收藏不触发可见性查询', async () => {
    dataMocks.readCartItems.mockResolvedValue([])
    const res = makeRes()

    await getCartItems(makeReq('user'), res)

    expect(scopeMocks.visibleProductIds).not.toHaveBeenCalled()
    expect(listOf(res)).toEqual([])
  })
})
