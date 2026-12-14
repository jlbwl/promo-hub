import { createHash } from 'node:crypto'

export interface OrderDedupeInput {
  productName?: string | null
  optionLabel?: string | null
  userName?: string | null
  userPhone?: string | null
}

// 文本类要素只忽略首尾空白，内部字符与大小写按原值比较
const normalizeText = (value?: string | null): string => (value || '').trim()

// 手机号统一去掉空白与连字符（下单已有 /^1[3-9]\d{9}$/ 校验）
const normalizePhone = (value?: string | null): string => (value || '').replace(/[\s-]/g, '')

/**
 * 待审核重复单判定键：产品标题 + 产品选项 + 用户姓名 + 用户手机号
 * 四项规范化后用 \u0001 拼接并取 SHA-256，作为 orders.dedupeKey（唯一索引，仅待审核主记录持有）
 */
export function buildOrderDedupeKey(input: OrderDedupeInput): string {
  const parts = [
    normalizeText(input.productName),
    normalizeText(input.optionLabel),
    normalizeText(input.userName),
    normalizePhone(input.userPhone),
  ]
  return createHash('sha256').update(parts.join('\u0001')).digest('hex')
}

/** 复合码订单同账号 + 同产品 + 同选项 + 同客户的防重复窗口（秒） */
export const COMPOUND_DEDUPE_WINDOW_SECONDS = 180

/**
 * 仅供调试/排查：返回规范化后的四要素（不参与落库比较）
 */
export function normalizeOrderDedupeFields(input: OrderDedupeInput): [string, string, string, string] {
  return [
    normalizeText(input.productName),
    normalizeText(input.optionLabel),
    normalizeText(input.userName),
    normalizePhone(input.userPhone),
  ]
}
