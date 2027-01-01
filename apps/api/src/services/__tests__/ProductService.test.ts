import { describe, it, expect, vi, beforeEach } from 'vitest'
import { productService } from '../ProductService.js'

// Mock console to keep test output clean
vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

/**
 * 带真实键空间语义的假缓存：按 'promo:' 前缀存取，
 * 让"发布产品是否会误删 refresh token / 黑名单等令牌类键"可以被真实验证。
 */
const cacheMock = vi.hoisted(() => {
  const PREFIX = 'promo:'
  const store = new Map<string, unknown>()
  const full = (key: string) => `${PREFIX}${key}`

  return {
    store,
    seed: (key: string, value: unknown) => {
      store.set(full(key), value)
    },
    has: (key: string) => store.has(full(key)),
    get: vi.fn(async (key: string) => store.get(full(key)) ?? null),
    set: vi.fn(async (key: string, value: unknown) => {
      store.set(full(key), value)
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(full(key))
    }),
    deletePattern: vi.fn(async (pattern: string) => {
      const prefix = full(pattern.replace(/\*$/, ''))
      for (const key of Array.from(store.keys())) {
        if (key.startsWith(prefix)) store.delete(key)
      }
    }),
    flush: vi.fn(async () => {
      store.clear()
    }),
    // 发布锁依赖：带真实 SET NX 语义，单测里按进程内互斥处理
    setIfAbsent: vi.fn(async (key: string, value: unknown) => {
      if (store.has(full(key))) return false
      store.set(full(key), value)
      return true
    }),
    releaseIfMatch: vi.fn(async (key: string, value: unknown) => {
      if (store.get(full(key)) !== value) return false
      store.delete(full(key))
      return true
    }),
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    getStats: vi.fn(() => ({ redisConnected: false, memoryCacheSize: store.size, memoryCacheKeys: [] })),
    isRedisAvailable: vi.fn(() => false),
  }
})

// Mock cache module
vi.mock('../cache/index.js', () => ({
  CacheService: class {},
  getCacheService: vi.fn(() => cacheMock),
  initCacheService: vi.fn().mockResolvedValue(undefined),
  closeCacheService: vi.fn().mockResolvedValue(undefined),
  CacheKeys: {
    PRODUCT: 'product',
    PRODUCT_LIST: 'product:list',
    PRODUCT_DETAIL: (id: string) => `product:${id}`
  },
  CacheTTL: {
    SHORT: 60,
    MEDIUM: 300,
    LONG: 1800
  }
}))

// Mock 上架审核工单服务：ProductService 只负责触发提交，工单落库逻辑单独测试
const listingRequestMock = vi.hoisted(() => ({
  submitForProduct: vi.fn(async () => ({ id: 'plr_1' })),
}))

vi.mock('../ProductListingRequestService.js', () => ({
  productListingRequestService: listingRequestMock,
}))

// Mock data module
vi.mock('../../data/index.js', () => ({
  readProduct: vi.fn(),
  readProducts: vi.fn(),
  readOrders: vi.fn(),
  query: vi.fn(),
  queryOne: vi.fn(),
  insertProduct: vi.fn(),
  updateProduct: vi.fn(),
  deleteProduct: vi.fn(),
  getProductsPaginated: vi.fn(),
  // 同链接冲突校验依赖：默认无同链接已上架产品
  readPublishedProductsForLinkCheck: vi.fn(async () => []),
  readManager: vi.fn(async () => null),
  insertOperationLog: vi.fn(async () => undefined),
  // 团队放单账号类型 / 名额：默认普通经理（与存量口径一致），单个用例内按需改写
  readManagerAccountType: vi.fn(async () => 'manager'),
  readPublisherQuota: vi.fn(async () => 1),
  countManagerProducts: vi.fn(async () => 0),
  readManagerUnsettledDue: vi.fn(async () => ({ receiptCount: 0, dueAmountCents: 0 })),
  countRecentProductOps: vi.fn(async () => 0)
}))

import {
  readProduct,
  readProducts,
  readOrders,
  query,
  queryOne,
  insertProduct,
  updateProduct,
  deleteProduct,
  getProductsPaginated,
  readPublishedProductsForLinkCheck,
  readManagerAccountType,
  countManagerProducts,
  readManagerUnsettledDue
} from '../../data/index.js'


describe('ProductService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    cacheMock.store.clear()
  })

  describe('getProducts', () => {
    it('should get products with pagination', async () => {
      const mockData = {
        list: [{ id: 'p1', title: '测试产品' }],
        total: 10
      }
      vi.mocked(getProductsPaginated).mockResolvedValue(mockData)

      const result = await productService.getProducts({ page: 1, pageSize: 10 })

      expect(result).toEqual(mockData)
      expect(getProductsPaginated).toHaveBeenCalledWith({
        page: 1,
        pageSize: 10
      })
    })
  })

  describe('getProductById', () => {
    it('should get product by id with sales count', async () => {
      const mockProduct = { id: 'p1', title: '测试产品' }
      const mockOrders = [
        { id: 'o1', productId: 'p1', status: 'approved' },
        { id: 'o2', productId: 'p1', status: 'pending_payment' },
        { id: 'o3', productId: 'p2', status: 'settled' }
      ]

      vi.mocked(readProducts).mockResolvedValue([mockProduct])
      vi.mocked(readOrders).mockResolvedValue(mockOrders)

      const result = await productService.getProductById('p1')

      expect(result.product).toEqual(mockProduct)
      expect(result.sales).toBe(2)
    })

    it('销量不计入待审核、已驳回与已合并订单', async () => {
      const mockProduct = { id: 'p1', title: '测试产品' }
      const mockOrders = [
        { id: 'o1', productId: 'p1', status: 'approved' },
        { id: 'o2', productId: 'p1', status: 'settled' },
        { id: 'o3', productId: 'p1', status: 'pending' },
        { id: 'o4', productId: 'p1', status: 'rejected' },
        { id: 'o5', productId: 'p1', status: 'merged' }
      ]

      vi.mocked(readProducts).mockResolvedValue([mockProduct])
      vi.mocked(readOrders).mockResolvedValue(mockOrders)

      const result = await productService.getProductById('p1')

      expect(result.sales).toBe(2)
    })

    it('should throw error when product not found', async () => {
      vi.mocked(readProducts).mockResolvedValue([])

      await expect(productService.getProductById('p999')).rejects.toThrow('产品不存在')
    })

    it('详情按选项统计剩余额度：待审核/已通过占用，驳回不占用，未配置限量不返回剩余', async () => {
      const mockProduct = {
        id: 'p1',
        title: '测试产品',
        options: [
          { label: '选项A', limit: '2' },
          { label: '选项B', limit: '' },
        ],
      }
      const mockOrders = [
        { id: 'o1', productId: 'p1', optionLabel: '选项A', status: 'pending' },
        { id: 'o2', productId: 'p1', optionLabel: '选项A', status: 'approved' },
        { id: 'o3', productId: 'p1', optionLabel: '选项A', status: 'rejected' },
        { id: 'o4', productId: 'p1', optionLabel: '选项B', status: 'pending' },
      ]

      vi.mocked(readProducts).mockResolvedValue([mockProduct])
      vi.mocked(readOrders).mockResolvedValue(mockOrders)

      const result = await productService.getProductById('p1')

      expect(result.product.options?.[0].remaining).toBe(0)
      expect(result.product.options?.[1].remaining).toBeUndefined()
    })
  })

  describe('createProduct', () => {
    it('should throw error when title is empty', async () => {
      await expect(productService.createProduct({ title: '', managerId: 'm1' })).rejects.toThrow('产品标题不能为空')
    })

    it('should throw error when title already exists', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' }) // 经理验证
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'existing' }) // 产品标题验证

      await expect(productService.createProduct({ title: '已存在', managerId: 'm1' })).rejects.toThrow('产品标题已存在')
    })

    it('价格按真实字段 price 校验：负数与超上限均拒绝', async () => {
      await expect(
        productService.createProduct({ title: '负价', price: -1, managerId: 'm1' })
      ).rejects.toThrow('产品价格需在 0-10000 之间')

      await expect(
        productService.createProduct({ title: '超限', price: 10001, managerId: 'm1' })
      ).rejects.toThrow('产品价格需在 0-10000 之间')
    })

    it('价格最多两位小数', async () => {
      await expect(
        productService.createProduct({ title: '三位小数', price: 1.234, managerId: 'm1' })
      ).rejects.toThrow('产品价格最多保留两位小数')
    })

    it('新建产品预付比例超过 85% 直接拒绝，不触达数据层', async () => {
      await expect(
        productService.createProduct({ title: '高预付', prepayRatio: 90, managerId: 'm1' })
      ).rejects.toThrow('预付比例不能超过 85%')

      expect(queryOne).not.toHaveBeenCalled()
      expect(insertProduct).not.toHaveBeenCalled()
    })

    it('新建产品预付比例为 85% 时允许创建', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p_new' } as never)

      await productService.createProduct({ title: '封顶预付', prepayRatio: 85, managerId: 'm1' })

      expect(insertProduct).toHaveBeenCalledWith(
        expect.objectContaining({ prepayRatio: 85 })
      )
    })

    it('库存 -1 表示不限量并原样落库', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p_new' } as never)

      await productService.createProduct({ title: '不限量', price: 10, stock: -1, managerId: 'm1' })

      expect(insertProduct).toHaveBeenCalledWith(
        expect.objectContaining({ stock: -1 })
      )
    })

    it('只传 categoryId 创建时补齐分类 value 与名称快照（AI 工作台口径）', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' }) // 经理验证
      vi.mocked(queryOne).mockResolvedValueOnce(null) // 产品标题验证
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'cat_nl3', name: '不限三', value: 'nolimitthree' }) // 按 id 查分类
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p_new' } as never)

      await productService.createProduct({
        title: 'AI 分类产品',
        price: 10,
        managerId: 'm1',
        categoryId: 'cat_nl3',
      })

      expect(insertProduct).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'nolimitthree',
          categoryId: 'cat_nl3',
          categoryNameSnapshot: '不限三',
        })
      )
    })

    it('单选框组内的选项名称允许重复', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p_new' } as never)

      await productService.createProduct({
        title: '重复选项产品',
        price: 8,
        managerId: 'm1',
        options: [{ label: '国都证券' }, { label: '国都证券' }],
      })

      expect(insertProduct).toHaveBeenCalledWith(
        expect.objectContaining({
          options: [
            { label: '国都证券', limit: '', redirectUrl: '', compoundCode: false },
            { label: '国都证券', limit: '', redirectUrl: '', compoundCode: false },
          ],
        })
      )
    })

    it('手工录入渠道价：放单价 = 渠道价 − 差价，两个价同时落库', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p_new' } as never)

      await productService.createProduct({ title: '渠道价产品', channelPrice: 12, managerId: 'm1' })

      expect(insertProduct).toHaveBeenCalledWith(
        expect.objectContaining({ price: 10, channelPrice: 12 })
      )
    })

    it('只传 price（旧客户端 / AI 工作台）：价格不变，渠道价 = 放单价 + 差价', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p_new' } as never)

      await productService.createProduct({ title: '存量口径产品', price: 12, managerId: 'm1' })

      expect(insertProduct).toHaveBeenCalledWith(
        expect.objectContaining({ price: 12, channelPrice: 14 })
      )
    })

    it('渠道价低于差价时拒绝创建，不触达数据层', async () => {
      await expect(
        productService.createProduct({ title: '低价产品', channelPrice: 1, managerId: 'm1' })
      ).rejects.toThrow('渠道价不能低于差价 2 元')

      expect(insertProduct).not.toHaveBeenCalled()
    })

    it('经理不能创建 admin_offline 状态，publishedBy 强制为本人', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      await expect(
        productService.createProduct({ title: '越权下架', status: 'admin_offline', managerId: 'm1' }, 'manager')
      ).rejects.toThrow('经理无权设置该商品状态')

      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p_new' } as never)

      await productService.createProduct(
        { title: '正常发布', status: 'published', managerId: 'm1', publishedBy: '伪造管理员' },
        'manager'
      )

      expect(insertProduct).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'published', publishedBy: 'm1' })
      )
    })

    it('发布产品时只失效产品缓存，不得清空 refresh token / token 黑名单 / 管理员单设备令牌', async () => {
      // 预置与鉴权相关的缓存键（真实键名形如 promo:refresh_token:xxx）
      cacheMock.seed('refresh_token:user-refresh', { id: 'u1', role: 'user' })
      cacheMock.seed('access_token_blacklist:revoked-jwt', '1')
      cacheMock.seed('admin_active_token:admin1', 'admin-refresh')
      // 预置另一个产品的详情缓存，验证是"精准失效"而非整域清空
      cacheMock.seed('product:p_other', { product: { id: 'p_other' }, sales: 1 })

      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      const inserted = { id: 'p_new', title: '新产品', managerId: 'm1' }
      vi.mocked(readProduct).mockResolvedValue(inserted)

      await productService.createProduct({ title: '新产品', managerId: 'm1' })

      // 核心回归：不允许走 flush()（其实现为 Redis FLUSHDB）
      expect(cacheMock.flush).not.toHaveBeenCalled()
      expect(cacheMock.has('refresh_token:user-refresh')).toBe(true)
      expect(cacheMock.has('access_token_blacklist:revoked-jwt')).toBe(true)
      expect(cacheMock.has('admin_active_token:admin1')).toBe(true)
      // 产品域缓存仍需正确失效（id 由服务端生成，从 insertProduct 入参取回）
      const created = vi.mocked(insertProduct).mock.calls[0][0] as { id: string }
      expect(cacheMock.delete).toHaveBeenCalledWith(`product:${created.id}`)
      expect(cacheMock.deletePattern).toHaveBeenCalledWith('product:list:*')
      expect(cacheMock.has('product:p_other')).toBe(true)
    })

    it('同做单链接已存在更高价的已上架产品时阻止上架（疑似二手单）', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      // 已上架的一手单：同链接、价格更高
      vi.mocked(readPublishedProductsForLinkCheck).mockResolvedValueOnce([
        {
          id: 'p_old',
          title: '一手单产品',
          managerId: 'm2',
          managerName: '李经理',
          price: 168,
          options: [{ label: '资料A', redirectUrl: 'https://form.example.com/do?id=1' }],
        },
      ])

      await expect(
        productService.createProduct(
          {
            title: '低价二手单',
            price: 98,
            managerId: 'm1',
            status: 'published',
            // 协议大小写 / www / 末尾斜杠差异都应判定为同链接
            options: [{ label: '资料A', redirectUrl: 'HTTPS://www.form.example.com/do/?id=1' }],
          },
          'manager'
        )
      ).rejects.toThrow(/疑似二手单/)

      // 阻止必须发生在落库之前
      expect(insertProduct).not.toHaveBeenCalled()
    })

    it('同链接新品价格更高时放行，并强制下架低价产品且写入二手单原因', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(readPublishedProductsForLinkCheck).mockResolvedValueOnce([
        {
          id: 'p_old',
          title: '低价产品',
          managerId: 'm2',
          managerName: '李经理',
          price: 98,
          options: [{ label: '资料A', redirectUrl: 'https://form.example.com/do?id=1' }],
        },
      ])
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      vi.mocked(updateProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p_new', title: '高价产品' })

      const result = await productService.createProduct(
        {
          title: '高价产品',
          price: 168,
          managerId: 'm1',
          status: 'published',
          options: [{ label: '资料A', redirectUrl: 'https://form.example.com/do?id=1' }],
        },
        'manager'
      )

      expect(updateProduct).toHaveBeenCalledWith(
        'p_old',
        expect.objectContaining({
          status: 'offline',
          offlineReason: expect.stringContaining('疑似二手单'),
        })
      )
      expect((result as { linkConflictNotice?: string }).linkConflictNotice).toContain('已自动下架低价产品')
    })

    it('团队放单已有 1 个产品 → 第二件被拒，且不触达落库', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(readManagerAccountType).mockResolvedValueOnce('publisher')
      vi.mocked(countManagerProducts).mockResolvedValueOnce(1)

      await expect(productService.createProduct({ title: '第二件', managerId: 'm1' })).rejects.toThrow(
        '放单名额已用完（1/1）'
      )

      expect(insertProduct).not.toHaveBeenCalled()
    })

    it('团队放单删除原产品后名额释放：先被拒，删除后计数归零可再建 1 件', async () => {
      // 原产品仍占额
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(readManagerAccountType).mockResolvedValueOnce('publisher')
      vi.mocked(countManagerProducts).mockResolvedValueOnce(1)

      await expect(productService.createProduct({ title: '换品', managerId: 'm1' })).rejects.toThrow('放单名额已用完')
      expect(insertProduct).not.toHaveBeenCalled()

      // 物理删除后行消失 → 槽位自动释放，无需维护计数
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(readManagerAccountType).mockResolvedValueOnce('publisher')
      vi.mocked(countManagerProducts).mockResolvedValueOnce(0)
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p_new', title: '换品' })

      await productService.createProduct({ title: '换品', managerId: 'm1' })

      expect(insertProduct).toHaveBeenCalledTimes(1)
      expect(insertProduct).toHaveBeenCalledWith(expect.objectContaining({ ownerType: 'publisher' }))
    })

    it('普通经理行为不变：不查名额、可连续建多品、ownerType 固定 manager', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p_new', title: '经理产品' })

      await productService.createProduct({ title: '经理产品一', managerId: 'm1' })
      await productService.createProduct({ title: '经理产品二', managerId: 'm1' })

      expect(insertProduct).toHaveBeenCalledTimes(2)
      expect(vi.mocked(countManagerProducts)).not.toHaveBeenCalled()
      expect(insertProduct).toHaveBeenCalledWith(expect.objectContaining({ ownerType: 'manager' }))
    })

    it('并发建品撞上团队放单槽位唯一索引 → ER_DUP_ENTRY 映射为可读 409', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(readManagerAccountType).mockResolvedValueOnce('publisher')
      // 两个并发请求的预检都看到 0，只有库层唯一索引能挡住第二个
      vi.mocked(countManagerProducts).mockResolvedValueOnce(0)
      vi.mocked(insertProduct).mockRejectedValueOnce(
        Object.assign(new Error("Duplicate entry 'm1' for key 'products.uniq_products_publisher_slot'"), {
          code: 'ER_DUP_ENTRY',
        })
      )

      await expect(productService.createProduct({ title: '并发建品', managerId: 'm1' })).rejects.toThrow(
        '放单名额刚刚被占用，请刷新后查看'
      )
    })

    it('团队放单建品：强制 draft + 预付强制 0 + 提交 source=publisher 审核工单', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(queryOne).mockResolvedValueOnce(null)
      vi.mocked(readManagerAccountType).mockResolvedValue('publisher')
      vi.mocked(countManagerProducts).mockResolvedValue(0)
      vi.mocked(insertProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p_new', title: '放单品' })

      await productService.createProduct(
        { title: '放单品', price: 100, prepayRatio: 30, managerId: 'm1', status: 'published' },
        'manager'
      )

      expect(insertProduct).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerType: 'publisher',
          status: 'draft',
          prepayRatio: 0,
        })
      )
      expect(listingRequestMock.submitForProduct).toHaveBeenCalledWith(
        expect.objectContaining({ productId: 'p_new', managerId: 'm1', source: 'publisher' })
      )
    })

    it('团队放单有未结清应缴 → 禁止新建（应缴前置）', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'm1', status: 'active' })
      vi.mocked(readManagerAccountType).mockResolvedValue('publisher')
      vi.mocked(countManagerProducts).mockResolvedValue(0)
      vi.mocked(readManagerUnsettledDue).mockResolvedValueOnce({
        receiptCount: 1,
        dueAmountCents: 12345,
      })

      await expect(
        productService.createProduct({ title: '欠费建品', managerId: 'm1' })
      ).rejects.toThrow('存在未结清应缴（123.45 元）')
      expect(insertProduct).not.toHaveBeenCalled()
    })
  })

  describe('updateProduct', () => {
    it('should throw error when product not found', async () => {
      vi.mocked(queryOne).mockResolvedValue(null)

      await expect(productService.updateProduct('p999', 'm1', {})).rejects.toThrow('产品不存在')
    })

    it('经理按渠道价改价：放单价同步按差价下调，两个价一起写回', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({
        id: 'p1',
        managerId: 'm1',
        status: 'published',
        title: '原产品',
        price: 10,
        priceCents: 1000,
      })
      vi.mocked(updateProduct).mockResolvedValue({ id: 'p1' } as never)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p1', price: 12, channelPrice: 14 } as never)

      await productService.updateProduct('p1', 'm1', { channelPrice: 14 }, 'manager')

      expect(updateProduct).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({ price: 12, channelPrice: 14 })
      )
    })

    it('只改标题等非价格字段时不改渠道价（历史产品不被补价）', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({
        id: 'p1',
        managerId: 'm1',
        status: 'published',
        title: '原产品',
        price: 10,
        priceCents: 1000,
      })
      vi.mocked(updateProduct).mockResolvedValue({ id: 'p1' } as never)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p1' } as never)

      await productService.updateProduct('p1', 'm1', { title: '新标题' }, 'manager')

      const patch = vi.mocked(updateProduct).mock.calls[0][1] as Record<string, unknown>
      expect(patch.channelPrice).toBeUndefined()
      expect(patch.price).toBeUndefined()
    })

    it('经理提交 admin_offline 商品上架时生成审核工单，商品保持下架态', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({
        id: 'p1',
        managerId: 'm1',
        status: 'admin_offline',
        title: '原产品',
      })
      vi.mocked(updateProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p1', status: 'admin_offline' } as never)

      const result = await productService.updateProduct(
        'p1',
        'm1',
        { status: 'published', description: '已整改违规内容' },
        'manager'
      )

      // 不允许经理直接改回 published，只能提交审核
      expect(updateProduct).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({ status: 'admin_offline', description: '已整改违规内容' })
      )
      expect(listingRequestMock.submitForProduct).toHaveBeenCalledWith({
        productId: 'p1',
        productTitle: '原产品',
        managerId: 'm1',
      })
      expect((result as { listingReviewSubmitted?: boolean } | null)?.listingReviewSubmitted).toBe(true)
    })

    it('经理仍不能把 admin_offline 商品改成其它状态', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'p1', managerId: 'm1', status: 'admin_offline' })

      await expect(
        productService.updateProduct('p1', 'm1', { status: 'offline' }, 'manager')
      ).rejects.toThrow('该商品已被管理员下架，仅管理员可恢复')
    })

    it('经理更新普通商品时去掉 publishedBy 伪造字段', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'p1', managerId: 'm1', status: 'published' })
      vi.mocked(updateProduct).mockResolvedValue({ id: 'p1' } as never)

      await productService.updateProduct(
        'p1',
        'm1',
        { status: 'published', publishedBy: '伪造' },
        'manager'
      )

      expect(updateProduct).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({ status: 'published' })
      )
      const patch = vi.mocked(updateProduct).mock.calls[0][1] as Record<string, unknown>
      expect(patch.publishedBy).toBeUndefined()
    })

    it('已上架产品仅改标题时不重复做同链接校验（历史脏数据不影响正常编辑）', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({
        id: 'p1',
        managerId: 'm1',
        status: 'published',
        title: '原产品',
        price: 100,
        priceCents: 10000,
        options: JSON.stringify([{ label: '资料A', redirectUrl: 'https://form.example.com/do?id=1' }]),
      })
      vi.mocked(updateProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p1' } as never)

      await productService.updateProduct('p1', 'm1', { title: '新标题' }, 'manager')

      expect(readPublishedProductsForLinkCheck).not.toHaveBeenCalled()
      expect(updateProduct).toHaveBeenCalledWith('p1', expect.objectContaining({ title: '新标题' }))
    })

    it('已上架产品下调推广费触发同链接校验：存在更高价同链接产品时阻止改价', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({
        id: 'p1',
        managerId: 'm1',
        status: 'published',
        title: '原产品',
        price: 168,
        priceCents: 16800,
        options: JSON.stringify([{ label: '资料A', redirectUrl: 'https://form.example.com/do?id=1' }]),
      })
      vi.mocked(readPublishedProductsForLinkCheck).mockResolvedValueOnce([
        {
          id: 'p_other',
          title: '更高价产品',
          managerId: 'm2',
          managerName: '李经理',
          price: 200,
          options: [{ label: '资料A', redirectUrl: 'https://form.example.com/do?id=1' }],
        },
      ])

      await expect(
        productService.updateProduct('p1', 'm1', { price: 98 }, 'manager')
      ).rejects.toThrow(/疑似二手单/)

      expect(updateProduct).not.toHaveBeenCalled()
    })

    it('管理员可以恢复 admin_offline 商品', async () => {      vi.mocked(queryOne).mockResolvedValueOnce({ id: 'p1', managerId: 'm1', status: 'admin_offline' })
      vi.mocked(updateProduct).mockResolvedValue({ id: 'p1' } as never)

      await productService.updateProduct('p1', '', { status: 'published' }, 'admin')

      expect(updateProduct).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({ status: 'published' })
      )
    })

    it('更新时预付比例超过 85% 直接拒绝，不触达数据层', async () => {
      await expect(
        productService.updateProduct('p1', 'm1', { prepayRatio: 86 }, 'manager')
      ).rejects.toThrow('预付比例不能超过 85%')

      expect(queryOne).not.toHaveBeenCalled()
      expect(updateProduct).not.toHaveBeenCalled()
    })

    it('存量 >85% 产品仅改标题时允许保存，且不静默改写预付比例', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({
        id: 'p1',
        managerId: 'm1',
        status: 'published',
        prepayRatio: 100,
      })
      vi.mocked(updateProduct).mockResolvedValue({ id: 'p1' } as never)

      await productService.updateProduct('p1', 'm1', { title: '只改标题' }, 'manager')

      const patch = vi.mocked(updateProduct).mock.calls[0][1] as Record<string, unknown>
      expect(patch.prepayRatio).toBeUndefined()
    })

    it('编辑商品时已有 publishedAt 原样透传，不被重算', async () => {
      const existingPublishedAt = new Date('2026-11-27T13:30:00.000Z')
      vi.mocked(queryOne).mockResolvedValueOnce({
        id: 'p1',
        managerId: 'm1',
        status: 'published',
        publishedAt: existingPublishedAt,
        prepayRatio: 100,
      })
      vi.mocked(updateProduct).mockResolvedValue({ id: 'p1' } as never)

      await productService.updateProduct('p1', 'm1', { title: '只改标题' }, 'manager')

      const patch = vi.mocked(updateProduct).mock.calls[0][1] as Record<string, unknown>
      expect(patch.publishedAt).toBe(existingPublishedAt)
    })

    it('存量 >85% 产品显式下调到 85% 允许保存', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({
        id: 'p1',
        managerId: 'm1',
        status: 'published',
        prepayRatio: 100,
      })
      vi.mocked(updateProduct).mockResolvedValue({ id: 'p1' } as never)

      await productService.updateProduct('p1', 'm1', { prepayRatio: 85 }, 'manager')

      expect(updateProduct).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({ prepayRatio: 85 })
      )
    })

    it('更新时负价与超限价直接拒绝，不触达数据层', async () => {
      await expect(
        productService.updateProduct('p1', 'm1', { price: -0.01 }, 'manager')
      ).rejects.toThrow('产品价格需在 0-10000 之间')
      await expect(
        productService.updateProduct('p1', 'm1', { price: 20000 }, 'manager')
      ).rejects.toThrow('产品价格需在 0-10000 之间')

      expect(queryOne).not.toHaveBeenCalled()
      expect(updateProduct).not.toHaveBeenCalled()
    })

    it('编辑保存允许重复选项，且选项数据不会被重复拼接', async () => {
      vi.mocked(queryOne).mockResolvedValueOnce({
        id: 'p1',
        managerId: 'm1',
        status: 'offline',
        title: '建行三方-数据x',
        publishedAt: null,
      })
      vi.mocked(updateProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p1' } as never)

      const options = [{ label: '国都证券' }, { label: '国都证券' }]
      await productService.updateProduct('p1', 'm1', { price: 8.5, options }, 'manager')

      expect(updateProduct).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({
          price: 8.5,
          options: [
            { label: '国都证券', limit: '', redirectUrl: '', compoundCode: false },
            { label: '国都证券', limit: '', redirectUrl: '', compoundCode: false },
          ],
        })
      )
      // 选项只应写入一次，不能与已有数据再拼接一份
      const patch = vi.mocked(updateProduct).mock.calls[0][1] as { options: unknown[] }
      expect(patch.options).toHaveLength(options.length)
    })

    it('选项限量为非负整数：合法值归一化，负数/小数/自由文本拒绝', async () => {
      vi.mocked(queryOne).mockResolvedValue({
        id: 'p1',
        managerId: 'm1',
        status: 'offline',
        title: '测试产品',
        publishedAt: null,
      })
      vi.mocked(updateProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p1' } as never)

      await productService.updateProduct(
        'p1',
        'm1',
        { options: [{ label: '选项A', limit: '01' }] },
        'manager'
      )
      expect(updateProduct).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({
          options: [{ label: '选项A', limit: '1', redirectUrl: '', compoundCode: false }],
        })
      )

      for (const invalidLimit of ['-1', '1.5', '限量100']) {
        await expect(
          productService.updateProduct(
            'p1',
            'm1',
            { options: [{ label: '选项A', limit: invalidLimit }] },
            'manager'
          )
        ).rejects.toThrow('选项限制做单量必须为非负整数')
      }
    })

    it('团队放单改品：显式传非 0 预付比例 → 400', async () => {
      vi.mocked(queryOne).mockResolvedValue({
        id: 'p1',
        managerId: 'm1',
        ownerType: 'publisher',
        status: 'draft',
        title: '放单品',
        publishedAt: null,
      })

      await expect(
        productService.updateProduct('p1', 'm1', { prepayRatio: 10 }, 'manager')
      ).rejects.toThrow('团队放单产品不支持预付')
      expect(updateProduct).not.toHaveBeenCalled()
    })

    it('团队放单改品：预付入参一律覆盖为 0（不写非 0 值）', async () => {
      vi.mocked(queryOne).mockResolvedValue({
        id: 'p1',
        managerId: 'm1',
        ownerType: 'publisher',
        status: 'draft',
        title: '放单品',
        publishedAt: null,
        price: 100,
      })
      vi.mocked(updateProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p1' } as never)

      await productService.updateProduct('p1', 'm1', { prepayRatio: 0, price: 100 }, 'manager')

      expect(updateProduct).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({ prepayRatio: 0 })
      )
    })

    it('团队放单提交上架：状态保持 draft，只生成 source=publisher 审核工单', async () => {
      vi.mocked(queryOne).mockResolvedValue({
        id: 'p1',
        managerId: 'm1',
        ownerType: 'publisher',
        status: 'draft',
        title: '放单品',
        publishedAt: null,
        price: 100,
      })
      vi.mocked(updateProduct).mockResolvedValue(undefined)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p1' } as never)

      await productService.updateProduct('p1', 'm1', { status: 'published' }, 'manager')

      expect(updateProduct).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({ status: 'draft' })
      )
      expect(listingRequestMock.submitForProduct).toHaveBeenCalledWith(
        expect.objectContaining({ productId: 'p1', source: 'publisher' })
      )
    })
  })

  describe('offlineAllPublished', () => {
    /** 让 updateProduct 内部查询到的存量产品均为已发布且属于 m1 */
    const mockExistingPublishedRows = () => {
      vi.mocked(queryOne).mockImplementation(async (_sql: string, params?: unknown[]) => {
        const id = String(params?.[0] || '')
        return { id, managerId: 'm1', status: 'published', title: `产品${id}` }
      })
      vi.mocked(readProduct).mockImplementation(async (id: string) => ({ id, status: 'offline' }) as never)
    }

    it('只按 managerId 查询本人已发布产品，逐条下架并返回成功数量', async () => {
      vi.mocked(query).mockResolvedValue([
        { id: 'p1', title: '产品一' },
        { id: 'p2', title: '产品二' },
      ])
      mockExistingPublishedRows()
      vi.mocked(updateProduct).mockResolvedValue(undefined)

      const result = await productService.offlineAllPublished('m1')

      expect(query).toHaveBeenCalledWith(
        expect.stringContaining('WHERE managerId = ? AND status = ?'),
        ['m1', 'published']
      )
      expect(updateProduct).toHaveBeenCalledTimes(2)
      expect(updateProduct).toHaveBeenCalledWith('p1', expect.objectContaining({ status: 'offline' }))
      expect(updateProduct).toHaveBeenCalledWith('p2', expect.objectContaining({ status: 'offline' }))
      expect(result).toEqual({ total: 2, successCount: 2, failureCount: 0, failures: [] })
    })

    it('单条失败不阻断其它产品，失败原因随结果返回', async () => {
      vi.mocked(query).mockResolvedValue([
        { id: 'p1', title: '产品一' },
        { id: 'p2', title: '产品二' },
        { id: 'p3', title: '产品三' },
      ])
      mockExistingPublishedRows()
      vi.mocked(updateProduct).mockImplementation(async (id: string) => {
        if (id === 'p2') throw new Error('该商品已被管理员下架，仅管理员可恢复')
        return undefined
      })

      const result = await productService.offlineAllPublished('m1')

      expect(result.total).toBe(3)
      expect(result.successCount).toBe(2)
      expect(result.failureCount).toBe(1)
      expect(result.failures).toEqual([
        {
          productId: 'p2',
          productTitle: '产品二',
          reason: '该商品已被管理员下架，仅管理员可恢复',
        },
      ])
      expect(updateProduct).toHaveBeenCalledWith('p3', expect.objectContaining({ status: 'offline' }))
    })

    it('没有已发布产品时返回全 0，不触发任何写入', async () => {
      vi.mocked(query).mockResolvedValue([])

      const result = await productService.offlineAllPublished('m1')

      expect(result).toEqual({ total: 0, successCount: 0, failureCount: 0, failures: [] })
      expect(updateProduct).not.toHaveBeenCalled()
    })
  })

  describe('deleteProduct', () => {
    it('should throw error when product not found', async () => {
      vi.mocked(readProducts).mockResolvedValue([])

      await expect(productService.deleteProduct('p999', 'm1')).rejects.toThrow('产品不存在')
    })

    it('should throw error when no permission', async () => {
      vi.mocked(readProducts).mockResolvedValue([{ id: 'p1', managerId: 'm2' }])

      await expect(productService.deleteProduct('p1', 'm1')).rejects.toThrow('无权操作此产品')
    })

    it('存在佣金快照引用时拒绝删除', async () => {
      vi.mocked(readProducts).mockResolvedValue([{ id: 'p1', managerId: 'm1' }])
      vi.mocked(queryOne).mockResolvedValue({ count: 2 })

      await expect(productService.deleteProduct('p1', 'm1')).rejects.toThrow('存在佣金快照记录')
      expect(deleteProduct).not.toHaveBeenCalled()
    })

    it('无佣金快照引用时正常删除并清理缓存', async () => {
      vi.mocked(readProducts).mockResolvedValue([{ id: 'p1', managerId: 'm1' }])
      vi.mocked(queryOne).mockResolvedValue({ count: 0 })
      vi.mocked(deleteProduct).mockResolvedValue(undefined)

      await productService.deleteProduct('p1', 'm1')

      expect(deleteProduct).toHaveBeenCalledWith('p1')
      expect(cacheMock.delete).toHaveBeenCalledWith('product:p1')
      expect(cacheMock.deletePattern).toHaveBeenCalledWith('product:list:*')
    })
  })
})
