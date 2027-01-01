/**
 * AI 工作台服务编排测试：分析 → 预览缓存 → 提交写库（依赖全部 mock）
 *
 * 覆盖：新建草稿、上架产品改价需二次确认、提交后预览失效（防重复执行）、
 * 审计日志写入。价格表与 docx 使用真实样本夹具。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import sheetWords from '../../utils/__tests__/fixtures/aiWorkbench/sheetWords.json'
import positionalSheetWords from '../../utils/__tests__/fixtures/aiWorkbench/positionalSheetWords.json'
import positionalDocs from '../../utils/__tests__/fixtures/aiWorkbench/positionalDocs.json'
import docxSample from '../../utils/__tests__/fixtures/aiWorkbench/docxSample.json'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  readProduct: vi.fn(),
  createProduct: vi.fn(),
  updateProduct: vi.fn(),
  logAdminOperation: vi.fn(),
  submitForProduct: vi.fn(),
  saveAutoCoverImage: vi.fn(async () => ({ url: '/uploads/covers/autocover_test.jpg' }))
}))

const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn()
}))

// 团队放单名额：默认普通经理，用例内按需改写（批量建品整体预检依赖）
const publisherMock = vi.hoisted(() => ({
  readManagerAccountType: vi.fn(async () => 'manager'),
  readPublisherQuota: vi.fn(async () => 1),
  countManagerProducts: vi.fn(async () => 0)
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
vi.mock('../../data/index.js', () => ({ readProduct: mocks.readProduct, ...publisherMock }))
vi.mock('../ProductService.js', () => ({
  productService: {
    createProduct: mocks.createProduct,
    updateProduct: mocks.updateProduct
  }
}))
vi.mock('../../utils/auditLog.js', () => ({ logAdminOperation: mocks.logAdminOperation }))
vi.mock('../../utils/autoCover.js', () => ({ saveAutoCoverImage: mocks.saveAutoCoverImage }))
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

  it('分析：.doc 且服务器无转换组件 → 仅该文件转人工，同批 .docx 不受影响', async () => {
    process.env.WORD_CONVERT_BIN = ''
    try {
      const ole2 = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(128)])
      const result = await service.analyze({
        managerId: MANAGER_ID,
        sheetOcr: sheetWords,
        docs: [
          { fileName: '12.24-财通不限三任意卡-数据-12299.doc', buffer: ole2 },
          { fileName: '12.24-华泰不限三建行卡-数据-12265.docx', buffer: await buildDocx() }
        ]
      })

      const failed = result.items.find((item) => item.code === 'MANUAL_DOC_CONVERT_UNAVAILABLE')
      expect(failed).toBeTruthy()
      expect(failed?.action).toBe('manual')
      expect(failed?.docxFileName.endsWith('.doc')).toBe(true)
      expect(failed?.reasons[0]).toContain('LibreOffice')
      expect(failed?.reasons[0]).toContain('另存为 .docx')

      // 同批其它 .docx 照常预览，不被单文件失败拖累
      const ok = result.items.find((item) => item.docxFileName.endsWith('.docx'))
      expect(ok?.action).toBe('create')
      expect(result.summary).toMatchObject({ total: 2, create: 1, manual: 1 })
      expect(result.warnings.some((warning) => warning.includes('LibreOffice'))).toBe(true)
    } finally {
      delete process.env.WORD_CONVERT_BIN
    }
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
    // 批量建品没有上传封面环节：按分类/标题补齐自动封面，否则产品卡片破图
    expect(payload.coverImage).toBe('/uploads/covers/autocover_test.jpg')
    expect(mocks.saveAutoCoverImage).toHaveBeenCalledWith('财通不限三任意卡-数据')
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

  it('提交：团队放单已有 1 个产品 → 批量建品整体拒绝，0 行落库且不消耗预览', async () => {
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: sheetWords,
      docs: [{ fileName: '12.24-财通不限三任意卡-数据-12299.docx', buffer: await buildDocx() }]
    })
    expect(preview.items[0].action).toBe('create')

    publisherMock.readManagerAccountType.mockResolvedValueOnce('publisher')
    publisherMock.countManagerProducts.mockResolvedValueOnce(1)

    await expect(
      service.commit({
        managerId: MANAGER_ID,
        batchToken: preview.batchToken,
        confirmPublishedChanges: false,
        items: [{ itemKey: preview.items[0].itemKey }],
        req: fakeRequest()
      })
    ).rejects.toThrow('放单名额已用完')

    // 不是「建了 1 个、其余失败」：一行都没写
    expect(mocks.createProduct).not.toHaveBeenCalled()

    // 预览未被认领（未被 cache.delete），名额空出来后同一批次仍可提交
    publisherMock.readManagerAccountType.mockResolvedValueOnce('publisher')
    publisherMock.countManagerProducts.mockResolvedValueOnce(0)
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

  it('提交：下架产品改价+换资料 → 同时写入新价格与新链接并重新上架', async () => {
    mocks.query.mockResolvedValue([
      {
        id: 'p_1',
        title: '12.19-财通不限三任意卡-数据-12299',
        status: 'offline',
        price: 10,
        priceCents: 1000,
        options: JSON.stringify([
          { label: '12.19-财通不限三任意卡-数据-12299', redirectUrl: 'https://old.example.com/?id=1' }
        ]),
        managerId: MANAGER_ID
      }
    ])
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: buildSheet([{ name: '12.24-财通不限三任意卡-数据-12299', price: '16' }], '') as never,
      docs: [{ fileName: '12.24-财通不限三任意卡-数据-12299.docx', buffer: await buildDocx() }]
    })

    const item = preview.items[0]
    expect(item.action).toBe('update_price_file')
    expect(item.republish).toBe(true)
    expect(item.status).toBe('offline')
    expect(item.warnings.some((warning) => warning.includes('本次更新后将重新上架'))).toBe(true)
    // 下架产品不适用上架产品确认闸门
    expect(item.requiresPublishedConfirm).toBe(false)

    mocks.readProduct.mockResolvedValue({
      id: 'p_1',
      title: '12.19-财通不限三任意卡-数据-12299',
      status: 'offline',
      price: 10,
      managerId: MANAGER_ID,
      options: [
        { label: '12.19-财通不限三任意卡-数据-12299', redirectUrl: 'https://old.example.com/?id=1' }
      ],
      description: '<p>旧描述</p>'
    })
    mocks.updateProduct.mockResolvedValue({})

    const result = await service.commit({
      managerId: MANAGER_ID,
      batchToken: preview.batchToken,
      confirmPublishedChanges: false,
      items: [{ itemKey: item.itemKey }],
      req: fakeRequest()
    })

    expect(result.results[0].code).toBe('OK_PRICE_FILE_UPDATED')
    expect(result.results[0].message).toContain('已重新上架')
    expect(mocks.updateProduct).toHaveBeenCalledTimes(1)
    const [, managerId, updateData] = mocks.updateProduct.mock.calls[0]
    expect(managerId).toBe(MANAGER_ID)
    // 重新上架 + 新价格 + 新链接 + 清空下架痕迹
    expect(updateData).toMatchObject({
      status: 'published',
      price: 14,
      offlineReason: '',
      offlineAt: null
    })
    expect(updateData.options?.[0]?.redirectUrl).toBe('https://www.haikebiaodan.com/?id=994301511910998016')
    // 审计日志记录状态从 offline → published
    const auditDetail = String(mocks.logAdminOperation.mock.calls[0][1].detail)
    expect(auditDetail).toContain('重新上架')
    expect(auditDetail).toContain('offline')
    expect(auditDetail).toContain('published')
  })

  it('提交：下架产品无任何变化 → 重新上架并清空下架原因', async () => {
    mocks.query.mockResolvedValue([
      {
        id: 'p_1',
        title: '财通不限三任意卡-数据',
        status: 'offline',
        price: 10,
        priceCents: 1000,
        options: JSON.stringify([
          { label: '财通不限三任意卡-12299', redirectUrl: 'https://www.haikebiaodan.com/?id=994301511910998016' }
        ]),
        managerId: MANAGER_ID
      }
    ])
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: buildSheet([{ name: '12.24-财通不限三任意卡-数据-12299', price: '12' }], '') as never,
      docs: [{ fileName: '12.24-财通不限三任意卡-数据-12299.docx', buffer: await buildDocx() }]
    })

    // 经理自己下架的产品被本次价格单/资料命中 → 重新上架，不再按「无变化」跳过
    expect(preview.items[0].action).toBe('republish')
    expect(preview.items[0].republish).toBe(true)
    expect(preview.summary.update).toBe(1)

    mocks.readProduct.mockResolvedValue({
      id: 'p_1',
      title: '财通不限三任意卡-数据',
      status: 'offline',
      price: 10,
      managerId: MANAGER_ID,
      options: [
        { label: '财通不限三任意卡-12299', redirectUrl: 'https://www.haikebiaodan.com/?id=994301511910998016' }
      ]
    })
    mocks.updateProduct.mockResolvedValue({})
    const result = await service.commit({
      managerId: MANAGER_ID,
      batchToken: preview.batchToken,
      confirmPublishedChanges: false,
      items: [{ itemKey: preview.items[0].itemKey }],
      req: fakeRequest()
    })

    expect(result.results[0].code).toBe('OK_REPUBLISHED')
    expect(mocks.updateProduct).toHaveBeenCalledTimes(1)
    const [productId, managerId, updateData] = mocks.updateProduct.mock.calls[0]
    expect(productId).toBe('p_1')
    expect(managerId).toBe(MANAGER_ID)
    expect(updateData.status).toBe('published')
    expect(updateData.offlineReason).toBe('')
    expect(updateData.offlineAt).toBe(null)
    expect(mocks.logAdminOperation).toHaveBeenCalledTimes(1)
  })

  /**
   * 构造最小可解析价格表：表头 + 数据行 + 停单备注。
   * 列位置固定，备注行落在数据行下方，解析后应得到带名称的停单备注。
   */
  function buildSheet(rows: Array<{ name: string; price: string }>, stopNote: string): unknown {
    const words: Array<{ text: string; x0: number; y0: number; x1: number; y1: number }> = []
    const push = (text: string, x0: number, y0: number): void => {
      words.push({ text, x0, y0, x1: x0 + text.length * 16, y1: y0 + 18 })
    }
    push('订单名称', 40, 0)
    push('单价', 400, 0)
    push('要求', 600, 0)
    push('结算方式', 800, 0)
    rows.forEach((row, index) => {
      const y = 40 + index * 30
      push(row.name, 40, y)
      push(row.price, 400, y)
      push('不限三+扫码', 600, y)
    })
    const noteY = 40 + rows.length * 30 + 30
    push('停单项：', 40, noteY)
    push(stopNote, 140, noteY)
    return { width: 1000, height: noteY + 40, words }
  }

  /** 6 个与价格表一致的已上架产品 + 1 个被停单点名的产品 */
  const SHEET_ROWS = [
    { name: '12.24-中泰限三任意卡-数据-12277', price: '22' },
    { name: '12.24-招商限三预指定招商卡-数据-12130', price: '22' },
    { name: '12.24-华泰不限三建行卡-数据-12265', price: '18' },
    { name: '12.24-国金不限三建行卡-数据-12302', price: '13' },
    { name: '12.24-中泰基金户任意卡-数据-12184', price: '16' },
    { name: '12.24-财通不限三任意卡-数据-12299', price: '12' }
  ]

  function libraryRowsFor(libraryPriceOf: (orderNo: string) => number): unknown[] {
    return SHEET_ROWS.map((row) => {
      const orderNo = row.name.slice(-5)
      const name = row.name.split('-')[1]
      const price = libraryPriceOf(orderNo)
      return {
        id: `p_${orderNo}`,
        title: `${name}-数据`,
        status: 'published',
        price,
        priceCents: price * 100,
        // 历史产品选项名不含编号，靠标题/产品名匹配
        options: JSON.stringify([{ label: name, redirectUrl: QR_LINK }]),
        managerId: MANAGER_ID
      }
    })
  }

  const QR_LINK = 'https://www.haikebiaodan.com/?id=994301511910998016'

  it('分析：6 个产品与库内一致 → 无变化；停单备注点名未在表内的产品 → 生成下架行', async () => {
    mocks.query.mockResolvedValue([
      ...libraryRowsFor((orderNo) => ({ 12277: 20, 12130: 20, 12265: 16, 12302: 11, 12184: 14, 12299: 10 })[orderNo] ?? 0),
      {
        id: 'p_offline',
        title: '华泰不限三任意卡-数据',
        status: 'published',
        price: 10,
        priceCents: 1000,
        options: JSON.stringify([{ label: '华泰不限三任意卡', redirectUrl: 'https://old.example.com/?id=9' }]),
        managerId: MANAGER_ID
      }
    ])

    const docs = await Promise.all(
      SHEET_ROWS.map(async (row) => ({ fileName: `${row.name}.docx`, buffer: await buildDocx() }))
    )
    const result = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: buildSheet(SHEET_ROWS, '华泰不限三任意卡') as never,
      docs
    })

    const docItems = result.items.filter((item) => item.docxFileName)
    expect(docItems).toHaveLength(6)
    expect(docItems.every((item) => item.action === 'skip')).toBe(true)
    expect(docItems.every((item) => item.code === 'SKIP_NOCHANGE')).toBe(true)

    const offlineItems = result.items.filter((item) => item.action === 'offline')
    expect(offlineItems).toHaveLength(1)
    expect(offlineItems[0].productId).toBe('p_offline')
    expect(offlineItems[0].title).toBe('华泰不限三任意卡-数据')
    expect(result.summary).toMatchObject({ total: 7, offline: 1, skip: 6, create: 0, manual: 0 })
  })

  it('提交：本批只执行 1 个下架，不新建产品也不走上架审核', async () => {
    mocks.query.mockResolvedValue([
      ...libraryRowsFor((orderNo) => ({ 12277: 20, 12130: 20, 12265: 16, 12302: 11, 12184: 14, 12299: 10 })[orderNo] ?? 0),
      {
        id: 'p_offline',
        title: '华泰不限三任意卡-数据',
        status: 'published',
        price: 10,
        priceCents: 1000,
        options: JSON.stringify([{ label: '华泰不限三任意卡', redirectUrl: 'https://old.example.com/?id=9' }]),
        managerId: MANAGER_ID
      }
    ])
    const docs = await Promise.all(
      SHEET_ROWS.map(async (row) => ({ fileName: `${row.name}.docx`, buffer: await buildDocx() }))
    )
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: buildSheet(SHEET_ROWS, '华泰不限三任意卡') as never,
      docs
    })
    const offlineItem = preview.items.find((item) => item.action === 'offline')
    expect(offlineItem).toBeTruthy()

    mocks.readProduct.mockResolvedValue({
      id: 'p_offline',
      title: '华泰不限三任意卡-数据',
      status: 'published',
      price: 10,
      managerId: MANAGER_ID,
      options: [{ label: '华泰不限三任意卡', redirectUrl: 'https://old.example.com/?id=9' }]
    })
    mocks.updateProduct.mockResolvedValue({})

    const result = await service.commit({
      managerId: MANAGER_ID,
      batchToken: preview.batchToken,
      confirmPublishedChanges: false,
      items: [{ itemKey: offlineItem!.itemKey }],
      req: fakeRequest()
    })

    expect(result.summary).toMatchObject({ success: 1, skipped: 0, failed: 0 })
    expect(result.results[0].code).toBe('OK_OFFLINE')
    expect(mocks.updateProduct).toHaveBeenCalledTimes(1)
    expect(mocks.updateProduct.mock.calls[0][2]).toMatchObject({ status: 'offline' })
    expect(mocks.createProduct).not.toHaveBeenCalled()
    expect(mocks.submitForProduct).not.toHaveBeenCalled()
    // 只下架、不改价：没有产品应用单价扣减
    expect(result.deduction.count).toBe(0)
  })

  it('分析+提交：编号、做单链接、扣减后单价都一致 → 跳过且不回写任何字段', async () => {
    mocks.query.mockResolvedValue([
      {
        id: 'p_1',
        title: '财通不限三任意卡-数据',
        status: 'published',
        price: 10,
        priceCents: 1000,
        options: JSON.stringify([
          { label: '财通不限三任意卡-12299', redirectUrl: 'https://www.haikebiaodan.com/?id=994301511910998016' }
        ]),
        managerId: MANAGER_ID
      }
    ])
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: buildSheet([{ name: '12.24-财通不限三任意卡-数据-12299', price: '12' }], '') as never,
      docs: [{ fileName: '12.24-财通不限三任意卡-数据-12299.docx', buffer: await buildDocx() }]
    })

    const item = preview.items[0]
    expect(item.action).toBe('skip')
    expect(item.code).toBe('SKIP_NOCHANGE')

    const result = await service.commit({
      managerId: MANAGER_ID,
      batchToken: preview.batchToken,
      confirmPublishedChanges: false,
      items: [{ itemKey: item.itemKey }],
      req: fakeRequest()
    })
    expect(result.results[0].code).toBe('SKIP_NOCHANGE')
    expect(mocks.updateProduct).not.toHaveBeenCalled()
    expect(mocks.createProduct).not.toHaveBeenCalled()
  })

  it('分析：products.options 为 JSON 列（mysql2 直接返回数组）也能识别链接不变 → 跳过', async () => {
    mocks.query.mockResolvedValue([
      {
        id: 'p_1',
        title: '财通不限三任意卡-数据',
        status: 'published',
        price: 10,
        priceCents: 1000,
        // 线上真实返回形态：JSON 列已被 mysql2 解析为数组，不是字符串
        options: [
          { label: '财通不限三任意卡-12299', limit: '', redirectUrl: QR_LINK, compoundCode: false }
        ],
        managerId: MANAGER_ID
      }
    ])
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: buildSheet([{ name: '12.24-财通不限三任意卡-数据-12299', price: '12' }], '') as never,
      docs: [{ fileName: '12.24-财通不限三任意卡-数据-12299(1).docx', buffer: await buildDocx() }]
    })

    const item = preview.items[0]
    expect(item.action).toBe('skip')
    expect(item.code).toBe('SKIP_NOCHANGE')
    expect(item.reasons).toEqual(['价格与资料文件均无变化'])
    expect(item.options).toHaveLength(1)
    expect(item.options[0]?.label).toBe('财通不限三任意卡-12299')
  })

  it('提交：停单点名的产品已下架 → 按已执行返回，不重复写库', async () => {
    mocks.query.mockResolvedValue([
      {
        id: 'p_offline',
        title: '华泰不限三任意卡-数据',
        status: 'offline',
        price: 10,
        priceCents: 1000,
        options: JSON.stringify([{ label: '华泰不限三任意卡', redirectUrl: 'https://old.example.com/?id=9' }]),
        managerId: MANAGER_ID
      }
    ])
    const docs = await Promise.all(
      SHEET_ROWS.map(async (row) => ({ fileName: `${row.name}.docx`, buffer: await buildDocx() }))
    )
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: buildSheet(SHEET_ROWS, '华泰不限三任意卡') as never,
      docs
    })
    const offlineItem = preview.items.find((item) => item.action === 'offline')
    expect(offlineItem?.status).toBe('offline')

    mocks.readProduct.mockResolvedValue({
      id: 'p_offline',
      title: '华泰不限三任意卡-数据',
      status: 'offline',
      price: 10,
      managerId: MANAGER_ID,
      options: []
    })

    const result = await service.commit({
      managerId: MANAGER_ID,
      batchToken: preview.batchToken,
      confirmPublishedChanges: false,
      items: [{ itemKey: offlineItem!.itemKey }],
      req: fakeRequest()
    })

    expect(result.results[0].code).toBe('OK_OFFLINE')
    expect(result.results[0].message).toContain('已是下架状态')
    expect(mocks.updateProduct).not.toHaveBeenCalled()
  })
})

// ===== 第二组真样本：无表头、无订单编号的券商渠道 =====

/** 把真实资料的正文段落 + 二维码拼成等价 docx（.doc 由 LibreOffice 转换后就是这个形态） */
async function buildPositionalDocx(doc: {
  paragraphs: string[]
  qrPngBase64: string
}): Promise<Buffer> {
  const body = doc.paragraphs
    .map((text) => `<w:p><w:r><w:t>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</w:t></w:r></w:p>`)
    .join('')
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`
  const zip = new JSZip()
  zip.file('word/document.xml', xml)
  zip.file('word/media/image1.png', Buffer.from(doc.qrPngBase64, 'base64'))
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('AiWorkbenchService 无编号渠道（真样本 12.26-12.27 排单计划 + 两份资料）', () => {
  let service: InstanceType<typeof AiWorkbenchService>

  beforeEach(() => {
    cacheStore.clear()
    vi.clearAllMocks()
    mocks.query.mockResolvedValue([])
    service = new AiWorkbenchService()
  })

  it('分析：价格单 7 行、2 份资料各建一个草稿、5 行无资料', async () => {
    const result = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: positionalSheetWords,
      docs: [
        { fileName: positionalDocs.zhongtai.fileName, buffer: await buildPositionalDocx(positionalDocs.zhongtai) },
        { fileName: positionalDocs.citic.fileName, buffer: await buildPositionalDocx(positionalDocs.citic) }
      ]
    })

    expect(result.sheet.format).toBe('positional')
    expect(result.sheet.headerFound).toBe(false)
    // 序号 1-8，其中序号 7 整行空白，不产生产品行
    expect(result.sheet.rowCount).toBe(7)
    expect(result.sheet.dateHint).toBe('12.26-12.27')

    expect(result.items).toHaveLength(2)
    expect(result.items.map((item) => item.action)).toEqual(['create', 'create'])
    expect(result.items.map((item) => item.title)).toEqual([
      '中泰限制3户任意卡-数据',
      '中信建投不限制3户任意卡-数据'
    ])
    expect(result.items.map((item) => item.businessKey)).toEqual([
      '中泰|限制3户|任意卡',
      '中信建投|不限制3户|任意卡'
    ])
    // 原始 18/15，全局扣减 2 元
    expect(result.items.map((item) => item.price)).toEqual([16, 13])
    expect(result.items.map((item) => item.link)).toEqual([
      positionalDocs.zhongtai.qrLink,
      positionalDocs.citic.qrLink
    ])
    expect(result.summary).toMatchObject({ total: 2, create: 2, manual: 0 })
    expect(result.unmatchedSheetRows.map((row) => row.businessKey)).toEqual([
      '中信建投|不限制3户|中信卡',
      '华泰|基金户|任意卡',
      '华泰|基金户|建行卡',
      '西南证状|限制3户|任意卡',
      '招商信用卡|面签|'
    ])
  })

  it('提交：无编号渠道按预览里的多选项建品', async () => {
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: positionalSheetWords,
      docs: [
        { fileName: positionalDocs.zhongtai.fileName, buffer: await buildPositionalDocx(positionalDocs.zhongtai) }
      ]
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

    expect(result.results[0].code).toBe('OK_CREATED')
    const [payload] = mocks.createProduct.mock.calls[0]
    expect(payload.title).toBe('中泰限制3户任意卡-数据')
    expect(payload.price).toBe(16)
    expect(payload.options).toEqual([
      { label: '中泰限三任意卡-手填可搭配三方-签约投顾', redirectUrl: positionalDocs.zhongtai.qrLink }
    ])
  })

  it('同一价格单行挂两份资料 → 合并成一个产品两个选项', async () => {
    const result = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: positionalSheetWords,
      docs: [
        { fileName: positionalDocs.zhongtai.fileName, buffer: await buildPositionalDocx(positionalDocs.zhongtai) },
        {
          fileName: '11.26中泰限三任意卡-签约投顾步骤.docx',
          buffer: await buildPositionalDocx(positionalDocs.zhongtai)
        }
      ]
    })

    expect(result.items).toHaveLength(1)
    expect(result.items[0].docCount).toBe(2)
    expect(result.items[0].options).toHaveLength(2)
    expect(result.items[0].reasons.join('')).toContain('合并 2 份资料')
  })

  it('资料文件名含「立返」→ 产品标题改用「-立返」后缀', async () => {
    const result = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: positionalSheetWords,
      docs: [
        {
          fileName: '11.26中泰限三任意卡-立返.docx',
          buffer: await buildPositionalDocx(positionalDocs.zhongtai)
        }
      ]
    })

    expect(result.items).toHaveLength(1)
    expect(result.items[0].title).toBe('中泰限制3户任意卡-立返')
  })
})

describe('AiWorkbenchService 无编号渠道的标题生成与全局查重', () => {
  let service: InstanceType<typeof AiWorkbenchService>

  beforeEach(() => {
    cacheStore.clear()
    vi.clearAllMocks()
    mocks.query.mockResolvedValue([])
    service = new AiWorkbenchService()
  })

  function libraryRow(overrides: Record<string, unknown>): Record<string, unknown> {
    return {
      id: 'p_x',
      title: '中泰限制3户任意卡-数据',
      status: 'published',
      price: 16,
      priceCents: 1600,
      options: JSON.stringify([{ label: '中泰限三任意卡-数据', redirectUrl: positionalDocs.zhongtai.qrLink }]),
      managerId: 'm2',
      ...overrides
    }
  }

  it('本渠道经理已有同名产品 → 归为同一产品，不新建', async () => {
    mocks.query.mockResolvedValue([
      libraryRow({ id: 'p_own', managerId: MANAGER_ID, status: 'offline', price: 16, priceCents: 1600 })
    ])
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: positionalSheetWords,
      docs: [
        { fileName: positionalDocs.zhongtai.fileName, buffer: await buildPositionalDocx(positionalDocs.zhongtai) }
      ]
    })

    expect(preview.items[0].title).toBe('中泰限制3户任意卡-数据')
    expect(preview.items[0].productId).toBe('p_own')
    // 经理自己下架的同名产品 → 重新上架，而不是新建一个同名产品
    expect(preview.items[0].action).toBe('republish')
    expect(preview.summary.create).toBe(0)
  })

  it('同名产品在其它渠道经理库内 → 按 ~ ! # 依序换标识符，提交前就定好标题', async () => {
    mocks.query.mockResolvedValue([
      libraryRow({ id: 'p_m2', managerId: 'm2' }),
      libraryRow({ id: 'p_m3', managerId: 'm3', title: '中泰限制3户任意卡~数据' })
    ])
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: positionalSheetWords,
      docs: [
        { fileName: positionalDocs.zhongtai.fileName, buffer: await buildPositionalDocx(positionalDocs.zhongtai) }
      ]
    })

    expect(preview.items[0].action).toBe('create')
    expect(preview.items[0].title).toBe('中泰限制3户任意卡!数据')
    expect(preview.items[0].warnings.join('')).toContain('已被其它渠道的产品占用')
  })

  it('标题完全没被占用 → 直接用「券商+户类型+卡种-数据」', async () => {
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: positionalSheetWords,
      docs: [
        { fileName: positionalDocs.zhongtai.fileName, buffer: await buildPositionalDocx(positionalDocs.zhongtai) }
      ]
    })

    expect(preview.items[0].title).toBe('中泰限制3户任意卡-数据')
    expect(preview.items[0].warnings.join('')).not.toContain('占用')
  })
})

describe('AiWorkbenchService 分类自动匹配', () => {
  /** 与管理后台「分类管理」实际数据一致（5 条，按排序） */
  const categoryRows = [
    { id: 'c_composite', name: '综合', value: 'composite' },
    { id: 'c_geyang', name: '个养加挂', value: 'geyangjiagua' },
    { id: 'c_limit3', name: '限三', value: 'limitedothree' },
    { id: 'c_nolimit3', name: '不限三', value: 'nolimitthree' },
    { id: 'c_third', name: '三方', value: 'threeparty' }
  ]

  let service: InstanceType<typeof AiWorkbenchService>

  beforeEach(() => {
    cacheStore.clear()
    vi.clearAllMocks()
    mocks.query.mockImplementation((sql: string) =>
      Promise.resolve(String(sql).includes('product_categories') ? categoryRows : [])
    )
    service = new AiWorkbenchService()
  })

  it('无编号渠道新建：按户类型/卡种自动带上分类，并随提交写入', async () => {
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: positionalSheetWords,
      docs: [
        { fileName: positionalDocs.zhongtai.fileName, buffer: await buildPositionalDocx(positionalDocs.zhongtai) }
      ]
    })

    expect(preview.items[0].categoryId).toBe('c_limit3')
    expect(preview.items[0].categoryName).toBe('限三')
    expect(preview.items[0].categoryReason).toContain('限制3户')
    expect(preview.items[0].categoryReason).toContain('户类型')

    mocks.createProduct.mockResolvedValue({ id: 'p_new', title: preview.items[0].title })
    const result = await service.commit({
      managerId: MANAGER_ID,
      batchToken: preview.batchToken,
      confirmPublishedChanges: false,
      items: [{ itemKey: preview.items[0].itemKey }],
      req: fakeRequest()
    })

    expect(result.results[0].code).toBe('OK_CREATED')
    expect(mocks.createProduct.mock.calls[0][0].categoryId).toBe('c_limit3')
    // 封面用分类 value 当种子：与经理端「同分类同一套配色」保持一致
    expect(mocks.saveAutoCoverImage).toHaveBeenCalledWith('limitedothree')
    expect(mocks.createProduct.mock.calls[0][0].coverImage).toBe('/uploads/covers/autocover_test.jpg')
  })

  it('基金户命中不限三，正文里的「可搭配三方」不会盖过户类型', async () => {
    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: positionalSheetWords,
      docs: [
        { fileName: positionalDocs.citic.fileName, buffer: await buildPositionalDocx(positionalDocs.citic) }
      ]
    })

    expect(preview.items[0].categoryId).toBe('c_nolimit3')
    expect(preview.items[0].categoryName).toBe('不限三')
    expect(preview.items[0].categoryReason).toContain('基金户')
    expect(preview.items[0].categoryReason).toContain('户类型')
  })

  it('库内已有分类时不覆盖', async () => {
    mocks.query.mockImplementation((sql: string) => {
      if (String(sql).includes('product_categories')) return Promise.resolve(categoryRows)
      return Promise.resolve([
        {
          id: 'p_1',
          title: '中泰限制3户任意卡-数据',
          status: 'published',
          price: 16,
          priceCents: 1600,
          options: JSON.stringify([{ label: '中泰限三任意卡-数据', redirectUrl: positionalDocs.zhongtai.qrLink }]),
          managerId: MANAGER_ID,
          categoryId: 'c_existing',
          categoryNameSnapshot: '经理手工分类'
        }
      ])
    })

    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: positionalSheetWords,
      docs: [
        { fileName: positionalDocs.zhongtai.fileName, buffer: await buildPositionalDocx(positionalDocs.zhongtai) }
      ]
    })

    expect(preview.items[0].categoryId).toBe('')
    expect(preview.items[0].categoryName).toBe('经理手工分类')
    expect(preview.items[0].categoryReason).toContain('不覆盖')
  })

  it('限三与不限三同等可信度同时命中 → 转人工确认分类', async () => {
    const words: Array<{ text: string; x0: number; y0: number; x1: number; y1: number }> = []
    const push = (text: string, x0: number, y0: number): void => {
      words.push({ text, x0, y0, x1: x0 + text.length * 16, y1: y0 + 18 })
    }
    push('订单名称', 40, 0)
    push('单价', 400, 0)
    push('要求', 600, 0)
    push('12.24-限制3户不限三任意卡-12345', 40, 40)
    push('12', 400, 40)
    push('直签', 600, 40)

    const preview = await service.analyze({
      managerId: MANAGER_ID,
      sheetOcr: { width: 1000, height: 90, words },
      docs: [{ fileName: '12.24-限制3户不限三任意卡-12345.docx', buffer: await buildDocx() }]
    })

    expect(preview.items[0].action).toBe('manual')
    expect(preview.items[0].code).toBe('MANUAL_CATEGORY_AMBIGUOUS')
    expect(preview.items[0].reasons.join('')).toContain('请人工确认')
  })
})
