import { randomUUID } from 'node:crypto'

/**
 * 佣金快照：下单时固化佣金计算依据，后续产品改价/改比例不影响历史订单。
 *
 * 金额统一用整数分：比例按「基点」参与整数运算，避免 0.1 + 0.2 这类浮点误差。
 * 预付 + 尾款 = 订单总额，取整差额全部落到尾款，保证金额守恒。
 */

export const COMMISSION_SNAPSHOT_SCHEMA_VERSION = 1

/** 新写入产品的预付比例上限；存量 >85 的历史产品按 R1 保持原值 */
export const PREPAY_RATIO_CAP = 85

export type PrepayRatioParseResult =
  | { ok: true; value: number | null }
  | { ok: false; message: string }

/**
 * 解析预付比例：
 * - null / undefined / 空白字符串 = 未配置，返回 null（不预付）；
 * - 0-100 且最多两位小数的数字合法，0 原样保留（明确不预付）；
 * - 其余返回错误文案。
 */
export function parsePrepayRatio(raw: unknown): PrepayRatioParseResult {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null }
  }
  if (typeof raw === 'string' && raw.trim() === '') {
    return { ok: true, value: null }
  }

  const ratio = Number(raw)
  if (!Number.isFinite(ratio)) {
    return { ok: false, message: '预付比例必须是数字' }
  }
  if (ratio < 0 || ratio > 100) {
    return { ok: false, message: '预付比例需在 0-100 之间' }
  }
  if (Math.abs(ratio * 100 - Math.round(ratio * 100)) > 1e-6) {
    return { ok: false, message: '预付比例最多保留两位小数' }
  }

  return { ok: true, value: ratio }
}

/** 金额（元）转整数分；格式非法返回 null */
export function yuanToCents(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null
    const cents = Math.round(value * 100)
    if (!Number.isSafeInteger(cents)) return null
    if (Math.abs(value * 100 - cents) > 1e-6) return null
    return cents
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null
    const [whole, fraction = ''] = trimmed.split('.')
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
    return Number.isSafeInteger(cents) ? cents : null
  }
  return null
}

export interface CommissionSnapshotInput {
  orderId: string
  productId: string
  productName: string
  priceCents: number
  /** 渠道价（分）：经理→平台结算基数；缺失/小于放单价时按放单价兜底（历史不补价） */
  channelPriceCents?: number | null
  prepayRatio: number | null
}

export interface CommissionSnapshotDraft {
  id: string
  orderId: string
  productId: string
  productNameSnapshot: string
  productPriceCents: number
  /** 渠道价（分）：只作结算依据，不参与佣金拆分 */
  channelPriceCents: number
  prepayRatio: number | null
  prepayAmountCents: number
  tailAmountCents: number
  calcFactors: Record<string, unknown>
  /** v2 起写入；v1 快照保持缺省，由数据层按旧口径落库 */
  basePrepayRatio?: number | null
  levelBonusPoints?: number
  specialBonusPoints?: number
  levelCodeSnapshot?: string
  prepayFrozenSnapshot?: boolean
}

function assertSnapshotBase(input: CommissionSnapshotInput): {
  priceCents: number
  baseRatio: number | null
} {
  if (!input.orderId) {
    throw new Error('佣金快照缺少订单号')
  }
  const priceCents = input.priceCents
  if (!Number.isSafeInteger(priceCents) || priceCents < 0) {
    throw new Error('订单金额非法，无法生成佣金快照')
  }
  const parsed = parsePrepayRatio(input.prepayRatio)
  if (!parsed.ok) {
    throw new Error(parsed.message)
  }
  return { priceCents, baseRatio: parsed.value }
}

function splitPrepayAmount(priceCents: number, ratio: number | null): {
  ratioBps: number
  prepayAmountCents: number
  tailAmountCents: number
} {
  const ratioBps = ratio === null ? 0 : Math.round(ratio * 100)
  const prepayAmountCents =
    ratioBps === 0
      ? 0
      : Math.min(priceCents, Math.round((priceCents * ratioBps) / 10000))
  return { ratioBps, prepayAmountCents, tailAmountCents: priceCents - prepayAmountCents }
}

/**
 * 构造佣金快照。
 * @throws Error 订单号缺失、金额不是安全非负整数、比例非法时抛出，由下单事务回滚。
 */
export function buildCommissionSnapshot(input: CommissionSnapshotInput): CommissionSnapshotDraft {
  const { priceCents, baseRatio: prepayRatio } = assertSnapshotBase(input)
  const { ratioBps, prepayAmountCents, tailAmountCents } = splitPrepayAmount(priceCents, prepayRatio)
  // 渠道价只影响应收（经理→平台），不参与预付/尾款拆分；
  // 缺失或低于放单价时按放单价兜底，保证「差价 >= 0」且历史订单不补价
  const channelPriceCents =
    input.channelPriceCents !== null &&
    input.channelPriceCents !== undefined &&
    Number.isSafeInteger(input.channelPriceCents) &&
    input.channelPriceCents >= priceCents
      ? input.channelPriceCents
      : priceCents

  return {
    id: `csnap_${randomUUID().replace(/-/g, '')}`,
    orderId: input.orderId,
    productId: input.productId,
    productNameSnapshot: (input.productName || '').slice(0, 500),
    productPriceCents: priceCents,
    channelPriceCents,
    prepayRatio,
    prepayAmountCents,
    tailAmountCents,
    calcFactors: {
      schemaVersion: COMMISSION_SNAPSHOT_SCHEMA_VERSION,
      source: 'order_create',
      currency: 'CNY',
      unit: 'cent',
      ratioSource: 'products.prepayRatio',
      prepayRatio,
      ratioBps,
      rounding: 'round_half_up',
      priceYuan: priceCents / 100,
      channelPriceYuan: channelPriceCents / 100,
    },
  }
}
