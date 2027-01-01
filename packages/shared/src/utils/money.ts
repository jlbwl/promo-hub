/**
 * 金额格式化（单位在函数名中显式声明，避免“元/分”混用）。
 */

/** 以「元」为单位的金额，输出固定两位小数（不含货币符号） */
export function formatYuan(amount: number | null | undefined): string {
  return (Number(amount) || 0).toFixed(2)
}

/** 以「分」为单位的金额，换算成元后输出固定两位小数 */
export function formatCentsAsYuan(cents: number | null | undefined, withSymbol = true): string {
  return `${withSymbol ? '¥' : ''}${((Number(cents) || 0) / 100).toFixed(2)}`
}

/** 以「元」为单位的金额，带 ¥ 与千分位（zh-CN 货币格式） */
export function formatYuanWithSymbol(amount: number | null | undefined): string {
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: 'CNY',
  }).format(Number(amount) || 0)
}
