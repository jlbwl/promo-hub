/**
 * AI 工作台服务编排测试：分析 → 预览缓存 → 提交写库（依赖全部 mock）
 *
 * 覆盖：新建草稿、上架产品改价需二次确认、提交后预览失效（防重复执行）、
 * 审计日志写入。价格表与 docx 使用真实样本夹具。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import sheetWords from '../../utils/__tests__/fixtures/aiWorkbench/sheetWords.json'
import docxSample from '../../utils/__tests__/fixtures/aiWorkbench/docxSample.json'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  readProduct: vi.fn(),
  createProduct: vi.fn(),
  updateProduct: vi.fn(),
  logAdminOperation: vi.fn(),
  submitForProduct: vi.fn()
}))

const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn()
}))

const cacheStore = vi.hoisted(() => new Map<string, unknown>())
const cacheMock = vi.hoisted(() => ({
  get: vi.fn(async (key: string) => cacheStore.get(key) ?? null),
  set: vi.fn(async (key: string, value: unknown) => {
    cacheStore.set(key, value)
  }),
  delete: vi.fn(async (key: string) => {
    cacheStore.delete(key)
  }),
  setIfAbsent: vi.fn(async (key: string, value: unknown) => {
    if (cacheStore.has(`lock:${key}`)) return false
    cacheStore.set(`lock:${key}`, value)
    return true
  }),
  releaseIfMatch: vi.fn(async (key: string) => {
    cacheStore.delete(`lock:${key}`)
    return true
  })
}))

vi.mock('../../db.js', () => ({ query: mocks.query, queryOne: vi.fn() }))
vi.mock('../cache/index.js', () => ({ getCacheService: () => cacheMock }))
vi.mock('../../data/index.js', () => ({ readProduct: mocks.readProduct }))
vi.mock('../ProductService.js', () => ({
  productService: {
    createProduct: mocks.createProduct,
    updateProduct: mocks.updateProduct
  }
}))
vi.mock('../../utils/auditLog.js', () => ({ logAdminOperation: mocks.logAdminOperation }))
vi.mock('../../utils/logger.js', () => ({ default: loggerMock }))
vi.mock('../ProductListingRequestService.js', () => ({
  productListingRequestService: { submitForProduct: mocks.submitForProduct }
}))

const { AiWorkbenchService } = await import('../AiWorkbenchService.js')

const MANAGER_ID = 'm1'

async function buildDocx(): Promise<Buffer> {
  const zip = new JSZip()
  zip.file('word/document.xml', docxSample.documentXml)
  zip.file('word/media/image1.png', Buffer.from(docxSample.qrPngBase64, 'base64'))
  return zip.generateAsync({ type: 'nodebuffer' })
}

function fakeRequest(): never {
  return { user: { id: MANAGER_ID, role: 'manager', phone: '13800000000' } } as never
}

describe('AiWorkbenchService', () => {
  let service: InstanceType<typeof AiWorkbenchService>

  beforeEach(() => {
    cacheStore.clear()
    vi.clearAllMocks()
    mocks.query.mockResolvedValue([])
    service = new AiWorkbenchService()
  })

  it('分析：库内无同编号产品 → 生成新建草稿预览并缓存', async () => {
    const result = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: sheetWords,
      docs: [{ fileName: '12.24-财通不限三任意卡-数据-12299.docx', buffer: await buildDocx() }]
    })

    expect(result.items).toHaveLength(1)
    const item = result.items[0]
    expect(item.action).toBe('create')
    // 默认全局扣减 2 元：原始 12 → 入库 10
    expect(item.price).toBe(10)
    expect(item.sheetPrice).toBe(12)
    expect(result.priceDeduction).toBe(2)
    expect(item.title).toBe('财通不限三任意卡-数据')
    expect(item.optionLabel).toBe('财通不限三任意卡-12299')
    expect(item.options).toEqual([
      { label: '财通不限三任意卡-12299', redirectUrl: 'https://www.haikebiaodan.com/?id=994301511910998016' }
    ])
    expect(item.link).toBe('https://www.haikebiaodan.com/?id=994301511910998016')
    expect(item.options[0]?.redirectUrl).toBe(item.link)
    expect(item.description).toContain('要求：')
    // docx 正文里的文件名标题段不写入描述
    expect(item.description).not.toContain('12.24-财通不限三任意卡-数据-12299')
    expect(result.sheet.rowCount).toBe(7)
    expect(result.summary.create).toBe(1)
    expect(cacheMock.set).toHaveBeenCalled()
  })

  it('分析：文件名带微信「(1)」重名后缀 → 先清洗再解析，不再报名称不一致', async () => {
    const result = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: sheetWords,
      docs: [{ fileName: '12.24-财通不限三任意卡-数据-12299 (1).docx', buffer: await buildDocx() }]
    })

    const item = result.items[0]
    expect(item.orderNo).toBe('12299')
    expect(item.productName).toBe('财通不限三任意卡')
    expect(item.title).toBe('财通不限三任意卡-数据')
    expect(item.optionLabel).toBe('财通不限三任意卡-12299')
    expect(item.warnings.some((warning) => warning.includes('名称不一致'))).toBe(false)
    expect(loggerMock.info).toHaveBeenCalledWith(
      '检测到系统重名后缀，已将文件名 [12.24-财通不限三任意卡-数据-12299 (1).docx] 清洗为 [12.24-财通不限三任意卡-数据-12299.docx]'
    )
  })

  it('分析：库内产品标题为新格式时，靠选项里的编号续接与匹配', async () => {
    mocks.query.mockResolvedValue([
      {
        id: 'p_1',
        title: '财通不限三任意卡-数据',
        status: 'published',
        price: 12,
        priceCents: 1200,
        options: JSON.stringify([
          { label: '财通不限三任意卡-12299', redirectUrl: 'https://old.example.com/?id=1' }
        ]),
        managerId: MANAGER_ID
      }
    ])
    const result = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: sheetWords,
      docs: [{ fileName: '12.4-财通不限三任意卡-数据-12299.docx', buffer: await buildDocx() }]
    })

    const item = result.items[0]
    expect(item.titleSource).toBe('library')
    expect(item.title).toBe('财通不限三任意卡-数据')
    // 库内仍是未扣减的 12，本批扣减后 10 → 改价 + 换资料
    expect(item.action).toBe('update_price_file')
    expect(item.price).toBe(10)
    expect(item.sheetPrice).toBe(12)
    expect(item.options).toHaveLength(1)
    expect(item.options[0]?.label).toBe('财通不限三任意卡-12299')
    expect(item.options[0]?.redirectUrl).toBe('https://www.haikebiaodan.com/?id=994301511910998016')
  })

  it('提交：新建走 createProduct，状态固定 draft，并写操作日志', async () => {
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: sheetWords,
      docs: [{ fileName: '12.24-财通不限三任意卡-数据-12299.docx', buffer: await buildDocx() }]
    })
    mocks.createProduct.mockResolvedValue({ id: 'p_new', title: preview.items[0].title })
    mocks.submitForProduct.mockResolvedValue({ id: 'plr_1' })

    const result = await service.commit({
      managerId: MANAGER_ID,
      batchToken: preview.batchToken,
      confirmPublishedChanges: false,
      items: [{ itemKey: preview.items[0].itemKey }],
      req: fakeRequest()
    })

    expect(result.summary.success).toBe(1)
    expect(result.results[0].code).toBe('OK_CREATED')
    expect(result.deduction).toEqual({ count: 1, amount: 2 })
    expect(loggerMock.info).toHaveBeenCalledWith('[AI 工作台] 已对 1 个产品统一扣减 2 元')
    const [payload, role] = mocks.createProduct.mock.calls[0]
    expect(role).toBe('manager')
    expect(payload.status).toBe('draft')
    expect(payload.price).toBe(10)
    expect(payload.managerId).toBe(MANAGER_ID)
    expect(payload.title).toBe('财通不限三任意卡-数据')
    expect(payload.options).toEqual([
      { label: '财通不限三任意卡-12299', redirectUrl: 'https://www.haikebiaodan.com/?id=994301511910998016' }
    ])
    expect(mocks.logAdminOperation).toHaveBeenCalledTimes(1)

    // 草稿一律提交上架审核，来源标识供管理后台区分 AI 生成与经理手工提交
    expect(mocks.submitForProduct).toHaveBeenCalledWith({
      productId: 'p_new',
      productTitle: preview.items[0].title,
      managerId: MANAGER_ID,
      requestNote: 'AI 工作台生成草稿，编号 12299',
      source: 'ai_workbench'
    })

    // 预览已被认领：同一批次重复提交被拒绝
    await expect(
      service.commit({
        managerId: MANAGER_ID,
        batchToken: preview.batchToken,
        confirmPublishedChanges: false,
        items: [{ itemKey: preview.items[0].itemKey }],
        req: fakeRequest()
      })
    ).rejects.toThrow('预览已过期')
  })

  it('提交：上架产品未确认 → 拒绝写库；确认后按改价执行', async () => {
    mocks.query.mockResolvedValue([
      {
        id: 'p_1',
        title: '12.19-财通不限三任意卡-数据-12299',
        status: 'published',
        price: 12,
        priceCents: 1200,
        options: JSON.stringify([
          { label: '12.19-财通不限三任意卡-数据-12299', redirectUrl: 'https://old.example.com/?id=1' }
        ]),
        managerId: MANAGER_ID
      }
    ])
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: sheetWords,
      docs: [{ fileName: '12.24-财通不限三任意卡-数据-12299.docx', buffer: await buildDocx() }]
    })
    expect(preview.items[0].action).toBe('update_price_file')
    expect(preview.items[0].requiresPublishedConfirm).toBe(true)

    mocks.readProduct.mockResolvedValue({
      id: 'p_1',
      title: '12.19-财通不限三任意卡-数据-12299',
      status: 'published',
      price: 12,
      managerId: MANAGER_ID,
      options: [{ label: '12.19-财通不限三任意卡-数据-12299', redirectUrl: 'https://old.example.com/?id=1' }],
      description: '<p>旧描述</p>'
    })

    // 未确认：整批被拒绝写库
    const rejected = await service.commit({
      managerId: MANAGER_ID,
      batchToken: preview.batchToken,
      confirmPublishedChanges: false,
      items: [{ itemKey: preview.items[0].itemKey }],
      req: fakeRequest()
    })
    expect(rejected.results[0].code).toBe('FAIL_CONFIRM_REQUIRED')
    expect(mocks.updateProduct).not.toHaveBeenCalled()

    // 确认后重新识别并提交
    const confirmed = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: sheetWords,
      docs: [{ fileName: '12.24-财通不限三任意卡-数据-12299.docx', buffer: await buildDocx() }]
    })
    mocks.updateProduct.mockResolvedValue({})
    const done = await service.commit({
      managerId: MANAGER_ID,
      batchToken: confirmed.batchToken,
      confirmPublishedChanges: true,
      items: [{ itemKey: confirmed.items[0].itemKey }],
      req: fakeRequest()
    })
    expect(done.results[0].code).toBe('OK_PRICE_FILE_UPDATED')
    expect(done.deduction).toEqual({ count: 1, amount: 2 })
    expect(mocks.updateProduct).toHaveBeenCalledTimes(1)
    const [, managerId, updateData] = mocks.updateProduct.mock.calls[0]
    expect(managerId).toBe(MANAGER_ID)
    // 写库价为扣减后的 10，而不是价格表原始 12
    expect(updateData.price).toBe(10)
    expect(updateData.options?.[0]?.redirectUrl).toBe('https://www.haikebiaodan.com/?id=994301511910998016')
    expect(mocks.logAdminOperation).toHaveBeenCalledTimes(1)
  })
})
