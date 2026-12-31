/**
 * 佣金 AI 审单：纯函数单测（脱敏比对 / 券商归一 / 表格解析 / 匹配判定）
 *
 * 用例来自真实截图（`码上通营销签约明细表`）与真实库内数据形状：
 * 客户名称与银行卡号都是脱敏值，库内是明文；库内资金账号几乎为空。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  brokerNamesCompatible,
  brokerKeyOf,
  compareMaskedNumber,
  comparePhone,
  detectChannelListHeader,
  detectHeaderMapping,
  matchCommissionRows,
  nameMaskCompatible,
  normalizeBrokerName,
  parseChannelListGrid,
  parseChannelRowText,
  parseCommissionGrid,
  parseCommissionGrids,
  parseOrderRemark,
  parseTabularText,
  reviewActionOf,
  summarizeAuditRows,
  type CommissionAuditRow,
  type MatchableOrder,
  type TableGrid,
} from '../commissionAudit/index.js'

// 「11.29 / 12.1」这类缺年份的日期按「当前年」补全，用例里的期望值都是 2026 年；
// 固定系统时间，避免跨年后用例随真实日期漂移（产品逻辑不变）。
beforeAll(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-31T12:00:00+08:00'))
})

afterAll(() => {
  vi.useRealTimers()
})

describe('券商名称归一与比对', () => {
  it('去掉工商主体后缀但保留「证券」', () => {
    expect(normalizeBrokerName('国投证券股份有限公司')).toBe('国投证券')
    expect(normalizeBrokerName('华福证券有限责任公司')).toBe('华福证券')
    expect(normalizeBrokerName('中金财富')).toBe('中金财富')
  })

  it('「中国」前缀不影响判定', () => {
    expect(brokerKeyOf('中国银河证券股份有限公司')).toBe('银河证券')
    expect(brokerNamesCompatible('中国银河证券股份有限公司', '银河证券')).toBe(true)
  })

  it('不同券商不互相命中', () => {
    expect(brokerNamesCompatible('华安证券股份有限公司', '华福证券')).toBe(false)
    expect(brokerNamesCompatible('国投证券股份有限公司', '国泰海通证券')).toBe(false)
  })

  it('券商名带营业部后缀时仍能命中主体', () => {
    expect(brokerNamesCompatible('国泰海通证券股份有限公司', '国泰海通证券')).toBe(true)
  })
})

describe('脱敏姓名比对', () => {
  it('脱敏姓名匹配同姓同尾字的明文', () => {
    expect(nameMaskCompatible('鲁*锋', '鲁权锋')).toBe(true)
    expect(nameMaskCompatible('吴*晓', '吴佳晓')).toBe(true)
    expect(nameMaskCompatible('吴*晓', '吴春晓')).toBe(true)
  })

  it('明文姓名走严格等值，不做模糊匹配', () => {
    expect(nameMaskCompatible('丁伟', '丁伟')).toBe(true)
    expect(nameMaskCompatible('丁伟', '丁玮')).toBe(false)
    expect(nameMaskCompatible('鲁*锋', '吴权锋')).toBe(false)
  })
})

describe('脱敏卡号/账号比对', () => {
  it('脱敏卡号与明文卡号可见段一致时判定为同一张卡', () => {
    expect(compareMaskedNumber('62170012900****3664', '6217001290033664')).toBe('match')
    expect(compareMaskedNumber('62170012900****3664', '6217001290033111')).toBe('mismatch')
  })

  it('可见段太短时返回 unknown，不据此判同也不同', () => {
    expect(compareMaskedNumber('12**34', '1234567890')).toBe('unknown')
    expect(compareMaskedNumber('****', '1234567890')).toBe('unknown')
  })

  it('库内无账号（空值）时返回 unknown', () => {
    expect(compareMaskedNumber('88881050****4904', '')).toBe('unknown')
  })

  it('OCR 把序号粘连到账号前（多 1 位）时仍可判定一致', () => {
    expect(compareMaskedNumber('488880790****2072', '88880790****2072')).toBe('match')
  })

  it('粘连超过 1 位时不容错，交给人工核对', () => {
    expect(compareMaskedNumber('4888880790****2072', '88880790****2072')).toBe('mismatch')
  })
})

/** 依据真实 OCR 结果构造的表格网格（列序与截图一致） */
function buildGrid(rows: string[][]): TableGrid {
  const header = ['序号', '保证金账号', '券商编号', '券商名称', '券商营业部编号', '券商营业部名称', '客户名称', '银行卡号', '开户日期', '营销人员编号']
  const all = [header, ...rows]
  const cells = all.flatMap((row, rowIndex) =>
    row.map((text, colIndex) => ({ row: rowIndex, col: colIndex, rowSpan: 1, colSpan: 1, text }))
  )
  return { rowCount: all.length, colCount: header.length, cells }
}

describe('截图表格解析', () => {
  it('按表头定位列并保留脱敏原文', () => {
    const grid = buildGrid([
      ['1', '88881050****4904', '105', '国投证券股份有限公司', '9066', '西安朱雀大街证券营业部', '鲁*锋', '62170012900****3664', '20261127', '78578519'],
    ])
    const parsed = parseCommissionGrid(grid, 0)
    expect(parsed.headerFound).toBe(true)
    expect(parsed.rows).toHaveLength(1)
    const row = parsed.rows[0]
    expect(row.brokerName).toBe('国投证券股份有限公司')
    expect(row.brokerKey).toBe('国投证券')
    expect(row.customerName).toBe('鲁*锋')
    expect(row.bankCardNo).toBe('62170012900****3664')
    expect(row.marginAccount).toBe('88881050****4904')
    expect(row.openDate).toBe('20261127')
    expect(row.lowConfidenceFields).toEqual([])
  })

  it('格式不合法的字段进低置信列表，但不静默改写', () => {
    const grid = buildGrid([
      ['1', '88881050****4904', '105', '国投证券股份有限公司', '9066', '营业部', '鲁*锋', '6217OO12900', '20261', '78578519'],
    ])
    const parsed = parseCommissionGrid(grid, 0)
    const row = parsed.rows[0]
    expect(row.lowConfidenceFields).toContain('银行卡号')
    expect(row.lowConfidenceFields).toContain('开户日期')
    expect(row.bankCardNo).toBe('6217OO12900')
  })

  it('识别不到表头时不出行并给出原因', () => {
    const parsed = parseCommissionGrid({
      rowCount: 1,
      colCount: 2,
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: '随便一行' },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: '另一列' },
      ],
    }, 0)
    expect(parsed.headerFound).toBe(false)
    expect(parsed.rows).toHaveLength(0)
  })
})

/** 续页网格：无表头，直接从数据行开始（与真实样本 431 一致） */
function buildContinuationGrid(rows: string[][], colCount = 10): TableGrid {
  const cells = rows.flatMap((row, rowIndex) =>
    row.map((text, colIndex) => ({ row: rowIndex, col: colIndex, rowSpan: 1, colSpan: 1, text }))
  )
  return { rowCount: rows.length, colCount, cells }
}

const PAGE1_ROWS = [
  ['1', '88881050****4904', '105', '国投证券股份有限公司', '9066', '西安朱雀大街证券营业部', '鲁*锋', '62170012900****3664', '20261127', '78578519'],
  ['2', '88880790****6380', '79', '东吴证券股份有限公司', '750', '长沙人民中路证券营业部', '吴*晓', '62170030201****4516', '20261130', '78578519'],
]

const PAGE2_ROWS = [
  ['35', '88880210****0181', '021', '东方证券股份有限公司', '0613', '东方证券股份有限公司长沙芙蓉南路证券营业部', '瞿*伟', '62153403004****3314', '20261204', '78578519'],
  ['36', '88880780****1621', '078', '中国银河证券股份有限公司', '13403', '柳州友谊路证券营业部', '吴*晓', '62170030201****4516', '20261204', '78578519'],
]

describe('多图：续页继承首页表头', () => {
  it('续页无表头时按首页列映射解析并与首页合并', () => {
    const result = parseCommissionGrids([
      { imageIndex: 0, fileName: 'page1.jpg', grid: buildGrid(PAGE1_ROWS), blocks: [] },
      { imageIndex: 1, fileName: 'page2.jpg', grid: buildContinuationGrid(PAGE2_ROWS), blocks: [] },
    ])

    expect(result.headerFound).toBe(true)
    expect(result.headerImageIndex).toBe(0)
    expect(result.rows).toHaveLength(4)
    // 行标识能看出属于第几张图
    expect(result.rows.map((row) => row.rowKey)).toEqual(['0-0', '0-1', '1-0', '1-1'])
    // 续页字段对齐（券商/客户/卡号都落在正确列）
    const page2Row = result.rows[2]
    expect(page2Row.imageIndex).toBe(1)
    expect(page2Row.brokerKey).toBe('东方证券')
    expect(page2Row.customerName).toBe('瞿*伟')
    expect(page2Row.bankCardNo).toBe('62153403004****3314')
    expect(page2Row.marginAccount).toBe('88880210****0181')
    expect(page2Row.structureIssue).toBeUndefined()
    expect(result.warnings.some((warning) => warning.includes('本页无表头'))).toBe(true)
  })

  it('续页列数与表头不一致时标「列结构不匹配」并禁止自动审核', () => {
    const narrow = PAGE2_ROWS.map((row) => row.slice(0, 8))
    const result = parseCommissionGrids([
      { imageIndex: 0, fileName: 'page1.jpg', grid: buildGrid(PAGE1_ROWS), blocks: [] },
      { imageIndex: 1, fileName: 'page2.jpg', grid: buildContinuationGrid(narrow, 8), blocks: [] },
    ])

    const page2Row = result.rows.find((row) => row.imageIndex === 1)
    expect(page2Row?.structureIssue).toContain('列结构不匹配')
    expect(page2Row?.structureIssue).toContain('10 列')
    expect(page2Row?.structureIssue).toContain('8 列')

    // 命中也要降级为「待确认」，不允许自动勾选
    const preview = matchCommissionRows(result.rows, [
      orderOf({ id: 'o_df', optionLabel: '东方证券', userName: '瞿章伟' }),
    ])
    const target = preview.find((row) => row.customerName === '瞿*伟')
    expect(target?.status).toBe('suggested')
    expect(target?.fallback).toBe(true)
    expect(target?.reason).toContain('列结构不匹配')
  })

  it('单张无表头截图给出可操作提示而不是直接失败', () => {
    const result = parseCommissionGrids([
      { imageIndex: 0, fileName: 'page2.jpg', grid: buildContinuationGrid(PAGE2_ROWS), blocks: [] },
    ])
    expect(result.headerFound).toBe(false)
    expect(result.rows).toHaveLength(0)
    expect(result.headerImageIndex).toBeNull()
    expect(result.warnings.join('')).toContain('请连同带表头的首页截图一起上传')
  })

  it('可手工指定表头来源截图', () => {
    // 第一张为续页、第二张才带表头：指定第 2 张（下标 1）为表头来源
    const result = parseCommissionGrids([
      { imageIndex: 0, fileName: 'page2.jpg', grid: buildContinuationGrid(PAGE2_ROWS), blocks: [] },
      { imageIndex: 1, fileName: 'page1.jpg', grid: buildGrid(PAGE1_ROWS), blocks: [] },
    ], { headerImageIndex: 1 })
    expect(result.headerImageIndex).toBe(1)
    expect(result.rows).toHaveLength(4)
  })

  it('指定的表头来源没有表头时回退到自动判定并提示', () => {
    const result = parseCommissionGrids([
      { imageIndex: 0, fileName: 'page1.jpg', grid: buildGrid(PAGE1_ROWS), blocks: [] },
      { imageIndex: 1, fileName: 'page2.jpg', grid: buildContinuationGrid(PAGE2_ROWS), blocks: [] },
    ], { headerImageIndex: 1 })
    expect(result.headerImageIndex).toBe(0)
    expect(result.warnings.join('')).toContain('未识别到表头')
  })
})

describe('表头识别兼容 OCR 拆字', () => {
  it('表头带空格（银行卡 号）仍能命中', () => {
    const grid: TableGrid = {
      rowCount: 2,
      colCount: 3,
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: '券商名称' },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: '客户名称' },
        { row: 0, col: 2, rowSpan: 1, colSpan: 1, text: '银行卡 号' },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: '国投证券股份有限公司' },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: '鲁*锋' },
        { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: '62170012900****3664' },
      ],
    }
    const header = detectHeaderMapping(grid)
    expect(header?.columns.get('bankCardNo')).toBe(2)
    expect(parseCommissionGrid(grid, 0).rows[0].bankCardNo).toBe('62170012900****3664')
  })

  it('表头被拆成相邻两格（银行卡 | 号）仍能命中', () => {
    const grid: TableGrid = {
      rowCount: 2,
      colCount: 4,
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: '券商名称' },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: '客户名称' },
        { row: 0, col: 2, rowSpan: 1, colSpan: 1, text: '银行卡' },
        { row: 0, col: 3, rowSpan: 1, colSpan: 1, text: '号' },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: '国投证券股份有限公司' },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: '鲁*锋' },
        { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: '62170012900****3664' },
      ],
    }
    const header = detectHeaderMapping(grid)
    expect(header?.columns.get('bankCardNo')).toBe(2)
  })
})

function rowOf(overrides: Partial<CommissionAuditRow> = {}): CommissionAuditRow {
  return {
    rowKey: '0-0',
    imageIndex: 0,
    rowIndex: 0,
    seqNo: '1',
    brokerName: '国投证券股份有限公司',
    brokerKey: '国投证券',
    branchName: '',
    brokerCode: '',
    branchCode: '',
    customerName: '鲁*锋',
    bankCardNo: '62170012900****3664',
    marginAccount: '88881050****4904',
    openDate: '20261127',
    salespersonCode: '78578519',
    amount: null,
    lowConfidenceFields: [],
    warnings: [],
    rawText: '',
    ...overrides,
  }
}

function orderOf(overrides: Partial<MatchableOrder> = {}): MatchableOrder {
  return {
    id: 'o_1',
    productName: '建行三方-数据z',
    optionLabel: '国投证券',
    userName: '鲁权锋',
    fundAccount: '',
    amount: 8,
    status: 'pending',
    createdAt: '2026-11-27 12:00:00',
    ...overrides,
  }
}

describe('匹配判定', () => {
  it('券商 + 脱敏姓名唯一命中', () => {
    const result = matchCommissionRows([rowOf()], [orderOf()])
    expect(result[0].status).toBe('matched')
    expect(result[0].orderId).toBe('o_1')
    expect(result[0].matchedFields).toEqual(['券商名称', '客户名称'])
  })

  it('库内缺卡号/资金账号且同名多条时判为信息不足，不硬匹配', () => {
    const orders = [
      orderOf({ id: 'o_1', userName: '吴佳晓', optionLabel: '东吴证券' }),
      orderOf({ id: 'o_2', userName: '吴春晓', optionLabel: '东吴证券' }),
    ]
    const result = matchCommissionRows(
      [rowOf({ brokerName: '东吴证券股份有限公司', brokerKey: '东吴证券', customerName: '吴*晓' })],
      orders
    )
    expect(result[0].status).toBe('ambiguous')
    expect(result[0].orderId).toBeNull()
    expect(result[0].reason).toContain('信息不足')
    expect(result[0].candidates).toHaveLength(2)
  })

  it('库内有资金账号且有矛盾时判为字段冲突', () => {
    const orders = [orderOf({ fundAccount: '99999999****1111' })]
    const result = matchCommissionRows([rowOf()], orders)
    expect(result[0].status).toBe('conflict')
    expect(result[0].orderId).toBeNull()
    expect(result[0].reason).toContain('保证金账号')
  })

  it('多条命中但保证金账号能唯一定位时判定唯一命中', () => {
    const orders = [
      orderOf({ id: 'o_1', userName: '吴佳晓', optionLabel: '东吴证券', fundAccount: '88880790****6380' }),
      orderOf({ id: 'o_2', userName: '吴春晓', optionLabel: '东吴证券', fundAccount: '88880000****0000' }),
    ]
    const result = matchCommissionRows(
      [
        rowOf({
          brokerName: '东吴证券股份有限公司',
          brokerKey: '东吴证券',
          customerName: '吴*晓',
          marginAccount: '88880790****6380',
        }),
      ],
      orders
    )
    expect(result[0].status).toBe('matched')
    expect(result[0].orderId).toBe('o_1')
    expect(result[0].matchedFields).toContain('保证金账号')
  })

  it('同一佣金记录被两条截图数据命中时保留一条主命中，其余转人工', () => {
    const rows = [rowOf({ rowKey: '0-0' }), rowOf({ rowKey: '0-1' })]
    const result = matchCommissionRows(rows, [orderOf()])
    expect(result.map((row) => row.status)).toEqual(['matched', 'duplicate'])
    expect(result[0].orderId).toBe('o_1')
    expect(result[1].orderId).toBeNull()
    expect(result[1].reason).toContain('已由该行审核')
  })

  it('已审核的记录提示状态而不是重复审核', () => {
    const orders = [orderOf({ status: 'approved' })]
    const result = matchCommissionRows([rowOf()], orders)
    expect(result[0].status).toBe('already_reviewed')
    expect(result[0].orderId).toBeNull()
  })

  it('券商存在但客户名不匹配时给出可解释原因', () => {
    const orders = [orderOf({ userName: '丁伟' })]
    const result = matchCommissionRows([rowOf()], orders)
    expect(result[0].status).toBe('not_found')
    expect(result[0].reason).toContain('客户名称')
  })

  it('关键字段低置信时命中只能作为待确认，不默认自动审核', () => {
    const result = matchCommissionRows([rowOf({ lowConfidenceFields: ['客户名称'] })], [orderOf()])
    expect(result[0].status).toBe('suggested')
    expect(result[0].fallback).toBe(true)
    expect(result[0].orderId).toBe('o_1')
  })

  it('汇总统计覆盖各状态', () => {
    const rows = [rowOf({ rowKey: '0-0' }), rowOf({ rowKey: '0-1', brokerName: '华福证券股份有限公司', brokerKey: '华福证券' })]
    const result = matchCommissionRows(rows, [orderOf()])
    const summary = summarizeAuditRows(result)
    expect(summary.total).toBe(2)
    expect(summary.matched + summary.duplicate + summary.notFound).toBe(2)
  })
})

describe('续页列结构与表头页错位时按内容重新对齐', () => {
  // 真实样本 430 页：表头「券商营业部编号」被 OCR 拆成两格 → 表头页 11 列；
  // 续页 431 只有 10 列且缺「序号/客户名称」两格，直接套用表头页列号会整体错位
  const baseGrid: TableGrid = {
    rowCount: 2,
    colCount: 11,
    cells: [
      { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: '序号' },
      { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: '保证金账号' },
      { row: 0, col: 2, rowSpan: 1, colSpan: 1, text: '券商编号' },
      { row: 0, col: 3, rowSpan: 1, colSpan: 1, text: '券商名称' },
      { row: 0, col: 4, rowSpan: 1, colSpan: 1, text: '券商营业部编号' },
      { row: 0, col: 5, rowSpan: 1, colSpan: 1, text: '号' },
      { row: 0, col: 6, rowSpan: 1, colSpan: 1, text: '券商营业部名称' },
      { row: 0, col: 7, rowSpan: 1, colSpan: 1, text: '客户名称' },
      { row: 0, col: 8, rowSpan: 1, colSpan: 1, text: '银行卡号' },
      { row: 0, col: 9, rowSpan: 1, colSpan: 1, text: '开户日期' },
      { row: 0, col: 10, rowSpan: 1, colSpan: 1, text: '营销人员编号' },
      { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: '1' },
      { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: '88881050****4904' },
      { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: '105' },
      { row: 1, col: 3, rowSpan: 1, colSpan: 1, text: '国投证券股份有限公司' },
      { row: 1, col: 4, rowSpan: 1, colSpan: 1, text: '9066' },
      { row: 1, col: 6, rowSpan: 1, colSpan: 1, text: '西安朱雀大街证券营业部' },
      { row: 1, col: 7, rowSpan: 1, colSpan: 1, text: '鲁*锋' },
      { row: 1, col: 8, rowSpan: 1, colSpan: 1, text: '62170012900****3664' },
      { row: 1, col: 9, rowSpan: 1, colSpan: 1, text: '20261127' },
      { row: 1, col: 10, rowSpan: 1, colSpan: 1, text: '78578519' },
    ],
  }

  // 续页：无序号列、无客户名称列（姓名被并进营业部名称），卡号在第 8 列
  const continuation: TableGrid = {
    rowCount: 1,
    colCount: 10,
    cells: [
      { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: '88880130****4445' },
      { row: 0, col: 2, rowSpan: 1, colSpan: 1, text: '013' },
      { row: 0, col: 3, rowSpan: 1, colSpan: 1, text: '国泰海通证券股份有限公司' },
      { row: 0, col: 4, rowSpan: 1, colSpan: 1, text: '4301' },
      { row: 0, col: 5, rowSpan: 1, colSpan: 1, text: '国泰海通证券湖南长沙五一大道第一一一证券营朱*' },
      { row: 0, col: 7, rowSpan: 1, colSpan: 1, text: '62153403008****0209' },
      { row: 0, col: 8, rowSpan: 1, colSpan: 1, text: '20261204' },
      { row: 0, col: 9, rowSpan: 1, colSpan: 1, text: '78578519' },
    ],
  }

  it('按内容对齐后续页字段不错位，且不再判「列结构不匹配」', () => {
    const result = parseCommissionGrids([
      { imageIndex: 0, fileName: '430.jpg', grid: baseGrid, blocks: [] },
      { imageIndex: 1, fileName: '431.jpg', grid: continuation, blocks: [] },
    ])
    const row = result.rows.find((item) => item.imageIndex === 1)
    expect(row).toBeDefined()
    expect(row?.structureIssue).toBeUndefined()
    expect(row?.marginAccount).toBe('88880130****4445')
    expect(row?.bankCardNo).toBe('62153403008****0209')
    expect(row?.openDate).toBe('20261204')
    expect(row?.salespersonCode).toBe('78578519')
    expect(row?.brokerKey).toBe('国泰海通证券')
    expect(row?.customerName).toBe('朱*')
    expect(result.warnings.join('')).toContain('已按内容重新对齐')
  })

  it('对齐后的续页行可以正常命中（真实样本：朱* ↔ 朱婕 国泰海通待审核）', () => {
    const result = parseCommissionGrids([
      { imageIndex: 0, fileName: '430.jpg', grid: baseGrid, blocks: [] },
      { imageIndex: 1, fileName: '431.jpg', grid: continuation, blocks: [] },
    ])
    const preview = matchCommissionRows(result.rows, [
      orderOf({ id: 'o_zhujie', optionLabel: '国泰海通证券', userName: '朱婕', productName: '建行三方-数据z' }),
    ])
    const target = preview.find((row) => row.customerName === '朱*')
    expect(target?.status).toBe('matched')
    expect(target?.orderId).toBe('o_zhujie')
  })

  it('内容不足以对齐时仍标「列结构不匹配」并禁止自动审核', () => {
    const broken: TableGrid = {
      rowCount: 1,
      colCount: 6,
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: '88880130****4445' },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: '国泰海通证券股份有限公司' },
        { row: 0, col: 2, rowSpan: 1, colSpan: 1, text: '朱*' },
      ],
    }
    const result = parseCommissionGrids([
      { imageIndex: 0, fileName: '430.jpg', grid: baseGrid, blocks: [] },
      { imageIndex: 1, fileName: '431.jpg', grid: broken, blocks: [] },
    ])
    const warnings = result.warnings.join('\n')
    expect(warnings).toContain('列结构不匹配')
    expect(warnings).toContain('无法按内容自动对齐')
    // 该页不产出可信行：解析不出字段的行直接跳过，并提示原因，不会带着错位字段进入审核
    expect(result.rows.every((row) => row.imageIndex === 0)).toBe(true)
  })
})

describe('客户名称被 OCR 并进营业部名称列（真实样本 431 页）', () => {
  it('客户名称列为空、营业部名称尾部带姓名时还原并标注来源', () => {
    const grid = buildGrid([
      ['19', '88880130****4922', '013', '国泰海通证券股份有限公司', '4301', '国泰海通证券湖南长沙五一大道第一证券营周*', '', '162146729200****6774', '20261202', '78578519'],
    ])
    const row = parseCommissionGrid(grid, 0).rows[0]
    expect(row.customerName).toBe('周*')
    expect(row.recoveredFields).toEqual(['客户名称'])
    expect(row.lowConfidenceFields).not.toContain('客户名称')
    expect(row.warnings.join('')).toContain('从「券商营业部名称」尾部还原')
  })

  it('客户名称带营业部末字粘连时去掉重复首字', () => {
    const grid = buildGrid([
      ['22', '88880310****3352', '031', '光大证券股份有限公司', '1238', '光大证券股份有限公司重庆财富大道证券营', '营瞿*伟', '62153403004****3314', '20261204', '78578519'],
    ])
    const row = parseCommissionGrid(grid, 0).rows[0]
    expect(row.customerName).toBe('瞿*伟')
    expect(row.recoveredFields).toEqual(['客户名称'])
  })

  it('还原后的行仍可命中候选，并在原因里说明「由相邻列还原」', () => {
    const grid = buildGrid([
      ['22', '88880310****3352', '031', '光大证券股份有限公司', '1238', '光大证券股份有限公司重庆财富大道证券营瞿*伟', '', '62153403004****3314', '20261204', '78578519'],
    ])
    const rows = parseCommissionGrid(grid, 0).rows
    const preview = matchCommissionRows(rows, [orderOf({ optionLabel: '光大证券', userName: '瞿章伟' })])
    expect(preview[0].customerName).toBe('瞿*伟')
    expect(preview[0].status).toBe('matched')
    expect(preview[0].reason).toContain('由相邻列还原')
  })

  it('营业部名称只以「业部」等普通字结尾时不做还原，仍标低置信', () => {
    const grid = buildGrid([
      ['30', '88880050****4876', '1005', '国信证券股份有限公司', '1005', '国信证券股份有限公司北京昌平证券营业部', '丁', '62170030201****0976', '20261204', '78578519'],
    ])
    const row = parseCommissionGrid(grid, 0).rows[0]
    expect(row.customerName).toBe('丁')
    expect(row.lowConfidenceFields).toContain('客户名称')
  })
})

describe('批次内同卡号回填客户名称', () => {
  it('同一张卡在本批只对应一个客户时回填姓名并标注', () => {
    const rows = [
      rowOf({ rowKey: '0-0', customerName: '丁*', brokerName: '国都证券股份有限公司', brokerKey: '国都证券', bankCardNo: '62170030201****0976' }),
      rowOf({
        rowKey: '1-0',
        imageIndex: 1,
        customerName: '丁',
        brokerName: '国信证券股份有限公司',
        brokerKey: '国信证券',
        bankCardNo: '62170030201****0976',
        lowConfidenceFields: ['客户名称'],
      }),
    ]
    const preview = matchCommissionRows(rows, [orderOf({ id: 'o_gx', optionLabel: '国信证券', userName: '丁伟' })])
    const target = preview.find((row) => row.rowKey === '1-0')
    expect(target?.customerName).toBe('丁*')
    expect(target?.recoveredFields).toEqual(['客户名称'])
    expect(target?.lowConfidenceFields).not.toContain('客户名称')
    expect(target?.status).toBe('matched')
    expect(target?.reason).toContain('由相邻列还原')
  })

  it('同卡号在本批有多个不同姓名的写法时不回填（避免张冠李戴）', () => {
    const rows = [
      rowOf({ rowKey: '0-0', customerName: '丁*伟', bankCardNo: '62170030201****0976' }),
      rowOf({ rowKey: '0-1', customerName: '王*伟', bankCardNo: '62170030201****0976' }),
      rowOf({ rowKey: '1-0', imageIndex: 1, customerName: '丁', bankCardNo: '62170030201****0976', lowConfidenceFields: ['客户名称'] }),
    ]
    const preview = matchCommissionRows(rows, [orderOf()])
    expect(preview.find((row) => row.rowKey === '1-0')?.customerName).toBe('丁')
  })

  it('同卡号有「丁*」与更具体的「丁*伟」时取最具体的一版', () => {
    const rows = [
      rowOf({ rowKey: '0-0', customerName: '丁*', bankCardNo: '62170030201****0976' }),
      rowOf({ rowKey: '0-1', customerName: '丁*伟', bankCardNo: '62170030201****0976' }),
      rowOf({ rowKey: '1-0', imageIndex: 1, customerName: '丁', bankCardNo: '62170030201****0976', lowConfidenceFields: ['客户名称'] }),
    ]
    const preview = matchCommissionRows(rows, [orderOf()])
    expect(preview.find((row) => row.rowKey === '1-0')?.customerName).toBe('丁*伟')
  })
})

describe('同一佣金记录被本批多行命中（同客户多账户）', () => {
  it('保留一条主命中正常审核，其余标为重复并说明去向', () => {
    const rows = [
      rowOf({ rowKey: '0-0', brokerName: '中国银河证券股份有限公司', brokerKey: '银河证券', customerName: '吴*', marginAccount: '88880780****1621' }),
      rowOf({ rowKey: '0-1', brokerName: '中国银河证券股份有限公司', brokerKey: '银河证券', customerName: '吴*晓', marginAccount: '88880780****9263', bankCardNo: '62170030201****9279' }),
    ]
    const orders = [orderOf({ id: 'o_yh', optionLabel: '银河证券', userName: '吴春晓' })]
    const result = matchCommissionRows(rows, orders)
    expect(result[0].status).toBe('matched')
    expect(result[0].orderId).toBe('o_yh')
    expect(result[0].reason).toContain('已由本行占用')
    expect(result[1].status).toBe('duplicate')
    expect(result[1].orderId).toBeNull()
    expect(result[1].reason).toContain('已由该行审核')
  })

  it('有一行账号校验通过时优先由该行审核', () => {
    const rows = [
      rowOf({ rowKey: '0-0', marginAccount: '' }),
      rowOf({ rowKey: '0-1', marginAccount: '88881050****4904' }),
    ]
    const orders = [orderOf({ id: 'o_lock', fundAccount: '88881050****4904' })]
    const result = matchCommissionRows(rows, orders)
    expect(result[1].status).toBe('matched')
    expect(result[1].matchedFields).toContain('保证金账号')
    expect(result[0].status).toBe('duplicate')
  })
})

describe('脱敏同名不同人（吴春晓 / 吴佳晓 都是「吴*晓」）', () => {
  const orders = (): MatchableOrder[] => [
    orderOf({ id: 'o_jia', optionLabel: '银河证券', userName: '吴佳晓', status: 'approved', createdAt: '2026-11-30 13:28:35' }),
    orderOf({ id: 'o_chun', optionLabel: '银河证券', userName: '吴春晓', status: 'pending', createdAt: '2026-12-01 12:53:16' }),
  ]
  const rowOfWu = (openDate: string, card = '62170030201****4516', account = '88880780****9521'): CommissionAuditRow =>
    rowOf({
      brokerName: '中国银河证券股份有限公司',
      brokerKey: '银河证券',
      customerName: '吴*晓',
      openDate,
      bankCardNo: card,
      marginAccount: account,
    })

  it('开户日期指向已审核的那位时，判「已审核」而不是算到另一位的待审核记录上', () => {
    const result = matchCommissionRows([rowOfWu('20261130')], orders())
    expect(result[0].status).toBe('already_reviewed')
    expect(result[0].orderId).toBeNull()
    expect(result[0].reason).toContain('吴佳晓')
    expect(result[0].reason).toContain('o_jia')
  })

  it('开户日期指向待审核的那位时，命中该订单', () => {
    const result = matchCommissionRows([rowOfWu('20261201')], orders())
    expect(result[0].status).toBe('matched')
    expect(result[0].orderId).toBe('o_chun')
    expect(result[0].reason).toContain('唯一待审核记录为「吴春晓」')
    expect(result[0].reason).toContain('无法按卡号区分同名客户')
  })

  it('两行分别属于两个人时，各自落到各自的订单（不互相吞并）', () => {
    const rows = [
      rowOfWu('20261130', '62170030201****4516', '88880780****9521'),
      rowOfWu('20261201', '62170030201****9279', '88880780****9263'),
    ]
    const result = matchCommissionRows(rows, orders())
    expect(result[0].status).toBe('already_reviewed')
    expect(result[0].reason).toContain('o_jia')
    expect(result[1].status).toBe('matched')
    expect(result[1].orderId).toBe('o_chun')
  })

  it('同卡号回填只按卡号归属，不会把同名另一个人的姓名回填进来', () => {
    const rows = [
      rowOf({ rowKey: '0-0', brokerName: '中国银河证券股份有限公司', brokerKey: '银河证券', customerName: '吴佳晓', bankCardNo: '62170030201****4516' }),
      rowOf({ rowKey: '0-1', brokerName: '中国银河证券股份有限公司', brokerKey: '银河证券', customerName: '吴*晓', bankCardNo: '62170030201****9279' }),
      rowOf({ rowKey: '0-2', brokerName: '中国银河证券股份有限公司', brokerKey: '银河证券', customerName: '吴*', bankCardNo: '62170030201****4516' }),
    ]
    const result = matchCommissionRows(rows, orders())
    // 卡号与 0-0 相同 → 细化回填为明文「吴佳晓」，而不是同名脱敏的另一位
    expect(result[2].customerName).toBe('吴佳晓')
    expect(result[2].recoveredFields).toEqual(['客户名称'])
    // 卡号不同（0-1）保持自己的脱敏名，不被覆盖
    expect(result[1].customerName).toBe('吴*晓')
  })
})

describe('已删除记录的解释', () => {
  it('命中已删除记录时明确说明「已被删除」，且不产生可审核的 orderId', () => {
    const result = matchCommissionRows([rowOf()], [orderOf({ deleted: true })])
    expect(result[0].status).toBe('not_found')
    expect(result[0].orderId).toBeNull()
    expect(result[0].reason).toContain('已被删除')
    expect(result[0].matchedFields).toEqual([])
  })
})

describe('开户日期与做单时间的时间窗', () => {
  // 开户日期 20261204；o_a 做单早 1 天（窗内），o_b 做单早 14 天（窗外）
  const twoOrders = (): MatchableOrder[] => [
    orderOf({ id: 'o_a', createdAt: '2026-12-03 09:00:00' }),
    orderOf({ id: 'o_b', createdAt: '2026-11-20 09:00:00' }),
  ]

  it('窗口内唯一候选只作为待确认，不自动勾选', () => {
    const result = matchCommissionRows([rowOf({ openDate: '20261204' })], twoOrders(), { dateWindowDays: 3 })
    expect(result[0].status).toBe('suggested')
    expect(result[0].orderId).toBe('o_a')
    expect(result[0].fallback).toBe(true)
    expect(result[0].reason).toContain('≤ 3 天')
  })

  it('窗口可配置：收紧到 0 天后无法区分时仍标「需人工核对」，而不是未命中', () => {
    const result = matchCommissionRows([rowOf({ openDate: '20261204' })], twoOrders(), { dateWindowDays: 0 })
    expect(result[0].status).toBe('ambiguous')
    expect(result[0].orderId).toBeNull()
    expect(result[0].reason).toContain('时间窗只用于收窄，不作为拒绝理由')
  })

  it('开户日期与做单日期同日时命中（默认窗口包含 0 天）', () => {
    const orders = [orderOf({ id: 'o_same', createdAt: '2026-12-04 09:00:00' })]
    const result = matchCommissionRows([rowOf({ openDate: '20261204' })], orders)
    expect(result[0].status).toBe('matched')
  })

  it('开户日期早于做单日期时不被直接拒绝，只作为收窄依据', () => {
    const orders = [
      orderOf({ id: 'o_x', createdAt: '2026-12-08 09:00:00' }),
      orderOf({ id: 'o_y', createdAt: '2026-12-09 09:00:00' }),
    ]
    const result = matchCommissionRows([rowOf({ openDate: '20261204' })], orders)
    expect(result[0].status).toBe('ambiguous')
    expect(result[0].candidates).toHaveLength(2)
    expect(result[0].reason).toContain('时间窗只用于收窄')
  })
})

describe('渠道「合格数据清单」：表头与行解析', () => {
  /**
   * 真实截图（渠道_薪火）的表头形态：列之间有下拉箭头、项目名称与姓名之间少一列，
   * 卡号列的表头是「卡号/营业部（限三需要交）」。
   */
  const headerCells = [
    { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: '日期' },
    { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: '项目名称' },
    { row: 0, col: 3, rowSpan: 1, colSpan: 1, text: '证券名称v' },
    { row: 0, col: 4, rowSpan: 1, colSpan: 1, text: '姓名' },
    { row: 0, col: 5, rowSpan: 1, colSpan: 1, text: '号码' },
    { row: 0, col: 9, rowSpan: 1, colSpan: 1, text: '卡号/营业部（限三需要交）' },
    { row: 0, col: 10, rowSpan: 1, colSpan: 1, text: '渠道' },
    { row: 0, col: 12, rowSpan: 1, colSpan: 1, text: '数据反馈' },
  ]

  it('识别表头（证券名称/姓名/号码/数据反馈）并解析出合格行', () => {
    const grid: TableGrid = {
      rowCount: 2,
      colCount: 16,
      cells: [
        ...headerCells,
        // 数据行：OCR 把姓名落在第 5 列、号码落在第 6 列（表头是第 4、5 列）
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: '11.29' },
        { row: 1, col: 1, rowSpan: 1, colSpan: 2, text: '中行三方一拖三数据单' },
        { row: 1, col: 3, rowSpan: 1, colSpan: 1, text: '中泰' },
        { row: 1, col: 5, rowSpan: 1, colSpan: 1, text: '柯紫钰' },
        { row: 1, col: 6, rowSpan: 1, colSpan: 1, text: '135-7621' },
        { row: 1, col: 8, rowSpan: 1, colSpan: 1, text: '277576' },
        { row: 1, col: 12, rowSpan: 1, colSpan: 1, text: '合格' },
      ],
    }
    const header = detectChannelListHeader(grid)
    expect(header?.row).toBe(0)
    const { rows, skipped } = parseChannelListGrid(grid, 0)
    expect(skipped).toBe(0)
    expect(rows).toHaveLength(1)
    expect(rows[0].qualified).toBe(true)
    expect(rows[0].row.brokerName).toBe('中泰')
    expect(rows[0].row.brokerKey).toBe('中泰证券')
    expect(rows[0].row.customerName).toBe('柯紫钰')
    expect(rows[0].row.phone).toBe('135-7621')
    expect(rows[0].row.branchCode).toBe('277576')
    expect(rows[0].row.projectName).toBe('中行三方一拖三数据单')
    expect(rows[0].row.openDate).toBe('20261129')
    expect(rows[0].row.feedback).toBe('合格')
  })

  it('数据反馈不是「合格」的行标为不进入审核', () => {
    const grid: TableGrid = {
      rowCount: 2,
      colCount: 16,
      cells: [
        ...headerCells,
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: '11.29' },
        { row: 1, col: 3, rowSpan: 1, colSpan: 1, text: '中金' },
        { row: 1, col: 4, rowSpan: 1, colSpan: 1, text: '柯紫钰' },
        { row: 1, col: 5, rowSpan: 1, colSpan: 1, text: '135-7621' },
        { row: 1, col: 12, rowSpan: 1, colSpan: 1, text: '无数据' },
      ],
    }
    const { rows } = parseChannelListGrid(grid, 0)
    expect(rows).toHaveLength(1)
    expect(rows[0].qualified).toBe(false)
    expect(rows[0].row.feedback).toBe('无数据')
  })

  it('表头文字被 OCR 判成跨行时不当作姓名/号码', () => {
    const grid: TableGrid = {
      rowCount: 2,
      colCount: 16,
      cells: [
        ...headerCells.filter((cell) => cell.col !== 5),
        // 「号码」表头被识别成跨两行，数据行这一列读到的是表头文字
        { row: 0, col: 5, rowSpan: 2, colSpan: 1, text: '号码' },
        { row: 1, col: 3, rowSpan: 1, colSpan: 1, text: '中泰' },
        { row: 1, col: 12, rowSpan: 1, colSpan: 1, text: '合格' },
      ],
    }
    const { rows } = parseChannelListGrid(grid, 0)
    expect(rows).toHaveLength(1)
    expect(rows[0].row.phone).toBe('')
    expect(rows[0].row.customerName).toBe('')
    expect(rows[0].row.warnings.join('；')).toContain('未还原出客户姓名')
  })

  it('「未合格 / 不合格」不能被当成合格放过', () => {
    const grid: TableGrid = {
      rowCount: 2,
      colCount: 16,
      cells: [
        ...headerCells,
        { row: 1, col: 3, rowSpan: 1, colSpan: 1, text: '中金' },
        { row: 1, col: 4, rowSpan: 1, colSpan: 1, text: '柯紫钰' },
        { row: 1, col: 5, rowSpan: 1, colSpan: 1, text: '135-7621' },
        { row: 1, col: 12, rowSpan: 1, colSpan: 1, text: '未合格' },
      ],
    }
    const { rows } = parseChannelListGrid(grid, 0)
    expect(rows[0].qualified).toBe(false)
  })

  it('连姓名和号码都没有的行（多行被合并）直接丢弃并计数', () => {
    const grid: TableGrid = {
      rowCount: 3,
      colCount: 16,
      cells: [
        ...headerCells,
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: '12.112.112.212.2' },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: '中行三方一拖三数据单中行三方一拖三数据单' },
      ],
    }
    const { rows, skipped } = parseChannelListGrid(grid, 0)
    expect(rows).toHaveLength(0)
    expect(skipped).toBe(1)
  })
})

describe('手机号比对（渠道清单的号码列）', () => {
  it('脱敏手机号按可见段比对', () => {
    expect(comparePhone('137****0485', '13787400485')).toBe('match')
    expect(comparePhone('137****0485', '13700000000')).toBe('mismatch')
  })

  it('`135-7621` 这类省略中间的写法按「前缀 + 后缀」比对', () => {
    expect(comparePhone('135-7621', '13507027621')).toBe('match')
    expect(comparePhone('135-7621', '13507029999')).toBe('mismatch')
  })

  it('任一侧没有可用数字时返回 unknown，不判同也不同', () => {
    expect(comparePhone('', '13507027621')).toBe('unknown')
    expect(comparePhone('号码', '13507027621')).toBe('unknown')
  })
})

describe('渠道清单的券商简称与网点前缀', () => {
  it('两字简称能对上库内短名', () => {
    expect(brokerNamesCompatible('中泰', '中泰证券')).toBe(true)
    expect(brokerNamesCompatible('中金', '中金公司')).toBe(true)
  })

  it('带网点数字前缀的简称按券商主体比对', () => {
    expect(brokerKeyOf('3251国投')).toBe('国投证券')
    expect(brokerKeyOf('3251上海')).toBe('上海证券')
    expect(brokerNamesCompatible('3251国投', '国投证券')).toBe(true)
  })

  it('不同券商不互相命中', () => {
    expect(brokerNamesCompatible('中泰', '中金公司')).toBe(false)
    expect(brokerNamesCompatible('国投', '上海证券')).toBe(false)
  })
})

describe('渠道清单匹配：库内没有券商维度时按姓名 + 手机号', () => {
  const channelRowOf = (overrides: Partial<CommissionAuditRow> = {}): CommissionAuditRow =>
    rowOf({
      brokerName: '中泰',
      brokerKey: '中泰证券',
      customerName: '柯紫钰',
      bankCardNo: '',
      marginAccount: '',
      branchCode: '277576',
      phone: '135-7621',
      feedback: '合格',
      projectName: '中行三方一拖三数据单',
      ...overrides,
    })

  it('姓名 + 手机号唯一命中时直接命中，并说明按手机号匹配', () => {
    const orders = [orderOf({ id: 'o_only', optionLabel: '中行三方一拖三数据单-单1', userName: '柯紫钰', userPhone: '13507027621' })]
    const result = matchCommissionRows([channelRowOf()], orders)
    expect(result[0].status).toBe('matched')
    expect(result[0].orderId).toBe('o_only')
    expect(result[0].matchedFields).toEqual(['客户名称', '手机号'])
    expect(result[0].reason).toContain('不区分券商')
  })

  it('同名同手机号有多条待审核时判多条命中，不猜是哪一条', () => {
    const orders = [
      orderOf({ id: 'o_1', optionLabel: '中行三方一拖三数据单-单1', userName: '柯紫钰', userPhone: '13507027621' }),
      orderOf({ id: 'o_2', optionLabel: '中行三方一拖三数据单-单2', userName: '柯紫钰', userPhone: '13507027621' }),
    ]
    const result = matchCommissionRows([channelRowOf()], orders)
    expect(result[0].status).toBe('ambiguous')
    expect(result[0].orderId).toBeNull()
    expect(result[0].candidates).toHaveLength(2)
    expect(result[0].reason).toContain('需人工指定')
  })

  it('同一个人另一个银行产品的记录被排除，不会错配到别的产品上', () => {
    const orders = [
      orderOf({ id: 'o_zhong', optionLabel: '中行三方一拖三数据单', userName: '柯紫钰', userPhone: '13507027621' }),
      orderOf({ id: 'o_gong', optionLabel: '工行三方数据单码2', userName: '柯紫钰', userPhone: '13507027621' }),
    ]
    const result = matchCommissionRows([channelRowOf()], orders)
    expect(result[0].status).toBe('matched')
    expect(result[0].orderId).toBe('o_zhong')
    expect(result[0].reason).toContain('已限定项目为「中行」类产品')
  })

  it('只有其他银行产品时明确说「产品不一致」，而不是含糊的未命中', () => {
    const orders = [orderOf({ id: 'o_gong', optionLabel: '工行三方数据单码2', userName: '柯紫钰', userPhone: '13507027621' })]
    const result = matchCommissionRows([channelRowOf()], orders)
    expect(result[0].status).toBe('not_found')
    expect(result[0].orderId).toBeNull()
    expect(result[0].reason).toContain('其他银行产品')
  })

  it('手机号对不上时不命中（不放宽为只按姓名匹配）', () => {
    const orders = [orderOf({ id: 'o_other', optionLabel: '中行三方一拖三数据单', userName: '柯紫钰', userPhone: '13500000000' })]
    const result = matchCommissionRows([channelRowOf()], orders)
    expect(result[0].status).toBe('not_found')
    expect(result[0].orderId).toBeNull()
  })

  it('「未合格 / 不合格」等其他反馈值仍然不进入审核（口径未变）', () => {
    const orders = [orderOf({ id: 'o_1', optionLabel: '中行三方一拖三数据单-单1', userName: '柯紫钰', userPhone: '13507027621' })]
    const result = matchCommissionRows([channelRowOf({ feedback: '未合格' })], orders)
    expect(result[0].status).toBe('not_found')
    expect(result[0].reason).toContain('不是「合格」')
  })

  it('「无数据」且唯一命中 → 待驳回，原因无数据', () => {
    const orders = [
      orderOf({ id: 'o_1', optionLabel: '中行三方一拖三数据单-单1', userName: '柯紫钰', userPhone: '13507027621' }),
    ]
    const result = matchCommissionRows([channelRowOf({ feedback: '无数据' })], orders)
    expect(result[0].status).toBe('reject')
    expect(result[0].orderId).toBe('o_1')
    expect(result[0].rejectReason).toBe('无数据')
    expect(result[0].reason).toContain('驳回')
    expect(summarizeAuditRows(result).reject).toBe(1)
  })

  it('「无数据」但没有唯一订单时不预置驳回，仍判未命中/多条命中', () => {
    const ambiguous = matchCommissionRows(
      [channelRowOf({ feedback: '无数据' })],
      [
        orderOf({ id: 'o_1', optionLabel: '中行三方一拖三数据单-单1', userName: '柯紫钰', userPhone: '13507027621' }),
        orderOf({ id: 'o_2', optionLabel: '中行三方一拖三数据单-单2', userName: '柯紫钰', userPhone: '13507027621' }),
      ]
    )
    expect(ambiguous[0].status).toBe('ambiguous')
    expect(ambiguous[0].orderId).toBeNull()
    expect(ambiguous[0].rejectReason).toBeUndefined()
    expect(ambiguous[0].reason).toContain('未预置驳回')

    const missing = matchCommissionRows(
      [channelRowOf({ feedback: '无数据', phone: '13599990000' })],
      [orderOf({ id: 'o_1', optionLabel: '中行三方一拖三数据单-单1', userName: '柯紫钰', userPhone: '13507027621' })]
    )
    expect(missing[0].status).toBe('not_found')
    expect(missing[0].reason).toContain('未预置驳回')
  })

  it('「无数据」行已审核过时不改成待驳回', () => {
    const orders = [
      orderOf({ id: 'o_1', optionLabel: '中行三方一拖三数据单-单1', userName: '柯紫钰', userPhone: '13507027621', status: 'approved' }),
    ]
    const result = matchCommissionRows([channelRowOf({ feedback: '无数据' })], orders)
    expect(result[0].status).toBe('already_reviewed')
    expect(result[0].rejectReason).toBeUndefined()
  })

  it('确认执行的动作：待驳回行执行驳回（原因无数据），其余行执行通过', () => {
    expect(reviewActionOf({ status: 'reject', rejectReason: '无数据' })).toEqual({ action: 'reject', reason: '无数据' })
    // 原因为空时兜底为「无数据」，不产生空原因驳回
    expect(reviewActionOf({ status: 'reject' })).toEqual({ action: 'reject', reason: '无数据' })
    expect(reviewActionOf({ status: 'matched' })).toEqual({ action: 'approve' })
  })

  it('同一客户的两行指向同一条记录时不算「截图内重复」（身份字段为空不能用来判重）', () => {
    const orders = [
      orderOf({ id: 'o_1', optionLabel: '中行三方一拖三数据单-单1', userName: '柯紫钰', userPhone: '13507027621' }),
      orderOf({ id: 'o_2', optionLabel: '中行三方一拖三数据单-单2', userName: '柯紫钰', userPhone: '13507027621' }),
    ]
    const result = matchCommissionRows(
      [channelRowOf({ rowKey: '0-0' }), channelRowOf({ rowKey: '0-1', brokerName: '中金', brokerKey: '中金公司' })],
      orders
    )
    expect(result[0].status).toBe('ambiguous')
    expect(result[1].status).toBe('ambiguous')
    expect(result[1].reason).not.toContain('截图内出现')
  })
})

describe('按行识别（低分辨率截图逐行 OCR）的文本解析', () => {
  it('一行文本按值的形状组装成审单行', () => {
    const parsed = parseChannelRowText(
      '12.1 中行三方一拖三数据单 国投 吴春晓 137****0485 322496 金卢比网络 10 合格 是12.31 Z51',
      { imageIndex: 0, rowIndex: 0, rowKey: '0-b1' }
    )
    expect(parsed).not.toBeNull()
    expect(parsed?.row.openDate).toBe('20261201')
    expect(parsed?.row.brokerName).toBe('国投')
    expect(parsed?.row.customerName).toBe('吴春晓')
    expect(parsed?.row.phone).toBe('137****0485')
    expect(parsed?.row.branchCode).toBe('322496')
    expect(parsed?.row.feedback).toBe('合格')
    expect(parsed?.qualified).toBe(true)
  })

  it('认不出的词（渠道/单位/结算状态）不会串到姓名或号码上', () => {
    const parsed = parseChannelRowText('11.29 中泰 柯紫钰 135-7621 277576 金卢比网络 10 无数据', {
      imageIndex: 0,
      rowIndex: 1,
      rowKey: '0-b2',
    })
    expect(parsed?.row.customerName).toBe('柯紫钰')
    expect(parsed?.row.phone).toBe('135-7621')
    expect(parsed?.row.branchCode).toBe('277576')
    expect(parsed?.qualified).toBe(false)
  })
})

describe('粘贴 / CSV / Markdown 导入解析', () => {
  const header = '日期\t项目名称\t证券名称\t姓名\t号码\t卡号/营业部（限三需要交）\t渠道\t单位\t数据反馈'

  it('Excel 复制的制表符文本按表头解析', () => {
    const parsed = parseTabularText(
      [
        header,
        '11.29\t中行三方一拖三数据单\t中泰\t柯紫钰\t135-7621\t277576\t金卢比网络\t10\t合格',
        '11.29\t中行三方一拖三数据单\t中金\t柯紫钰\t135-7621\t277576\t金卢比网络\t10\t无数据',
      ].join('\n'),
      'paste'
    )
    expect(parsed.format).toBe('tsv')
    expect(parsed.usedHeader).toBe(true)
    expect(parsed.rows).toHaveLength(2)
    expect(parsed.rows[0].row.brokerName).toBe('中泰')
    expect(parsed.rows[0].row.customerName).toBe('柯紫钰')
    expect(parsed.rows[0].row.phone).toBe('135-7621')
    expect(parsed.rows[0].row.branchCode).toBe('277576')
    expect(parsed.rows[0].row.openDate).toBe('20261129')
    expect(parsed.rows[0].row.source).toBe('paste')
    expect(parsed.rows[1].qualified).toBe(false)
  })

  it('CSV 支持双引号包裹与内嵌逗号', () => {
    const parsed = parseTabularText(
      [
        '日期,项目名称,证券名称,姓名,号码,卡号,数据反馈',
        '12.1,"中行三方一拖三,数据单",国投,吴春晓,137****0485,322496,合格',
      ].join('\n'),
      'csv'
    )
    expect(parsed.format).toBe('csv')
    expect(parsed.rows).toHaveLength(1)
    expect(parsed.rows[0].row.projectName).toBe('中行三方一拖三,数据单')
    expect(parsed.rows[0].row.source).toBe('csv')
    expect(parsed.rows[0].row.customerName).toBe('吴春晓')
  })

  it('Markdown 表格：忽略分隔行、处理对齐冒号与空单元格', () => {
    const parsed = parseTabularText(
      [
        '| 日期 | 项目名称 | 证券名称 | 姓名 | 号码 | 卡号/营业部 | 数据反馈 |',
        '| :--- | :--- | :---: | ---: | --- | --- | --- |',
        '| 12.2 | 中行三方一拖三数据单 | 3251国投 | 刘洪滔 | 138****0793 | 295594 | 合格 |',
        '| 12.2 |  | 3251上海 | 刘洪滔 | 138****0793 | 295594 | 合格 |',
      ].join('\n'),
      'paste'
    )
    expect(parsed.format).toBe('markdown')
    expect(parsed.usedHeader).toBe(true)
    expect(parsed.rows).toHaveLength(2)
    expect(parsed.rows[0].row.brokerKey).toBe('国投证券')
    expect(parsed.rows[0].row.customerName).toBe('刘洪滔')
    expect(parsed.rows[1].row.brokerName).toBe('3251上海')
    // 空的项目名称单元格：不猜，保持为空
    expect(parsed.rows[1].row.projectName ?? '').toBe('')
  })

  it('Markdown 单元格两侧多余空格不影响解析', () => {
    const parsed = parseTabularText(
      ['|证券名称|姓名|号码|', '|---|---|---|', '|  中泰  |  柯紫钰  |  135-7621  |'].join('\n'),
      'paste'
    )
    expect(parsed.rows[0].row.brokerName).toBe('中泰')
    expect(parsed.rows[0].row.customerName).toBe('柯紫钰')
    expect(parsed.rows[0].row.phone).toBe('135-7621')
  })

  it('没有表头时按值形状推断列，并给出「已推断」提示', () => {
    const parsed = parseTabularText(
      ['中泰\t柯紫钰\t135-7621\t277576\t合格', '中金\t柯紫钰\t135-7621\t277576\t无数据'].join('\n'),
      'paste'
    )
    expect(parsed.usedHeader).toBe(false)
    expect(parsed.rows).toHaveLength(2)
    expect(parsed.rows[0].row.brokerName).toBe('中泰')
    expect(parsed.rows[0].row.customerName).toBe('柯紫钰')
    expect(parsed.warnings.join('；')).toContain('推断列')
  })

  it('没有姓名/号码/券商的行被跳过并计数', () => {
    const parsed = parseTabularText([header, '12.1\t中行三方一拖三数据单\t\t\t\t\t金卢比网络\t10\t合格'].join('\n'), 'paste')
    expect(parsed.rows).toHaveLength(0)
    expect(parsed.skipped).toBe(1)
  })

  it('既没有表头也无法推断姓名/号码列时明确报错而不是静默错位', () => {
    const parsed = parseTabularText(['1\t2\t3', '4\t5\t6'].join('\n'), 'paste')
    expect(parsed.rows).toHaveLength(0)
    expect(parsed.warnings.join('；')).toContain('无法按值的形状判断')
  })
})

describe('订单备注里的券商', () => {
  it('备注「券商[卡xxx]」解析出券商与卡号', () => {
    expect(parseOrderRemark('中泰[卡277576]')).toEqual({ brokerName: '中泰', cardNo: '277576' })
    expect(parseOrderRemark('长江[卡322496]')).toEqual({ brokerName: '长江', cardNo: '322496' })
  })

  it('备注带网点编号前缀时也能解析出券商', () => {
    expect(parseOrderRemark('3Z51国投[卡295594]')).toEqual({ brokerName: '国投', cardNo: '295594' })
    expect(parseOrderRemark('G204平安')).toEqual({ brokerName: '平安', cardNo: '' })
  })

  it('备注里没有券商时不当成券商（避免把「加急」这类备注当券商排除候选）', () => {
    expect(parseOrderRemark('加急处理').brokerName).toBe('')
    expect(parseOrderRemark('').brokerName).toBe('')
  })

  const rowOfChannel = (overrides: Partial<CommissionAuditRow> = {}): CommissionAuditRow =>
    rowOf({
      brokerName: '中泰',
      brokerKey: '中泰证券',
      customerName: '柯紫钰',
      bankCardNo: '',
      marginAccount: '',
      branchCode: '277576',
      phone: '135-7621',
      feedback: '合格',
      projectName: '中行三方一拖三数据单',
      ...overrides,
    })

  const twoOrders = (): MatchableOrder[] => [
    orderOf({
      id: 'o_zhongtai',
      optionLabel: '中行三方一拖三数据单-单1',
      userName: '柯紫钰',
      userPhone: '13507027621',
      remark: '中泰[卡277576]',
    }),
    orderOf({
      id: 'o_zhongjin',
      optionLabel: '中行三方一拖三数据单-单2',
      userName: '柯紫钰',
      userPhone: '13507027621',
      remark: '中金[卡277576]',
    }),
  ]

  it('备注券商区分同客户两条记录，各自收敛到唯一订单', () => {
    const result = matchCommissionRows(
      [rowOfChannel({ rowKey: '0-0' }), rowOfChannel({ rowKey: '0-1', brokerName: '中金', brokerKey: '中金公司' })],
      twoOrders()
    )
    expect(result[0].status).toBe('matched')
    expect(result[0].orderId).toBe('o_zhongtai')
    expect(result[0].matchedFields).toContain('备注券商')
    expect(result[0].reason).toContain('券商取自订单备注「中泰」')
    expect(result[1].status).toBe('matched')
    expect(result[1].orderId).toBe('o_zhongjin')
  })

  it('备注券商与截图券商矛盾时不作为候选，并说明原因', () => {
    const orders = [
      orderOf({ id: 'o_jin', optionLabel: '中行三方一拖三数据单', userName: '柯紫钰', userPhone: '13507027621', remark: '中金[卡277576]' }),
    ]
    const result = matchCommissionRows([rowOfChannel()], orders)
    expect(result[0].status).toBe('not_found')
    expect(result[0].orderId).toBeNull()
    expect(result[0].reason).toContain('备注券商与截图券商')
  })

  it('备注里没有券商时保持「多条命中」，不靠猜', () => {
    const orders = twoOrders().map((order) => ({ ...order, remark: '' }))
    const result = matchCommissionRows([rowOfChannel()], orders)
    expect(result[0].status).toBe('ambiguous')
    expect(result[0].candidates).toHaveLength(2)
  })

  it('备注卡号与截图卡号不一致时判冲突，不自动审核', () => {
    const orders = [
      orderOf({ id: 'o_card', optionLabel: '中行三方一拖三数据单', userName: '柯紫钰', userPhone: '13507027621', remark: '中泰[卡999999]' }),
    ]
    const result = matchCommissionRows([rowOfChannel()], orders)
    expect(result[0].status).toBe('conflict')
    expect(result[0].reason).toContain('卡号/营业部与备注不一致')
  })

  it('手机号与记录不一致时判冲突（不因券商/姓名相同就放行）', () => {
    const orders = [
      orderOf({ id: 'o_phone', optionLabel: '中行三方一拖三数据单', userName: '柯紫钰', userPhone: '13500000000', remark: '中泰[卡277576]' }),
    ]
    const result = matchCommissionRows([rowOfChannel()], orders)
    expect(result[0].status).toBe('conflict')
    expect(result[0].reason).toContain('手机号与佣金记录不一致')
  })
})
