/**
 * useCategoryAdmin 一键派单导出单元测试：分页拉全量、总量不完整时阻断导出
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Product } from '@promo/shared/types'

const {
  get,
  post,
  buildDispatchRows,
  buildSnapshotItems,
  computeDispatchDiff,
  createDispatchWorkbook,
  appendQrCodeToWorkbook,
  createDispatchImageDataUrl,
  downloadWorkbook,
  getDispatchDateStr,
  listUnresolvedCategoryTitles,
  msgSuccess,
  msgError,
  msgInfo,
  msgWarning,
} = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  buildDispatchRows: vi.fn(),
  buildSnapshotItems: vi.fn(),
  computeDispatchDiff: vi.fn(),
  createDispatchWorkbook: vi.fn(),
  appendQrCodeToWorkbook: vi.fn(),
  createDispatchImageDataUrl: vi.fn(),
  downloadWorkbook: vi.fn(),
  getDispatchDateStr: vi.fn(() => '2026-11-21'),
  listUnresolvedCategoryTitles: vi.fn(),
  msgSuccess: vi.fn(),
  msgError: vi.fn(),
  msgInfo: vi.fn(),
  msgWarning: vi.fn(),
}))

vi.mock('@promo/shared/utils/request', () => ({ get, post, put: vi.fn(), del: vi.fn() }))
vi.mock('@promo/shared/utils/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('element-plus', () => ({
  ElMessage: { success: msgSuccess, error: msgError, info: msgInfo, warning: msgWarning },
  ElMessageBox: { confirm: vi.fn() },
}))
vi.mock('../../utils', () => ({
  buildDispatchRows,
  buildSnapshotItems,
  computeDispatchDiff,
  createDispatchWorkbook,
  appendQrCodeToWorkbook,
  createDispatchImageDataUrl,
  downloadWorkbook,
  getDispatchDateStr,
  listUnresolvedCategoryTitles,
}))

import { useCategoryAdmin } from '../useCategoryAdmin'

const ok = (data: unknown) => ({ code: 0, message: 'ok', data })

const makeProduct = (index: number): Product => ({
  id: `p${index}`,
  title: `产品${index}`,
  category: 'c1',
  price: 10,
  description: '',
}) as Product

/** 按后端行为分页返回产品：单页最多 100 条 */
function mockProducts(total: number, options: { stopAfterPages?: number } = {}) {
  get.mockImplementation((url: string, params?: Record<string, unknown>) => {
    if (url === '/products') {
      const page = Number(params?.page || 1)
      const pageSize = Number(params?.pageSize || 100)
      const reachedLimit = options.stopAfterPages !== undefined && page > options.stopAfterPages
      const start = (page - 1) * pageSize
      const count = reachedLimit ? 0 : Math.min(pageSize, Math.max(total - start, 0))
      const list = Array.from({ length: count }, (_, i) => makeProduct(start + i))
      return Promise.resolve(ok({ list, total, page, pageSize }))
    }
    if (url === '/categories') return Promise.resolve(ok({ list: [] }))
    if (url === '/admin/dispatch-export/baseline') {
      return Promise.resolve(ok({ items: [{ id: 'old', categoryName: 'c1', title: '旧产品', price: 10, description: '', options: [] }] }))
    }
    if (url === '/admin/qrcodes/default') return Promise.resolve(ok(null))
    return Promise.resolve(ok(null))
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  createDispatchWorkbook.mockResolvedValue({ marker: 'workbook' })
  createDispatchImageDataUrl.mockResolvedValue('data:image/png;base64,img')
  downloadWorkbook.mockResolvedValue(undefined)
  buildDispatchRows.mockReturnValue([])
  buildSnapshotItems.mockReturnValue([])
  computeDispatchDiff.mockReturnValue({ statusById: new Map(), offlineRows: [] })
  listUnresolvedCategoryTitles.mockReturnValue([])
  post.mockResolvedValue(ok({ id: 1 }))
})

describe('useCategoryAdmin - exportProducts', () => {
  it('产品超过 100 条时循环分页拉全量，导出条数完整', async () => {
    mockProducts(250)

    const { exportProducts } = useCategoryAdmin()
    await exportProducts('fallback-qr')

    const productCalls = get.mock.calls.filter(call => call[0] === '/products')
    expect(productCalls.map(call => call[1]?.page)).toEqual([1, 2, 3])
    expect(productCalls.every(call => call[1]?.pageSize === 100)).toBe(true)
    expect(productCalls[0][1]).toMatchObject({ adminMode: 'true', status: 'published' })

    expect(createDispatchWorkbook).toHaveBeenCalledTimes(1)
    expect(createDispatchWorkbook.mock.calls[0][0]).toHaveLength(250)
    expect(downloadWorkbook).toHaveBeenCalledTimes(1)
    expect(msgSuccess).toHaveBeenCalledWith('派单表导出成功')
  })

  it('实际拉取条数小于 total 时阻断导出并明确提示，不生成残缺派单表', async () => {
    // total 声称 250，但第 2 页起返回空，模拟后端数据异常/被截断
    mockProducts(250, { stopAfterPages: 1 })

    const { exportProducts } = useCategoryAdmin()
    await exportProducts('fallback-qr')

    expect(createDispatchWorkbook).not.toHaveBeenCalled()
    expect(downloadWorkbook).not.toHaveBeenCalled()
    expect(msgError).toHaveBeenCalledTimes(1)
    expect(String(msgError.mock.calls[0][0])).toContain('未拉取完整')
    expect(String(msgError.mock.calls[0][0])).toContain('100/250')
  })

  it('没有任何开放产品时仅提示，不生成文件', async () => {
    mockProducts(0)

    const { exportProducts } = useCategoryAdmin()
    await exportProducts('fallback-qr')

    expect(msgInfo).toHaveBeenCalledWith('暂无开放的产品')
    expect(createDispatchWorkbook).not.toHaveBeenCalled()
    expect(downloadWorkbook).not.toHaveBeenCalled()
  })

  it('首次导出无基线：状态列留空，导出后写入快照建立基线', async () => {
    get.mockImplementation((url: string) => {
      if (url === '/products') return Promise.resolve(ok({ list: [makeProduct(1), makeProduct(2)], total: 2 }))
      if (url === '/categories') return Promise.resolve(ok({ list: [] }))
      if (url === '/admin/dispatch-export/baseline') return Promise.resolve(ok({ items: [] }))
      return Promise.resolve(ok(null))
    })
    buildDispatchRows.mockReturnValue([{ productId: 'p1' }, { productId: 'p2' }])
    buildSnapshotItems.mockReturnValue([{ id: 'p1' }, { id: 'p2' }])
    computeDispatchDiff.mockReturnValue({ statusById: new Map(), offlineRows: [] })

    const { exportProducts } = useCategoryAdmin()
    await exportProducts('fallback-qr')

    expect(computeDispatchDiff).toHaveBeenCalledWith(expect.any(Array), [])
    expect(post).toHaveBeenCalledWith('/admin/dispatch-export/snapshots', { items: [{ id: 'p1' }, { id: 'p2' }] })
    expect(msgSuccess).toHaveBeenCalledWith('派单表导出成功，已建立对比基线')
  })

  it('基线读取失败时仍导出，状态列留空且不推进基线', async () => {
    get.mockImplementation((url: string) => {
      if (url === '/products') return Promise.resolve(ok({ list: [makeProduct(1)], total: 1 }))
      if (url === '/categories') return Promise.resolve(ok({ list: [] }))
      if (url === '/admin/dispatch-export/baseline') return Promise.reject(new Error('network'))
      return Promise.resolve(ok(null))
    })

    const { exportProducts } = useCategoryAdmin()
    await exportProducts('fallback-qr')

    expect(downloadWorkbook).toHaveBeenCalledTimes(1)
    expect(post).not.toHaveBeenCalled()
    expect(msgWarning).toHaveBeenCalledWith(expect.stringContaining('未能读取上次导出基线'))
  })

  it('快照保存失败时提示基线未更新，不影响已导出的文件', async () => {
    mockProducts(2)
    post.mockRejectedValue(new Error('db down'))

    const { exportProducts } = useCategoryAdmin()
    await exportProducts('fallback-qr')

    expect(downloadWorkbook).toHaveBeenCalledTimes(1)
    expect(msgWarning).toHaveBeenCalledWith(expect.stringContaining('对比基线保存失败'))
  })

  it('仍有产品无法解析分类时明确提示，不静默显示「未分类」', async () => {
    mockProducts(2)
    listUnresolvedCategoryTitles.mockReturnValue(['产品1'])

    const { exportProducts } = useCategoryAdmin()
    await exportProducts('fallback-qr')

    expect(msgWarning).toHaveBeenCalledWith(expect.stringContaining('未能匹配到分类'))
    expect(msgWarning).toHaveBeenCalledWith(expect.stringContaining('产品1'))
  })
})

describe('useCategoryAdmin - exportProductsImage', () => {
  it('图片导出使用默认二维码，返回图片数据与文件名', async () => {
    mockProducts(3)
    get.mockImplementation((url: string) => {
      if (url === '/products') {
        return Promise.resolve(ok({ list: [makeProduct(1), makeProduct(2), makeProduct(3)], total: 3 }))
      }
      if (url === '/categories') return Promise.resolve(ok({ list: [] }))
      if (url === '/admin/qrcodes/default') return Promise.resolve(ok({ id: 'q1', dataUrl: 'data:image/png;base64,default-qr' }))
      return Promise.resolve(ok(null))
    })

    const { exportProductsImage } = useCategoryAdmin()
    const result = await exportProductsImage('fallback-qr')

    expect(createDispatchImageDataUrl).toHaveBeenCalledTimes(1)
    const [products, categories, qr, , diff] = createDispatchImageDataUrl.mock.calls[0]
    expect(products).toHaveLength(3)
    expect(categories).toEqual([])
    expect(qr).toBe('data:image/png;base64,default-qr')
    expect(diff).toEqual({ statusById: expect.any(Map), offlineRows: [] })
    expect(result?.dataUrl).toBe('data:image/png;base64,img')
    expect(result?.fileName).toMatch(/^派单表_\d{4}-\d{2}-\d{2}\.png$/)
  })

  it('基线读取失败时仍导出图片，状态列为空', async () => {
    get.mockImplementation((url: string) => {
      if (url === '/products') return Promise.resolve(ok({ list: [makeProduct(1)], total: 1 }))
      if (url === '/categories') return Promise.resolve(ok({ list: [] }))
      if (url === '/admin/dispatch-export/baseline') return Promise.reject(new Error('network'))
      return Promise.resolve(ok(null))
    })

    const { exportProductsImage } = useCategoryAdmin()
    const result = await exportProductsImage('fallback-qr')

    expect(result?.dataUrl).toBe('data:image/png;base64,img')
    expect(computeDispatchDiff).toHaveBeenCalledWith(expect.any(Array), [])
  })

  it('默认二维码获取失败时回退到弹窗内二维码', async () => {
    mockProducts(2)

    const { exportProductsImage } = useCategoryAdmin()
    await exportProductsImage('fallback-qr')

    expect(createDispatchImageDataUrl.mock.calls[0][2]).toBe('fallback-qr')
  })

  it('产品未拉全量时阻断图片导出', async () => {
    mockProducts(250, { stopAfterPages: 1 })

    const { exportProductsImage } = useCategoryAdmin()
    const result = await exportProductsImage('fallback-qr')

    expect(result).toBeNull()
    expect(createDispatchImageDataUrl).not.toHaveBeenCalled()
    expect(msgError).toHaveBeenCalledTimes(1)
  })
})
