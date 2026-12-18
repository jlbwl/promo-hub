/**
 * 佣金检索参数模块：列表与导出共用，必须保证条件映射、清空与展示口径一致。
 */
import { describe, it, expect } from 'vitest'
import {
  COMMISSION_STATUS_OPTIONS,
  buildCommissionListParams,
  countActiveFilters,
  createEmptyCommissionFilters,
  describeActiveConditions,
  describeCommissionFilters,
  formatDateRange,
  hasActiveCommissionFilters,
  hasExtraCommissionFilters,
  normalizeDateRange,
  sanitizeFilePart,
} from '../query'

describe('buildCommissionListParams', () => {
  it('无条件时只带分页参数', () => {
    expect(buildCommissionListParams(createEmptyCommissionFilters(), 1, 10)).toEqual({
      page: 1,
      pageSize: 10,
    })
  })

  it('关键字去首尾空格后下发；纯空白不下发', () => {
    expect(
      buildCommissionListParams({ ...createEmptyCommissionFilters(), keyword: '  张三  ' }, 1, 10)
    ).toEqual({ page: 1, pageSize: 10, keyword: '张三' })
    expect(
      buildCommissionListParams({ ...createEmptyCommissionFilters(), keyword: '   ' }, 1, 10)
    ).not.toHaveProperty('keyword')
  })

  it('结算状态沿用订单状态枚举值，all 不下发', () => {
    expect(
      buildCommissionListParams({ ...createEmptyCommissionFilters(), status: 'settled' }, 1, 10)
    ).toMatchObject({ status: 'settled' })
    expect(
      buildCommissionListParams({ ...createEmptyCommissionFilters(), status: 'all' }, 1, 10)
    ).not.toHaveProperty('status')
  })

  it('做单日期范围按自然日下发，单日与区间同口径', () => {
    expect(
      buildCommissionListParams(
        {
          ...createEmptyCommissionFilters(),
          createdStartDate: '2026-12-01',
          createdEndDate: '2026-12-18',
        },
        1,
        10
      )
    ).toEqual({
      page: 1,
      pageSize: 10,
      createdStartDate: '2026-12-01',
      createdEndDate: '2026-12-18',
    })

    expect(
      buildCommissionListParams(
        {
          ...createEmptyCommissionFilters(),
          createdStartDate: '2026-12-18',
          createdEndDate: '2026-12-18',
        },
        1,
        10
      )
    ).toEqual({
      page: 1,
      pageSize: 10,
      createdStartDate: '2026-12-18',
      createdEndDate: '2026-12-18',
    })
  })

  it('交单状态映射为后端 submitted=1/0，all 不下发', () => {
    expect(
      buildCommissionListParams({ ...createEmptyCommissionFilters(), submitted: 'submitted' }, 1, 10)
    ).toMatchObject({ submitted: 1 })
    expect(
      buildCommissionListParams(
        { ...createEmptyCommissionFilters(), submitted: 'unsubmitted' },
        1,
        10
      )
    ).toMatchObject({ submitted: 0 })
    expect(
      buildCommissionListParams({ ...createEmptyCommissionFilters(), submitted: 'all' }, 1, 10)
    ).not.toHaveProperty('submitted')
  })

  it('多条件组合时全部下发，分页参数保持独立', () => {
    expect(
      buildCommissionListParams(
        {
          keyword: '1380000',
          status: 'approved',
          createdStartDate: '2026-12-01',
          createdEndDate: '2026-12-18',
          submitted: 'unsubmitted',
        },
        3,
        10
      )
    ).toEqual({
      page: 3,
      pageSize: 10,
      keyword: '1380000',
      status: 'approved',
      createdStartDate: '2026-12-01',
      createdEndDate: '2026-12-18',
      submitted: 0,
    })
  })
})

describe('日期范围与条件判断', () => {
  it('非法日期置空，起止颠倒自动交换', () => {
    expect(normalizeDateRange('2026-12-18', '2026-12-01')).toEqual(['2026-12-01', '2026-12-18'])
    expect(normalizeDateRange('2026-13-40', '2026-12-01')).toEqual(['', '2026-12-01'])
    expect(normalizeDateRange('', '')).toEqual(['', ''])
  })

  it('日期展示：空为全部，同日单日，跨日为区间', () => {
    expect(formatDateRange('', '')).toBe('')
    expect(formatDateRange('2026-12-18', '2026-12-18')).toBe('2026-12-18')
    expect(formatDateRange('2026-12-01', '2026-12-18')).toBe('2026-12-01 至 2026-12-18')
  })

  it('条件存在性：结算状态单独判断，摘要行只看其余条件', () => {
    const defaults = createEmptyCommissionFilters()
    expect(hasActiveCommissionFilters(defaults)).toBe(false)
    expect(hasExtraCommissionFilters(defaults)).toBe(false)

    expect(hasActiveCommissionFilters({ ...defaults, status: 'pending' })).toBe(true)
    expect(hasExtraCommissionFilters({ ...defaults, status: 'pending' })).toBe(false)

    expect(hasExtraCommissionFilters({ ...defaults, keyword: ' 张三 ' })).toBe(true)
    expect(hasExtraCommissionFilters({ ...defaults, submitted: 'submitted' })).toBe(true)
    expect(hasExtraCommissionFilters({ ...defaults, createdStartDate: '2026-12-01' })).toBe(true)
  })

  it('结算状态选项与后端白名单一致', () => {
    expect(COMMISSION_STATUS_OPTIONS.map((option) => option.value)).toEqual([
      'all',
      'pending',
      'approved',
      'pending_payment',
      'settled',
      'rejected',
    ])
  })
})

describe('筛选角标与条件摘要', () => {
  it('角标统计结算状态、做单日期、交单状态，关键字不计（搜索框已可见）', () => {
    const defaults = createEmptyCommissionFilters()
    expect(countActiveFilters(defaults)).toBe(0)
    expect(countActiveFilters({ ...defaults, status: 'settled' })).toBe(1)
    expect(
      countActiveFilters({
        ...defaults,
        status: 'settled',
        createdStartDate: '2026-12-01',
        createdEndDate: '2026-12-18',
        submitted: 'submitted',
      })
    ).toBe(3)
    expect(countActiveFilters({ ...defaults, keyword: '张三' })).toBe(0)
  })

  it('摘要包含已选结算状态，多条件按固定顺序拼接', () => {
    expect(
      describeActiveConditions({
        keyword: ' 张三 ',
        status: 'settled',
        createdStartDate: '2026-12-01',
        createdEndDate: '2026-12-18',
        submitted: 'submitted',
      })
    ).toBe(
      '结算状态 已发放 · 做单日期 2026-12-01 至 2026-12-18 · 已交单 · 关键字「张三」'
    )
  })

  it('仅选中结算状态时摘要展示状态，无条件时为空串', () => {
    expect(
      describeActiveConditions({ ...createEmptyCommissionFilters(), status: 'pending_payment' })
    ).toBe('结算状态 待发放')
    expect(describeActiveConditions(createEmptyCommissionFilters())).toBe('')
  })
})

describe('导出口径文案', () => {
  it('标题完整展示结算状态、做单日期、交单状态与关键字', () => {
    expect(
      describeCommissionFilters({
        keyword: ' 张三 ',
        status: 'settled',
        createdStartDate: '2026-12-01',
        createdEndDate: '2026-12-18',
        submitted: 'submitted',
      })
    ).toBe(
      '结算状态：已发放 · 做单日期：2026-12-01 至 2026-12-18 · 交单状态：已交单 · 关键字：张三'
    )
  })

  it('无条件下标题展示「全部」口径', () => {
    expect(describeCommissionFilters(createEmptyCommissionFilters())).toBe(
      '结算状态：全部 · 做单日期：全部 · 交单状态：全部'
    )
  })

  it('文件名片段去掉文件系统敏感字符', () => {
    expect(sanitizeFilePart('2026-12-01 至 2026-12-18/全部')).toBe('2026-12-01_至_2026-12-18_全部')
  })
})
