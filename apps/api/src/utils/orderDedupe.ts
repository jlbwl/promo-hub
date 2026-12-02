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

/** 复合码订单同键防重复的时间桶长度（秒），与 180 秒窗口语义保持一致 */
export const COMPOUND_DEDUPE_WINDOW_SECONDS = 180

export interface CompoundOrderDedupeInput {
  userId: string
  productId: string
  optionLabel?: string | null
  /** 客户端 Idempotency-Key：有值时优先使用，持久化后重启也不失效 */
  idempotencyKey?: string | null
  /** 仅测试注入，缺省取 Date.now() */
  now?: number
  windowSeconds?: number
}

/**
 * 复合码订单落库幂等键：
 * - 有客户端幂等键：用户 + 产品 + 幂等键；
 * - 无幂等键：用户 + 产品 + 选项 + 180 秒时间桶（桶边界可能放过多一次点击，属可接受权衡）。
 */
export function buildCompoundOrderDedupeKey(input: CompoundOrderDedupeInput): string {
  const parts = ['compound', normalizeText(input.userId), normalizeText(input.productId)]
  const idempotencyKey = normalizeText(input.idempotencyKey)
  if (idempotencyKey) {
    parts.push('idem', idempotencyKey)
  } else {
    const windowSeconds = input.windowSeconds ?? COMPOUND_DEDUPE_WINDOW_SECONDS
    const bucket = Math.floor((input.now ?? Date.now()) / (windowSeconds * 1000))
    parts.push('opt', normalizeText(input.optionLabel), 'bucket', String(bucket))
  }
  return createHash('sha256').update(parts.join('\u0001')).digest('hex')
}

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
