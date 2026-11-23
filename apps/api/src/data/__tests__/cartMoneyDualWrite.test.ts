import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
}))

import { query, queryOne } from '../../db.js'
import { addToCart, readCartItems, readCartItem } from '../cart.js'

describe('cart 金额双写', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('addToCart 同时写入 productPrice 与 productPriceCents', async () => {
    vi.mocked(query).mockResolvedValue([])

    await addToCart({
      userId: 'u1',
      managerId: 'm1',
      productId: 'p1',
      productName: '产品',
      productPrice: 19.99,
      coverImage: '',
      optionLabel: '',
      redirectUrl: '',
    } as never)

    const [sql, params] = vi.mocked(query).mock.calls[0]
    expect(String(sql)).toContain('productPriceCents')
    expect(params?.[5]).toBe(19.99)
    expect(params?.[6]).toBe(1999)
  })

  it('readCartItems 读取以分为准', async () => {
    vi.mocked(query).mockResolvedValue([
      { id: 'c1', productPrice: '1.00', productPriceCents: 19900 },
    ])

    const [item] = await readCartItems('u1')
    expect(item.productPrice).toBe(199)
  })

  it('历史行分列为 NULL 时回退元', async () => {
    vi.mocked(queryOne).mockResolvedValue({ id: 'c2', productPrice: '19.99', productPriceCents: null })

    const item = await readCartItem('c2')
    expect(item?.productPrice).toBe(19.99)
  })
})
