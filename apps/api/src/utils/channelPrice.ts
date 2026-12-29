import { toCents } from './moneyDualWrite.js'

/**
 * 渠道价 / 放单价 双价口径（整数分）。
 *
 * - 渠道价：渠道经理与平台结算的单价（价格表原始单价）；
 * - 放单价：用户端展示价，同时是佣金基数（commission_snapshots.productPriceCents）；
 * - 差价：渠道价 − 放单价，归平台。差价在「写入产品」时由配置 CHANNEL_PRICE_DIFF 决定，
 *   订单与佣金快照各自固化两个价，之后改配置不会回溯影响历史单据。
 *
 * 兜底口径（历史数据不补价）：
 * 迁移前写入的产品/订单没有渠道价，读取端一律按 `resolveChannelPriceCents` 回退到
 * 放单价，即差价 0。这样「只对新写入生效」是硬约束，不会因为结算时反推而给存量产品
 * 凭空加 2 元。
 */

export interface PricePairCents {
  channelPriceCents: number
  priceCents: number
}

export type PricePairResult =
  | { ok: true; value: PricePairCents }
  | { ok: false; reason: 'INVALID_CHANNEL_PRICE' | 'INVALID_PRICE' | 'NEGATIVE_PRICE' }

function isPriceCents(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** 由渠道价推导放单价：放单价 = 渠道价 − 差价；扣减后为负则整体拒绝 */
export function pairFromChannelPriceCents(
  channelPriceCents: number,
  diffCents: number
): PricePairResult {
  if (!isPriceCents(channelPriceCents)) return { ok: false, reason: 'INVALID_CHANNEL_PRICE' }
  const diff = isPriceCents(diffCents) ? diffCents : 0
  const priceCents = channelPriceCents - diff
  if (priceCents < 0) return { ok: false, reason: 'NEGATIVE_PRICE' }
  return { ok: true, value: { channelPriceCents, priceCents } }
}

/** 由放单价推导渠道价：渠道价 = 放单价 + 差价（兼容未改造的旧调用方） */
export function pairFromPriceCents(priceCents: number, diffCents: number): PricePairResult {
  if (!isPriceCents(priceCents)) return { ok: false, reason: 'INVALID_PRICE' }
  const diff = isPriceCents(diffCents) ? diffCents : 0
  const channelPriceCents = priceCents + diff
  if (!Number.isSafeInteger(channelPriceCents)) return { ok: false, reason: 'INVALID_CHANNEL_PRICE' }
  return { ok: true, value: { channelPriceCents, priceCents } }
}

/**
 * 读取端兜底：渠道价缺失/非法时按放单价结算（历史数据差价 0）。
 * 渠道价低于放单价属于脏数据，同样回退到放单价，避免出现负差价把应收做低。
 */
export function resolveChannelPriceCents(channelPriceCents: unknown, priceCents: number): number {
  const fallback = isPriceCents(priceCents) ? priceCents : 0
  if (channelPriceCents === null || channelPriceCents === undefined || channelPriceCents === '') {
    return fallback
  }
  const parsed = Number(channelPriceCents)
  if (!Number.isFinite(parsed)) return fallback
  const cents = Math.round(parsed)
  if (!isPriceCents(cents) || cents < fallback) return fallback
  return cents
}

/** 差价（分）：渠道价 − 放单价，读取端兜底后恒 >= 0 */
export function channelPriceDiffOf(channelPriceCents: number, priceCents: number): number {
  return Math.max(0, Math.round(channelPriceCents) - Math.round(priceCents))
}

/**
 * 对外展示用：把「元」金额换算成分，非法返回 null。
 * 产品写接口收到的是元（最多两位小数），统一在这里换算，避免各处重复 Math.round。
 */
export function priceYuanToCents(value: unknown): number | null {
  return toCents(value)
}
