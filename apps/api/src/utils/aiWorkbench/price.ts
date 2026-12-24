/**
 * 价格表单价扣减（纯函数，整数分运算）
 *
 * 价格表 OCR 单价最多两位小数，统一换算为「分」再做减法，
 * 避免 0.1 + 0.2 这类浮点误差；扣减后允许 <= 0，由决策层转人工拦截。
 */

export interface PriceDeductionResult {
  /** 原始单价（分） */
  rawCents: number
  /** 扣减后单价（分），可能 <= 0 */
  cents: number
  /** 扣减后单价（元） */
  value: number
}

/** 元 → 分（四舍五入吸收浮点误差） */
export function toPriceCents(yuan: number): number {
  return Math.round(yuan * 100)
}

/** 扣减金额（分）→ 文案用元（去掉无意义的尾随 0） */
export function formatPriceYuan(cents: number): string {
  return `${Math.round(cents) / 100}`
}

/** 原始单价 − 扣减金额，返回分与元两种表示 */
export function applyPriceDeduction(rawPriceYuan: number, deductionCents: number): PriceDeductionResult {
  const rawCents = toPriceCents(rawPriceYuan)
  const cents = rawCents - Math.round(deductionCents)
  return { rawCents, cents, value: cents / 100 }
}
