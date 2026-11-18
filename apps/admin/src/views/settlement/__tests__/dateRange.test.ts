/**
 * 结算日期筛选的工具函数测试：
 * 只选一端时保留位置（start 为下界、end 为上界），避免区间反转。
 */
import { describe, expect, it } from 'vitest'
import { dateRangeQuery, formatDateValue, isDateRangeReversed, toDateRange } from '../utils'

describe('toDateRange', () => {
  it('只选结束日期时，结束日期保持在下标 1', () => {
    expect(toDateRange('', '2026-11-10')).toEqual(['', '2026-11-10'])
  })

  it('只选开始日期时，开始日期保持在下标 0', () => {
    expect(toDateRange('2026-11-01', '')).toEqual(['2026-11-01', ''])
  })

  it('两端都选时原样保留', () => {
    expect(toDateRange('2026-11-01', '2026-11-10')).toEqual(['2026-11-01', '2026-11-10'])
  })

  it('两端都不选时返回 null', () => {
    expect(toDateRange('', '')).toBeNull()
  })
})

describe('dateRangeQuery', () => {
  it('只选结束日期时只下发 endDate', () => {
    expect(dateRangeQuery(['', '2026-11-10'])).toEqual({ startDate: undefined, endDate: '2026-11-10' })
  })

  it('只选开始日期时只下发 startDate', () => {
    expect(dateRangeQuery(['2026-11-01', ''])).toEqual({ startDate: '2026-11-01', endDate: undefined })
  })

  it('两端都选时同时下发', () => {
    expect(dateRangeQuery(['2026-11-01', '2026-11-10'])).toEqual({
      startDate: '2026-11-01',
      endDate: '2026-11-10',
    })
  })

  it('区间为空时不下发任何日期参数', () => {
    expect(dateRangeQuery(null)).toEqual({ startDate: undefined, endDate: undefined })
    expect(dateRangeQuery(undefined)).toEqual({ startDate: undefined, endDate: undefined })
  })
})

describe('isDateRangeReversed', () => {
  it('只在两端都选且开始晚于结束时为 true', () => {
    expect(isDateRangeReversed('2026-11-10', '2026-11-01')).toBe(true)
    expect(isDateRangeReversed('2026-11-01', '2026-11-10')).toBe(false)
    expect(isDateRangeReversed('2026-11-01', '')).toBe(false)
    expect(isDateRangeReversed('', '2026-11-01')).toBe(false)
  })
})

describe('formatDateValue', () => {
  it('按本地时区输出 YYYY-MM-DD', () => {
    expect(formatDateValue(new Date(2026, 10, 1))).toBe('2026-11-01')
    expect(formatDateValue(new Date(2026, 0, 9))).toBe('2026-01-09')
  })
})
