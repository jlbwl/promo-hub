import { describe, it, expect } from 'vitest'
import { formatCentsAsYuan, formatYuan, formatYuanWithSymbol } from '../money'
import { centsToYuanInput, formatCents, formatCentsWithSymbol, formatMoney } from '../helpers'

describe('money', () => {
  it('formatYuan 输出元与两位小数', () => {
    expect(formatYuan(12.3)).toBe('12.30')
    expect(formatYuan(null)).toBe('0.00')
  })

  it('formatCentsAsYuan 按需带 ¥ 前缀', () => {
    expect(formatCentsAsYuan(12345)).toBe('¥123.45')
    expect(formatCentsAsYuan(12345, false)).toBe('123.45')
    expect(formatCentsAsYuan(undefined)).toBe('¥0.00')
  })

  it('formatYuanWithSymbol 带千分位与货币符号', () => {
    expect(formatYuanWithSymbol(1234.56)).toBe('¥1,234.56')
    expect(formatYuanWithSymbol(-100)).toBe('-¥100.00')
  })
})

describe('helpers 金额导出名与 money 同源', () => {
  it('formatCents / formatCentsWithSymbol / centsToYuanInput 复用 money 实现', () => {
    expect(formatCents(12345)).toBe(formatCentsAsYuan(12345, false))
    expect(formatCentsWithSymbol(12345)).toBe(formatCentsAsYuan(12345, true))
    expect(centsToYuanInput(12345)).toBe('123.45')
  })

  it('formatMoney 复用 money 的元格式化', () => {
    expect(formatMoney(1234.56)).toBe(formatYuanWithSymbol(1234.56))
  })
})
