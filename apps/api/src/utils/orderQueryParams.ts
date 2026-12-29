/**
 * 订单查询参数解析（列表与导出共用）
 *
 * 列表（GET /orders）与导出（GET /admin/orders/export）必须按同一套规则收敛参数，
 * 否则会出现「列表看到的」和「导出出来的」不是同一批数据。
 */

/** 订单可筛选状态白名单：支持逗号分隔传入多个 */
export const ORDER_FILTER_STATUSES = ['pending', 'approved', 'rejected', 'pending_payment', 'settled']

/** 订单关键词最大长度：与操作日志等列表同一口径，避免超长 LIKE 拖慢查询 */
export const ORDER_KEYWORD_MAX_LENGTH = 50

/** 解析 YYYY-MM-DD 查询参数：非法或不存在（如 02-30）返回 undefined */
export function parseYmdQuery(value: unknown): string | undefined {
  const text = String(value ?? '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined
  const parsed = new Date(`${text}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) return undefined
  return text
}

/**
 * 解析关键词查询参数：
 * - 只接受字符串（数组/对象等形态一律忽略，避免 LIKE 参数被污染）；
 * - 去首尾空白并截断到上限；
 * - 空串等价未传，不追加查询条件。
 * LIKE 通配符转义与 ESCAPE 子句由数据层统一处理。
 */
export function parseKeywordQuery(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const keyword = value.trim().slice(0, ORDER_KEYWORD_MAX_LENGTH)
  return keyword || undefined
}

/** 解析状态筛选：按白名单收敛、去重后用逗号拼接，空值返回 undefined */
export function parseOrderStatusQuery(value: unknown): string | undefined {
  const raw = (typeof value === 'string' ? value : '').split(',').map((item) => item.trim()).filter(Boolean)
  return [...new Set(raw.filter((item) => ORDER_FILTER_STATUSES.includes(item)))].join(',') || undefined
}
