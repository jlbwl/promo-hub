import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
}))

import { query } from '../../db.js'
import { readCartItems } from '../cart.js'

/**
 * 收藏列表要带回产品当前状态：
 * - 下架产品不能被过滤掉（用户会以为收藏丢了），只是标记为不可售；
 * - 产品行已删除（LEFT JOIN 为 NULL）时状态归一成空串，同样按不可售处理。
 */
describe('cart 列表带产品状态', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('左连产品表取状态，且不按状态过滤：下架收藏原样返回', async () => {
    vi.mocked(query).mockResolvedValue([
      { id: 'c1', productId: 'p1', productPrice: 10, productPriceCents: 1000, productStatus: 'published' },
      { id: 'c2', productId: 'p2', productPrice: 10, productPriceCents: 1000, productStatus: 'offline' },
      { id: 'c3', productId: 'p3', productPrice: 10, productPriceCents: 1000, productStatus: null },
    ])

    const items = await readCartItems('u1')

    const [sql] = vi.mocked(query).mock.calls[0]
    expect(String(sql)).toContain('LEFT JOIN products')
    expect(String(sql)).not.toMatch(/products\.status\s*=/)

    // 三条都在：下架不影响收藏保留
    expect(items.map((item) => item.id)).toEqual(['c1', 'c2', 'c3'])
    expect(items.map((item) => item.productStatus)).toEqual(['published', 'offline', ''])
  })
})
