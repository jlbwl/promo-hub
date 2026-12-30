/**
 * 佣金 AI 审单：纯函数单测（脱敏比对 / 券商归一 / 表格解析 / 匹配判定）
 *
 * 用例来自真实截图（`码上通营销签约明细表`）与真实库内数据形状：
 * 客户名称与银行卡号都是脱敏值，库内是明文；库内资金账号几乎为空。
 */
import { describe, expect, it } from 'vitest'
import {
  brokerNamesCompatible,
  brokerKeyOf,
  compareMaskedNumber,
  matchCommissionRows,
  nameMaskCompatible,
  normalizeBrokerName,
  parseCommissionGrid,
  summarizeAuditRows,
  type CommissionAuditRow,
  type MatchableOrder,
  type TableGrid,
} from '../commissionAudit/index.js'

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

  it('同一佣金记录被两条截图数据命中时全部转人工', () => {
    const rows = [rowOf({ rowKey: '0-0' }), rowOf({ rowKey: '0-1' })]
    const result = matchCommissionRows(rows, [orderOf()])
    expect(result.map((row) => row.status)).toEqual(['duplicate', 'duplicate'])
    expect(result.every((row) => row.orderId === null)).toBe(true)
    expect(result[0].reason).toContain('同一佣金记录')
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
