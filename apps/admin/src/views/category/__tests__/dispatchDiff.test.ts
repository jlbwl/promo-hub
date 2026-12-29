/**
 * 派单表「更新状态」对比逻辑单元测试：
 * 覆盖首次导出、涨价/降价（精确到分）、换文件（选项组增删改）、上新、下架与组合标记。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Product, ProductCategory } from '@promo/shared/types'
import {
  DISPATCH_DESCRIPTION_TEXT,
  DISPATCH_FONT_NAME,
  DISPATCH_SHEET_HEADERS,
  UPDATE_STATUS,
  buildDispatchImageRows,
  buildDispatchRows,
  buildSnapshotItems,
  computeDispatchDiff,
  createDispatchImageDataUrl,
  createDispatchWorkbook,
  getDispatchDateStr,
} from '../utils'
import type { DispatchSnapshotItem } from '../utils'

const categories: ProductCategory[] = [
  { value: 'c1', name: '不限三' },
  { value: 'c2', name: '三方' },
] as ProductCategory[]

const makeProduct = (id: string, overrides: Partial<Product> = {}): Product => ({
  id,
  title: `产品-${id}`,
  category: 'c1',
  price: 10,
  description: '<p>描述</p>',
  options: [{ label: '标准单', limit: '10', redirectUrl: 'https://a.example.com' }],
  ...overrides,
}) as Product

const baselineOf = (products: Product[]): DispatchSnapshotItem[] =>
  buildSnapshotItems(buildDispatchRows(products, categories))

/** 取单元格的 pattern 填充底色（Fill 是联合类型，这里只关心纯色填充的 fgColor） */
const fillArgb = (cell: { fill?: unknown }): string | undefined =>
  (cell.fill as { fgColor?: { argb?: string } } | undefined)?.fgColor?.argb

describe('派单表更新状态 - 列定义', () => {
  it('表格与图片共用同一份 5 列定义，「更新状态」插在推广与产品描述之间', () => {
    expect(DISPATCH_SHEET_HEADERS).toEqual(['产品分类', '产品名称', '推广', '更新状态', '产品描述'])
  })
})

describe('buildDispatchImageRows - 图片导出取数', () => {
  it('当前行带上更新状态，下架行追加到表尾并标记为下架', () => {
    const baseline = baselineOf([
      makeProduct('p1', { price: 10 }),
      makeProduct('p2', { category: 'c2' }),
    ])
    const rows = buildDispatchRows([makeProduct('p1', { price: 12 })], categories)
    const diff = computeDispatchDiff(rows, baseline)

    const imageRows = buildDispatchImageRows(rows, diff)
    expect(imageRows).toHaveLength(2)
    expect(imageRows[0]).toMatchObject({ productId: 'p1', status: UPDATE_STATUS.UP, offline: false })
    expect(imageRows[1]).toMatchObject({
      productId: 'p2',
      categoryName: '三方',
      status: UPDATE_STATUS.OFFLINE,
      offline: true,
    })
  })

  it('无差异时状态为空且不产生下架行', () => {
    const rows = buildDispatchRows([makeProduct('p1')], categories)
    expect(buildDispatchImageRows(rows, computeDispatchDiff(rows, []))).toMatchObject([
      { productId: 'p1', status: '', offline: false },
    ])
  })
})

describe('buildDispatchRows - 分类名解析', () => {
  const tableCategories: ProductCategory[] = [
    { id: 'cat_l3', value: 'limitedtothree', name: '限三' },
    { id: 'cat_nl3', value: 'nolimitthree', name: '不限三' },
  ] as ProductCategory[]

  it('category 为空但 categoryId 有值时按 id 解析（AI 工作台创建口径）', () => {
    const rows = buildDispatchRows([
      makeProduct('p1', { category: '', categoryId: 'cat_nl3', categoryNameSnapshot: '不限三' }),
    ], tableCategories)
    expect(rows[0].categoryName).toBe('不限三')
  })

  it('经理端按分类 value 写入时按 value 解析', () => {
    const rows = buildDispatchRows([
      makeProduct('p1', { category: 'limitedtothree', categoryId: 'cat_l3' }),
    ], tableCategories)
    expect(rows[0].categoryName).toBe('限三')
  })

  it('分类表里查不到（已归档/已删除）时退回产品上的分类名快照', () => {
    const rows = buildDispatchRows([
      makeProduct('p1', { category: 'gone', categoryId: 'cat_gone', categoryNameSnapshot: '三方' }),
    ], tableCategories)
    expect(rows[0].categoryName).toBe('三方')
  })

  it('分类表已无该 value 时不再把英文 value 当分类名输出', () => {
    const rows = buildDispatchRows([
      makeProduct('p1', { category: 'gone', categoryId: 'cat_gone', categoryNameSnapshot: '' }),
    ], tableCategories)
    expect(rows[0].categoryName).toBe('未分类')
  })

  it('id / value / 快照都为空时才兜底「未分类」', () => {
    const rows = buildDispatchRows([
      makeProduct('p1', { category: '', categoryId: '', categoryNameSnapshot: '' }),
    ], tableCategories)
    expect(rows[0].categoryName).toBe('未分类')
  })

  it('图片导出的分类与表格同源：同一产品解析结果一致', () => {
    const product = makeProduct('p1', { category: '', categoryId: 'cat_nl3', categoryNameSnapshot: '' })
    const rows = buildDispatchRows([product], tableCategories)
    expect(buildDispatchImageRows(rows)[0].categoryName).toBe('不限三')
  })
})

describe('computeDispatchDiff', () => {
  it('首次导出无基线：所有状态留空，不产生下架行', () => {
    const rows = buildDispatchRows([makeProduct('p1'), makeProduct('p2')], categories)
    const diff = computeDispatchDiff(rows, [])
    expect(diff.statusById.size).toBe(0)
    expect(diff.offlineRows).toEqual([])
  })

  it('价格精确到分：10.00 → 10.01 标涨价，10.00 → 9.99 标降价', () => {
    const rows = buildDispatchRows([
      makeProduct('p1', { price: 10.01 }),
      makeProduct('p2', { price: 9.99 }),
    ], categories)
    const baseline = baselineOf([
      makeProduct('p1', { price: 10 }),
      makeProduct('p2', { price: 10 }),
    ])
    const diff = computeDispatchDiff(rows, baseline)
    expect(diff.statusById.get('p1')).toBe(UPDATE_STATUS.UP)
    expect(diff.statusById.get('p2')).toBe(UPDATE_STATUS.DOWN)
  })

  it('价格相同且选项组相同：不标记', () => {
    const products = [makeProduct('p1')]
    const diff = computeDispatchDiff(buildDispatchRows(products, categories), baselineOf(products))
    expect(diff.statusById.size).toBe(0)
  })

  it('选项组新增、删除、修改任一字段都标「换文件」', () => {
    const base = makeProduct('p1', {
      options: [
        { label: '标准单', limit: '10', redirectUrl: 'https://a.example.com' },
        { label: '加急单', limit: '5', redirectUrl: 'https://b.example.com' },
      ],
    })
    const baseline = baselineOf([base])

    const added = makeProduct('p1', {
      options: [
        { label: '标准单', limit: '10', redirectUrl: 'https://a.example.com' },
        { label: '加急单', limit: '5', redirectUrl: 'https://b.example.com' },
        { label: '新选项', limit: '', redirectUrl: '' },
      ],
    })
    expect(computeDispatchDiff(buildDispatchRows([added], categories), baseline).statusById.get('p1'))
      .toBe(UPDATE_STATUS.FILE)

    const removed = makeProduct('p1', {
      options: [{ label: '标准单', limit: '10', redirectUrl: 'https://a.example.com' }],
    })
    expect(computeDispatchDiff(buildDispatchRows([removed], categories), baseline).statusById.get('p1'))
      .toBe(UPDATE_STATUS.FILE)

    const renamed = makeProduct('p1', {
      options: [
        { label: '标准单选', limit: '10', redirectUrl: 'https://a.example.com' },
        { label: '加急单', limit: '5', redirectUrl: 'https://b.example.com' },
      ],
    })
    expect(computeDispatchDiff(buildDispatchRows([renamed], categories), baseline).statusById.get('p1'))
      .toBe(UPDATE_STATUS.FILE)

    const limitChanged = makeProduct('p1', {
      options: [
        { label: '标准单', limit: '20', redirectUrl: 'https://a.example.com' },
        { label: '加急单', limit: '5', redirectUrl: 'https://b.example.com' },
      ],
    })
    expect(computeDispatchDiff(buildDispatchRows([limitChanged], categories), baseline).statusById.get('p1'))
      .toBe(UPDATE_STATUS.FILE)

    const urlChanged = makeProduct('p1', {
      options: [
        { label: '标准单', limit: '10', redirectUrl: 'https://c.example.com' },
        { label: '加急单', limit: '5', redirectUrl: 'https://b.example.com' },
      ],
    })
    expect(computeDispatchDiff(buildDispatchRows([urlChanged], categories), baseline).statusById.get('p1'))
      .toBe(UPDATE_STATUS.FILE)
  })

  it('描述文本变化但选项组未变：不标「换文件」', () => {
    const baseline = baselineOf([makeProduct('p1', { description: '<p>旧描述</p>' })])
    const rows = buildDispatchRows([makeProduct('p1', { description: '<p>新描述</p>' })], categories)
    expect(computeDispatchDiff(rows, baseline).statusById.size).toBe(0)
  })

  it('相对上次导出新增产品标「上新」', () => {
    const baseline = baselineOf([makeProduct('p1')])
    const rows = buildDispatchRows([makeProduct('p1'), makeProduct('p2')], categories)
    expect(computeDispatchDiff(rows, baseline).statusById.get('p2')).toBe(UPDATE_STATUS.NEW)
  })

  it('下架产品进入表尾并保留快照数据，按分类排序', () => {
    const baseline = baselineOf([
      makeProduct('p1'),
      makeProduct('p2', { category: 'c2' }),
      makeProduct('p3', { category: 'c2' }),
    ])
    const diff = computeDispatchDiff(buildDispatchRows([makeProduct('p1')], categories), baseline)
    expect(diff.offlineRows.map(item => item.id)).toEqual(['p2', 'p3'])
    expect(diff.offlineRows[0].categoryName).toBe('三方')
    expect(diff.offlineRows[0].title).toBe('产品-p2')
  })

  it('同时涨价与换文件时用顿号组合表达', () => {
    const baseline = baselineOf([makeProduct('p1', { price: 10 })])
    const rows = buildDispatchRows([
      makeProduct('p1', {
        price: 12,
        options: [{ label: '改名单', limit: '10', redirectUrl: 'https://a.example.com' }],
      }),
    ], categories)
    expect(computeDispatchDiff(rows, baseline).statusById.get('p1')).toBe('涨价、换文件')
  })
})

describe('派单日期 - 北京时间自然日', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('北京时间 23:59 仍属于当天，默认明天为次日', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-20T15:59:00Z')) // 北京时间 2026-11-20 23:59
    expect(getDispatchDateStr('today')).toBe('2026-11-20')
    expect(getDispatchDateStr('next')).toBe('2026-11-21')
    expect(getDispatchDateStr()).toBe('2026-11-21')
  })

  it('北京时间跨零点后按新自然日计算', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-20T16:00:00Z')) // 北京时间 2026-11-21 00:00
    expect(getDispatchDateStr('today')).toBe('2026-11-21')
    expect(getDispatchDateStr('next')).toBe('2026-11-22')
  })
})

describe('createDispatchWorkbook - 5 列版式', () => {
  it('写入 5 列表头、两位数价格格式，并为下架行追加灰度行', async () => {
    const baseline = baselineOf([makeProduct('p1'), makeProduct('p2', { category: 'c2', price: 3 })])
    const rows = buildDispatchRows([makeProduct('p1', { price: 10.5 })], categories)
    const diff = computeDispatchDiff(rows, baseline)
    const workbook = await createDispatchWorkbook([makeProduct('p1', { price: 10.5 })], categories, diff, '2026-11-21')
    const worksheet = workbook.getWorksheet('派单表')!

    expect(worksheet.getRow(2).getCell(1).value).toBe('金卢比网络产品表（2026-11-21）')

    const headerRow = worksheet.getRow(3)
    expect([1, 2, 3, 4, 5].map(col => headerRow.getCell(col).value))
      .toEqual(['产品分类', '产品名称', '推广', '更新状态', '产品描述'])

    const firstDataRow = worksheet.getRow(4)
    expect(firstDataRow.getCell(3).numFmt).toBe('¥#,##0.00')
    expect(firstDataRow.getCell(4).value).toBe(UPDATE_STATUS.UP)

    const offlineRow = worksheet.getRow(5)
    expect(offlineRow.getCell(4).value).toBe(UPDATE_STATUS.OFFLINE)
    expect(offlineRow.getCell(1).font?.color?.argb).toBe('FFA6A6A6')
    expect(offlineRow.getCell(1).fill).toMatchObject({
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF7F7F7' },
    })
  })

  it('「产品描述」列统一填「按文件要求做单」，产品实际描述与快照不受影响', async () => {
    const product = makeProduct('p1', { description: '<p>真实产品描述</p>' })
    const rows = buildDispatchRows([product], categories)
    // 数据模型与快照仍保留真实描述，导出仅替换单元格文案
    expect(rows[0].description).toBe('真实产品描述')
    expect(buildSnapshotItems(rows)[0].description).toBe('真实产品描述')

    const workbook = await createDispatchWorkbook([product], categories, computeDispatchDiff(rows, []), '2026-11-21')
    const worksheet = workbook.getWorksheet('派单表')!
    expect(worksheet.getRow(4).getCell(5).value).toBe(DISPATCH_DESCRIPTION_TEXT)

    // 下架灰行同样使用统一文案
    const baseline = baselineOf([product, makeProduct('p2', { description: '<p>已下架描述</p>' })])
    const offlineWorkbook = await createDispatchWorkbook(
      [product],
      categories,
      computeDispatchDiff(rows, baseline),
      '2026-11-21'
    )
    expect(offlineWorkbook.getWorksheet('派单表')!.getRow(5).getCell(5).value).toBe(DISPATCH_DESCRIPTION_TEXT)
  })

  it('图片导出的「产品描述」列绘制同一文案，表头保持不变', async () => {
    const fillTexts: string[] = []
    const fakeCtx = {
      font: '',
      fillStyle: '',
      strokeStyle: '',
      textAlign: 'left',
      lineWidth: 1,
      textBaseline: 'middle',
      measureText: (text: string) => ({ width: Array.from(text).length * 10 }),
      scale: vi.fn(),
      fillRect: vi.fn(),
      fillText: (text: string) => { fillTexts.push(text) },
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
    }
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(fakeCtx as unknown as CanvasRenderingContext2D)

    try {
      const product = makeProduct('p1', { description: '<p>真实产品描述</p>' })
      const rows = buildDispatchRows([product], categories)
      await createDispatchImageDataUrl([product], categories, '', '2026-11-21', computeDispatchDiff(rows, []))
    } finally {
      getContextSpy.mockRestore()
    }

    expect(fillTexts).toContain(DISPATCH_DESCRIPTION_TEXT)
    expect(fillTexts).not.toContain('真实产品描述')
    // 表头文字不受影响
    expect(fillTexts).toContain('产品描述')
  })

  it('上架行隔行填斑马纹、下架灰行不参与，网格线弱化为浅灰', async () => {
    const baseline = baselineOf([makeProduct('p1'), makeProduct('p3', { category: 'c2' })])
    // 排序后：不限三（p1、p2）→ 三方（p4）→ 下架块（p3）
    const current = [makeProduct('p1'), makeProduct('p2'), makeProduct('p4', { category: 'c2' })]
    const rows = buildDispatchRows(current, categories)
    const workbook = await createDispatchWorkbook(current, categories, computeDispatchDiff(rows, baseline), '2026-11-21')
    const worksheet = workbook.getWorksheet('派单表')!

    // 第 4/5/6 行是上架数据行：第 2 条填斑马纹，首尾两条保持白底
    expect(fillArgb(worksheet.getRow(4).getCell(2))).toBeUndefined()
    expect(worksheet.getRow(5).getCell(2).fill).toMatchObject({
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFFF9E6' },
    })
    expect(fillArgb(worksheet.getRow(6).getCell(5))).toBeUndefined()

    // 分类列是纵向合并的维度列，即使该行有条纹也保持白底
    expect(fillArgb(worksheet.getRow(5).getCell(1))).toBeUndefined()

    // 第 7 行下架行：保持原有灰底灰字，不被斑马纹覆盖
    const offlineRow = worksheet.getRow(7)
    expect(offlineRow.getCell(4).value).toBe(UPDATE_STATUS.OFFLINE)
    expect(offlineRow.getCell(2).fill).toMatchObject({ fgColor: { argb: 'FFF7F7F7' } })

    // 网格线：thin 但改为浅灰，表头与表体一致
    const lightGrid = { style: 'thin', color: { argb: 'FFD9D9D9' } }
    expect(worksheet.getRow(3).getCell(1).border?.top).toMatchObject(lightGrid)
    expect(worksheet.getRow(5).getCell(2).border?.bottom).toMatchObject(lightGrid)
    expect(worksheet.getRow(3).getCell(1).border?.top).not.toMatchObject({ color: { argb: 'FF000000' } })
  })

  it('全部单元格使用跨平台字体，默认 0 号字体也不再是 Calibri（避免 Numbers 提示替换字体）', async () => {
    const baseline = baselineOf([makeProduct('p1'), makeProduct('p2', { category: 'c2', price: 3 })])
    const rows = buildDispatchRows([makeProduct('p1', { price: 10.5 })], categories)
    const workbook = await createDispatchWorkbook(
      [makeProduct('p1', { price: 10.5 })],
      categories,
      computeDispatchDiff(rows, baseline),
      '2026-11-21'
    )
    const worksheet = workbook.getWorksheet('派单表')!

    const fontNames = new Set<string>()
    worksheet.eachRow((row) => {
      row.eachCell((cell) => {
        if (cell.font?.name) fontNames.add(cell.font.name)
      })
    })
    expect([...fontNames]).toEqual([DISPATCH_FONT_NAME])
    expect(fontNames.has('Microsoft YaHei')).toBe(false)

    // 默认 0 号字体由 ExcelJS 写出，直接检查 prepareModel 生成后的 fonts 模型
    type PreparedModel = { styles?: { model?: { fonts?: string[] } } }
    const model = workbook.model as unknown as PreparedModel
    const xlsx = workbook.xlsx as unknown as { prepareModel: (target: PreparedModel, options?: unknown) => void }
    xlsx.prepareModel(model, {})
    const defaultFont = model.styles?.model?.fonts?.[0] || ''
    expect(defaultFont).toContain(`<name val="${DISPATCH_FONT_NAME}"/>`)
    expect(defaultFont).not.toContain('Calibri')
    expect(defaultFont).not.toContain('scheme')
  })
})
