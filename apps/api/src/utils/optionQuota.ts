/**
 * 选项限量（ProductOption.limit）口径
 *
 * - 空值 / 历史自由文本：视为不限量（非负整数才产生约束）；
 * - 非负整数：该选项总计可做单量；
 * - 占用额度：待审核、已通过、待发放、已结算；
 * - 驳回、软删除、合并单不占用额度（驳回/删除后自然释放）。
 */

/** 占用选项额度的订单状态 */
export const OPTION_QUOTA_OCCUPYING_STATUSES = [
  'pending',
  'approved',
  'pending_payment',
  'settled',
] as const

const QUOTA_STATUS_SET = new Set<string>(OPTION_QUOTA_OCCUPYING_STATUSES)

export function isOptionQuotaOccupyingStatus(status: unknown): boolean {
  return typeof status === 'string' && QUOTA_STATUS_SET.has(status)
}

/**
 * 解析限量值：空值/非法值返回 undefined（不限量），非负整数返回数值。
 * 非法值不阻断存量产品下单，避免历史自由文本（如「限量100」）误伤。
 */
export function parseOptionLimit(raw: unknown): number | undefined {
  if (raw === undefined || raw === null) return undefined
  const text = String(raw).trim()
  if (!text || !/^\d+$/.test(text)) return undefined
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : undefined
}

/**
 * 写入侧归一化：空值返回空串；非负整数返回规范化字符串；其余返回 null 由调用方拒绝。
 */
export function normalizeOptionLimitInput(raw: unknown): string | null {
  if (raw === undefined || raw === null) return ''
  const text = String(raw).trim()
  if (!text) return ''
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? String(value) : null
}
