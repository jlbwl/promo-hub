/**
 * 金额双写工具：元/分互转与「读分优先」。
 *
 * 双写约定：
 * - 老表（products / cart / orders / commissions）以元为主，新增 *Cents 镜像列；
 * - 结算域以分主，新增可空元镜像列；
 * - 历史行新列为 NULL，读取时以分为准、分缺失则回退元，保证历史金额不丢。
 */

/** 元 → 分（整数）。null/空串/非法返回 null。 */
export function toCents(yuan: unknown): number | null {
  if (yuan === null || yuan === undefined || yuan === '') return null
  const value = Number(yuan)
  if (!Number.isFinite(value)) return null
  return Math.round(value * 100)
}

/** 分 → 元（两位小数）。null/空串/非法返回 null。 */
export function toYuan(cents: unknown): number | null {
  if (cents === null || cents === undefined || cents === '') return null
  const value = Number(cents)
  if (!Number.isFinite(value)) return null
  return Math.round(value) / 100
}

/** 读取：优先分（分 → 元），分缺失时回退元；都非法时返回 fallback。 */
export function readYuan(cents: unknown, yuan: unknown, fallback = 0): number {
  if (cents !== null && cents !== undefined && cents !== '') {
    const value = Number(cents)
    if (Number.isFinite(value)) return value / 100
  }
  if (yuan === null || yuan === undefined || yuan === '') return fallback
  const value = Number(yuan)
  return Number.isFinite(value) ? value : fallback
}
