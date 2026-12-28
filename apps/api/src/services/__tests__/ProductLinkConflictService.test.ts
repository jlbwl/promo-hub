import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMock = vi.hoisted(() => ({
  readPublishedProductsForLinkCheck: vi.fn(async () => []),
  updateProduct: vi.fn(async () => undefined),
  insertOperationLog: vi.fn(async () => undefined),
  readManager: vi.fn(async () => null),
  insertManagerNotifications: vi.fn(async () => 1),
}))

/** 带真实 SET NX 语义的假缓存：让发布锁在单测里真的互斥 */
const cacheMock = vi.hoisted(() => {
  const store = new Map<string, unknown>()
  return {
    store,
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
    delete: vi.fn(async (key: string) => {
      store.delete(key)
    }),
    deletePattern: vi.fn(async (pattern: string) => {
      const prefix = pattern.replace(/\*$/, '')
      for (const key of Array.from(store.keys())) {
        if (key.startsWith(prefix)) store.delete(key)
      }
    }),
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

import { productLinkConflictService } from '../ProductLinkConflictService.js'

const LINK = 'https://form.example.com/submit?id=1001'

const publishedProduct = (overrides: Partial<{
  id: string
  title: string
  managerId: string
  managerName: string
  price: number
  options: Array<{ label: string; redirectUrl?: string }>
}> = {}) => ({
  id: 'p_old',
  title: '已上架产品',
  managerId: 'm2',
  managerName: '李经理',
  price: 100,
  options: [{ label: '资料A', redirectUrl: LINK }],
  ...overrides,
})

describe('ProductLinkConflictService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    cacheMock.store.clear()
  })

  it('没有任何做单链接时不查库直接放行', async () => {
    const result = await productLinkConflictService.assertCanPublish({
      productTitle: '无链接产品',
      price: 10,
      options: [{ label: '资料A', redirectUrl: '  ' }],
    })

    expect(result).toEqual({ replaced: [] })
    expect(dataMock.readPublishedProductsForLinkCheck).not.toHaveBeenCalled()
  })

  it('链接归一化后比对：忽略空白/大小写/协议/www/末尾斜杠差异', async () => {
    dataMock.readPublishedProductsForLinkCheck.mockResolvedValueOnce([publishedProduct({ price: 98 })])

    const result = await productLinkConflictService.assertCanPublish({
      productTitle: '新商品',
      price: 168,
      options: [{ label: '资料A', redirectUrl: ' HTTPS://www.form.example.com/submit/?id=1001 ' }],
    })

    expect(result.replaced).toHaveLength(1)
    expect(result.replaced[0].productId).toBe('p_old')
  })

  it('新上架价低于同链接已上架产品：阻止上架，提示含产品名/渠道经理/价格/链接与二手单语义', async () => {
    dataMock.readPublishedProductsForLinkCheck.mockResolvedValueOnce([publishedProduct({ price: 168 })])

    const error = await productLinkConflictService
      .assertCanPublish({
        productTitle: '低价二手单',
        price: 98,
        options: [{ label: '资料A', redirectUrl: LINK }],
      })
      .catch((err) => err as { code: number; statusCode: number; message: string })

    expect(error.code).toBe(3007)
    expect(error.statusCode).toBe(409)
    expect(error.message).toContain('疑似二手单')
    expect(error.message).toContain('已上架产品')
    expect(error.message).toContain('李经理')
    expect(error.message).toContain('168.00 元')
    expect(error.message).toContain(LINK)
  })

  it('新上架价高于同链接已上架产品：放行并返回需要强制下架的旧产品', async () => {
    dataMock.readPublishedProductsForLinkCheck.mockResolvedValueOnce([publishedProduct({ price: 98 })])

    const result = await productLinkConflictService.assertCanPublish({
      productTitle: '高价一手单',
      price: 168,
      options: [{ label: '资料A', redirectUrl: LINK }],
    })

    expect(result.replaced.map((item) => item.productId)).toEqual(['p_old'])
    expect(productLinkConflictService.buildNotice(result)).toContain('已自动下架低价产品')
  })

  it('价格相同：拦下上架，提示已存在同一做单链接的产品', async () => {
    dataMock.readPublishedProductsForLinkCheck.mockResolvedValueOnce([publishedProduct({ price: 100 })])

    const error = await productLinkConflictService
      .assertCanPublish({
        productTitle: '同价商品',
        price: 100,
        options: [{ label: '资料A', redirectUrl: LINK }],
      })
      .catch((err) => err as { code: number; message: string })

    expect(error.code).toBe(3007)
    expect(error.message).toContain('同一做单链接已存在同价产品')
    expect(error.message).toContain('已上架产品')
    expect(error.message).toContain(LINK)
  })

  it('历史脏数据：同链接多个已上架产品按最高价比较，阻止时列出全部冲突产品', async () => {
    dataMock.readPublishedProductsForLinkCheck.mockResolvedValueOnce([
      publishedProduct({ id: 'p_low', title: '低价产品', price: 80 }),
      publishedProduct({ id: 'p_high', title: '高价产品', price: 200 }),
    ])

    const error = await productLinkConflictService
      .assertCanPublish({
        productTitle: '中间价产品',
        price: 150,
        options: [{ label: '资料A', redirectUrl: LINK }],
      })
      .catch((err) => err as { message: string })

    // 150 < 最高价 200 → 阻止，且两个冲突产品都要出现在提示里
    expect(error.message).toContain('低价产品')
    expect(error.message).toContain('高价产品')
    expect(error.message).toContain('200.00 元')
  })

  it('历史脏数据：新价高于最高价时，低于新价的旧产品全部下架', async () => {
    dataMock.readPublishedProductsForLinkCheck.mockResolvedValueOnce([
      publishedProduct({ id: 'p_low', price: 80 }),
      publishedProduct({ id: 'p_high', price: 200 }),
    ])

    const result = await productLinkConflictService.assertCanPublish({
      productTitle: '最高价产品',
      price: 260,
      options: [{ label: '资料A', redirectUrl: LINK }],
    })

    expect(result.replaced.map((item) => item.productId).sort()).toEqual(['p_high', 'p_low'])
  })

  it('比对时排除自身（编辑已上架产品不与自己冲突）', async () => {
    await productLinkConflictService.assertCanPublish({
      productId: 'p_self',
      productTitle: '自身商品',
      price: 100,
      options: [{ label: '资料A', redirectUrl: LINK }],
    })

    expect(dataMock.readPublishedProductsForLinkCheck).toHaveBeenCalledWith('p_self')
  })

  it('不同做单路径不算冲突', async () => {
    dataMock.readPublishedProductsForLinkCheck.mockResolvedValueOnce([
      publishedProduct({ options: [{ label: '资料B', redirectUrl: 'https://form.example.com/other?id=1002' }] }),
    ])

    const result = await productLinkConflictService.assertCanPublish({
      productTitle: '新商品',
      price: 100,
      options: [{ label: '资料A', redirectUrl: LINK }],
    })

    expect(result).toEqual({ replaced: [] })
  })

  it('强制下架写入二手单替换原因、清理缓存并写操作日志', async () => {
    dataMock.readManager.mockResolvedValueOnce({ name: '王经理' } as never)

    await productLinkConflictService.forceOfflineReplaced(
      [
        {
          productId: 'p_old',
          title: '低价产品',
          managerId: 'm2',
          managerName: '李经理',
          price: 98,
          link: LINK,
        },
      ],
      { productTitle: '高价一手单', managerId: 'm1', price: 168 }
    )

    expect(dataMock.updateProduct).toHaveBeenCalledWith(
      'p_old',
      expect.objectContaining({ status: 'offline', offlineReason: expect.stringContaining('疑似二手单') })
    )
    const patch = dataMock.updateProduct.mock.calls[0][1] as { offlineReason: string }
    expect(patch.offlineReason).toContain('高价一手单')
    expect(patch.offlineReason).toContain('168.00 元')
    expect(patch.offlineReason).toContain('王经理')
    expect(patch.offlineReason).toContain(LINK)
    expect(cacheMock.delete).toHaveBeenCalledWith('product:p_old')
    expect(cacheMock.deletePattern).toHaveBeenCalledWith('product:list:*')

    const log = dataMock.insertOperationLog.mock.calls[0][0] as {
      operationType: string
      targetId: string
      reason: string
    }
    expect(log.operationType).toBe('offline')
    expect(log.targetId).toBe('p_old')
    expect(log.reason).toContain('疑似二手单')

    // 站内消息：写给被下架产品所属渠道经理，内容含双方产品信息与处理建议
    expect(dataMock.insertManagerNotifications).toHaveBeenCalledTimes(1)
    const notice = dataMock.insertManagerNotifications.mock.calls[0][0] as Array<{
      managerId: string
      type: string
      title: string
      content: string
    }>
    expect(notice[0].managerId).toBe('m2')
    expect(notice[0].type).toBe('product_offline')
    expect(notice[0].title).toContain('低价产品')
    expect(notice[0].content).toContain('低价产品')
    expect(notice[0].content).toContain(LINK)
    expect(notice[0].content).toContain('高价一手单')
    expect(notice[0].content).toContain('王经理')
    expect(notice[0].content).toContain('重新上架')
  })

  it('消息写入失败只记日志，下架结果不回滚也不抛错', async () => {
    dataMock.readManager.mockResolvedValueOnce({ name: '王经理' } as never)
    dataMock.insertManagerNotifications.mockRejectedValueOnce(new Error('notification table down'))

    await expect(
      productLinkConflictService.forceOfflineReplaced(
        [
          {
            productId: 'p_old',
            title: '低价产品',
            managerId: 'm2',
            managerName: '李经理',
            price: 98,
            link: LINK,
          },
        ],
        { productTitle: '高价产品', managerId: 'm1', price: 168 }
      )
    ).resolves.toBeUndefined()

    // 下架与日志已经完成，通知失败不影响它们
    expect(dataMock.updateProduct).toHaveBeenCalledWith(
      'p_old',
      expect.objectContaining({ status: 'offline' })
    )
    expect(dataMock.insertOperationLog).toHaveBeenCalledTimes(1)
  })

  it('下架写入失败不影响其它产品，也不抛出异常', async () => {
    dataMock.updateProduct.mockRejectedValueOnce(new Error('db down'))

    await expect(
      productLinkConflictService.forceOfflineReplaced(
        [
          {
            productId: 'p_low',
            title: '低价产品',
            managerId: 'm2',
            managerName: '李经理',
            price: 80,
            link: LINK,
          },
          {
            productId: 'p_mid',
            title: '中价产品',
            managerId: 'm3',
            managerName: '赵经理',
            price: 90,
            link: LINK,
          },
        ],
        { productTitle: '高价产品', managerId: 'm1', price: 168 }
      )
    ).resolves.toBeUndefined()

    expect(dataMock.updateProduct).toHaveBeenCalledTimes(2)
  })

  describe('publish lock', () => {
    it('同一做单链接并发上架：只有一方成功，另一方在锁内重新校验后被 409 拦下', async () => {
      // 模拟真实库：已上架列表随写入变化
      const publishedRows: Array<{
        id: string
        title: string
        managerId: string
        managerName: string
        price: number
        options: Array<{ label: string; redirectUrl: string }>
      }> = []
      dataMock.readPublishedProductsForLinkCheck.mockImplementation(async () => [...publishedRows])

      // 让第一个请求的写入慢一点，制造并发窗口
      let releaseFirstWrite: (() => void) | undefined
      const firstWriteBlocked = new Promise<void>((resolve) => {
        releaseFirstWrite = resolve
      })

      const high = productLinkConflictService.guardPublish(
        { productTitle: '高价产品', managerId: 'm1', price: 168, options: [{ label: '资料A', redirectUrl: LINK }] },
        async () => {
          await firstWriteBlocked
          publishedRows.push({
            id: 'p_high',
            title: '高价产品',
            managerId: 'm1',
            managerName: '王经理',
            price: 168,
            options: [{ label: '资料A', redirectUrl: LINK }],
          })
          return 'created-high'
        }
      )

      const low = productLinkConflictService.guardPublish(
        { productTitle: '低价产品', managerId: 'm2', price: 98, options: [{ label: '资料A', redirectUrl: LINK }] },
        async () => {
          publishedRows.push({
            id: 'p_low',
            title: '低价产品',
            managerId: 'm2',
            managerName: '李经理',
            price: 98,
            options: [{ label: '资料A', redirectUrl: LINK }],
          })
          return 'created-low'
        }
      )

      // 等第二个请求进入等锁状态后再放行第一个
      await new Promise((resolve) => setTimeout(resolve, 80))
      releaseFirstWrite?.()

      await expect(high).resolves.toMatchObject({ result: 'created-high' })
      const lowError = await low.catch((err) => err as { code: number; statusCode: number })
      expect(lowError.code).toBe(3007)
      expect(lowError.statusCode).toBe(409)

      // 只落库了高价产品，锁全部释放
      expect(publishedRows.map((row) => row.id)).toEqual(['p_high'])
      expect(cacheMock.store.size).toBe(0)
    })

    it('抢锁超时返回可读的 409 提示，而不是 500', async () => {
      // 一直抢不到锁
      cacheMock.setIfAbsent.mockResolvedValue(false)

      const error = await productLinkConflictService
        .guardPublish(
          { productTitle: '新品', managerId: 'm1', price: 100, options: [{ label: '资料A', redirectUrl: LINK }] },
          async () => 'created'
        )
        .catch((err) => err as { code: number; statusCode: number; message: string })

      expect(error.code).toBe(3008)
      expect(error.statusCode).toBe(409)
      expect(error.message).toContain('稍后重试')
    })

    it('无做单链接时不加锁，也不产生锁键', async () => {
      const guarded = await productLinkConflictService.guardPublish(
        { productTitle: '无链接产品', managerId: 'm1', price: 10, options: [{ label: '资料A' }] },
        async () => 'created'
      )

      expect(guarded.result).toBe('created')
      expect(cacheMock.setIfAbsent).not.toHaveBeenCalled()
    })
  })
})
