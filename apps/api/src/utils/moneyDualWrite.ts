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

/**
 * 金额入参（元）→ 整数分：**严格版**，格式非法一律返回 null，不做任何静默四舍五入。
 *
 * 与上面的 `toCents` 分工（全仓只此两份，别处不要再复制）：
 * - `toCents`：库内镜像列归一化（历史值可能是字符串/浮点，按四舍五入落到整数分）；
 * - `strictYuanToCents`：结算/佣金等「金额入参」解析，负数、3 位小数、非数字一律拒绝，
 *   由调用方转成 400，绝不允许把 12.345 悄悄记成 1235 分。
 */
export function strictYuanToCents(value: unknown): number | null {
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
