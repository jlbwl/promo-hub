import { describe, expect, it } from 'vitest'
import {
  NODE2_STATUS_LABELS,
  RELATION_STATUS_LABELS,
  WALLET_RECORD_TYPE_LABELS,
  WITHDRAW_STATUS_LABELS,
  formatBatchDays,
  formatRate,
  parseYuanToCents,
} from '../types'

describe('金额解析', () => {
  it('接受整数与两位小数', () => {
    expect(parseYuanToCents('100')).toBe(10000)
    expect(parseYuanToCents(' 12.34 ')).toBe(1234)
    expect(parseYuanToCents('0.01')).toBe(1)
  })

  it('拒绝空值、超过两位小数、负数与 0', () => {
    expect(parseYuanToCents('')).toBeNull()
    expect(parseYuanToCents('1.234')).toBeNull()
    expect(parseYuanToCents('-5')).toBeNull()
    expect(parseYuanToCents('0')).toBeNull()
    expect(parseYuanToCents('abc')).toBeNull()
  })
})

describe('费率展示', () => {
  it('按 bps 换算并去掉多余的 0', () => {
    expect(formatRate(300)).toBe('3%')
    expect(formatRate(250)).toBe('2.5%')
    expect(formatRate(0)).toBe('0%')
  })
})

describe('打款批次日', () => {
  it('把逗号分隔的批次日展开为可读文案', () => {
    expect(formatBatchDays('10,25')).toBe('10 日、25 日')
    expect(formatBatchDays('25, 10, 10')).toBe('10 日、25 日')
    expect(formatBatchDays('1')).toBe('1 日')
  })

  it('丢弃非法值，全非法时返回空串', () => {
    expect(formatBatchDays('0,32,abc,15')).toBe('15 日')
    expect(formatBatchDays('')).toBe('')
    expect(formatBatchDays('abc')).toBe('')
  })
})

describe('状态文案', () => {
  it('覆盖后端返回的枚举值', () => {
    expect(WALLET_RECORD_TYPE_LABELS.invite_node1).toBeTruthy()
    expect(RELATION_STATUS_LABELS.pending_verify).toBeTruthy()
    expect(NODE2_STATUS_LABELS.waiting).toBeTruthy()
    expect(WITHDRAW_STATUS_LABELS.applied).toBeTruthy()
  })
})