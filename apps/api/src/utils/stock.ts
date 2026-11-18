/**
 * 库存语义（唯一事实来源）
 *
 * - `-1`（以及历史遗留的 NULL / 空值）表示「不限量」，下单不扣减库存；
 * - `0` 表示「已售罄」，必须拒绝下单；
 * - 正整数表示剩余可售数量。
 *
 * 改造前 `0` 同时承担「不限量」与「售罄」两种含义，导致最后一件售出后商品
 * 被当成不限量继续售卖、驳回也不回补。这里把两种语义彻底分开。
 */

/** 不限量哨兵值 */
export const UNLIMITED_STOCK = -1

/** 是否不限量（NULL/空值按不限量兼容历史数据） */
export function isUnlimitedStock(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === '') return true
  const value = Number(raw)
  return !Number.isFinite(value) || value < 0
}

/**
 * 归一化库存入参：空值 → -1（不限量）；非法（非整数、小于 -1）返回 null 由调用方报错
 */
export function normalizeStockInput(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return UNLIMITED_STOCK
  const value = Number(raw)
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < UNLIMITED_STOCK) return null
  return value
}

/** 数据层行值 → 领域库存值：NULL/invalid 统一为不限量，保留 0 表示售罄 */
export function stockFromRow(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return UNLIMITED_STOCK
  const value = Number(raw)
  return Number.isFinite(value) ? value : UNLIMITED_STOCK
}
