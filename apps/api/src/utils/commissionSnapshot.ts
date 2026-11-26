import { randomUUID } from 'node:crypto'

/**
 * 佣金快照：下单时固化佣金计算依据，后续产品改价/改比例不影响历史订单。
 *
 * 金额统一用整数分：比例按「基点」参与整数运算，避免 0.1 + 0.2 这类浮点误差。
 * 预付 + 尾款 = 订单总额，取整差额全部落到尾款，保证金额守恒。
 */

export const COMMISSION_SNAPSHOT_SCHEMA_VERSION = 1
export const COMMISSION_SNAPSHOT_SCHEMA_VERSION_V2 = 2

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
  prepayRatio: number | null
}

export interface CommissionSnapshotDraft {
  id: string
  orderId: string
  productId: string
  productNameSnapshot: string
  productPriceCents: number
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

export interface PrepayLevelContext {
  levelCode: string
  prepayBonusPoints: number
  prepayFrozen: boolean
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

  return {
    id: `csnap_${randomUUID().replace(/-/g, '')}`,
    orderId: input.orderId,
    productId: input.productId,
    productNameSnapshot: (input.productName || '').slice(0, 500),
    productPriceCents: priceCents,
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
    },
  }
}

/**
 * 快照 v2：基础比例 + 用户等级加点，封顶 85%。
 *
 * - 基础比例为空或 0：不预付，等级加点一律不生效（D4）；
 * - 存量基础比例 >85：按 R1 保持原值，不加成、不下调；
 * - 预付冻结：加点按 0 计，仍保留基础比例；
 * - 一期特批恒为 0，仅写入快照供审计。
 */
export function buildCommissionSnapshotV2(
  input: CommissionSnapshotInput & { level: PrepayLevelContext }
): CommissionSnapshotDraft {
  const { priceCents, baseRatio } = assertSnapshotBase(input)
  const base = baseRatio
  const level = input.level
  if (!level) {
    throw new Error('佣金快照缺少用户等级信息')
  }

  const levelCode = String(level.levelCode || 'bronze').slice(0, 32)
  const configuredBonus = Math.max(0, Math.trunc(Number(level.prepayBonusPoints) || 0))
  const prepayFrozen = Boolean(level.prepayFrozen)
  const hasPrepayBase = base !== null && base > 0
  const legacyAboveCap = base !== null && base > PREPAY_RATIO_CAP
  const bonusEligible = hasPrepayBase && !prepayFrozen && !legacyAboveCap
  const levelBonusApplied = bonusEligible
    ? Math.min(configuredBonus, Math.max(PREPAY_RATIO_CAP - (base as number), 0))
    : 0
  const capApplied =
    bonusEligible && (base as number) + configuredBonus > PREPAY_RATIO_CAP

  const finalRatio = base === null
    ? null
    : legacyAboveCap
      ? base
      : Math.round((base + levelBonusApplied) * 100) / 100
  const { ratioBps, prepayAmountCents, tailAmountCents } = splitPrepayAmount(priceCents, finalRatio)

  return {
    id: `csnap_${randomUUID().replace(/-/g, '')}`,
    orderId: input.orderId,
    productId: input.productId,
    productNameSnapshot: (input.productName || '').slice(0, 500),
    productPriceCents: priceCents,
    prepayRatio: finalRatio,
    prepayAmountCents,
    tailAmountCents,
    basePrepayRatio: base,
    levelBonusPoints: levelBonusApplied,
    specialBonusPoints: 0,
    levelCodeSnapshot: levelCode,
    prepayFrozenSnapshot: prepayFrozen,
    calcFactors: {
      schemaVersion: COMMISSION_SNAPSHOT_SCHEMA_VERSION_V2,
      source: 'order_create',
      currency: 'CNY',
      unit: 'cent',
      ratioSource: 'products.prepayRatio+user_level.prepayBonusPoints',
      prepayRatio: finalRatio,
      ratioBps,
      basePrepayRatio: base,
      levelCode,
      levelBonusConfiguredPoints: configuredBonus,
      levelBonusAppliedPoints: levelBonusApplied,
      specialBonusPoints: 0,
      prepayFrozenSnapshot: prepayFrozen,
      prepayCapPercent: PREPAY_RATIO_CAP,
      capApplied,
      legacyAboveCap,
      rounding: 'round_half_up',
      priceYuan: priceCents / 100,
    },
  }
}
