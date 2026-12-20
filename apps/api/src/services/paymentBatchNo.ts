/**
 * 预付款打款批次号生成（PAY...）。
 *
 * 预付款没有结算批次（ST...），批次号用于用户端「结算中心」与角标按批次聚合。
 * 生成规则必须可复现、幂等、不可随机：
 * - batch（每日收单批量打款）：日期 + 操作人 + 渠道经理 + 团队；
 * - single（单笔 mark-paid）：日期 + 操作人；
 * - team（团队尾款结算单打款）：日期 + 团队结算单 ID。
 * 同一输入始终得到同一批次号，重复请求/重试不会产生新批次。
 */
import { createHash } from 'node:crypto'

export type PrepayBatchMode = 'batch' | 'single' | 'team'

export interface PrepayBatchInput {
  /** 打款日期：Date 或 YYYY-MM-DD / YYYY-MM-DD HH:mm:ss */
  paidAt: Date | string
  mode: PrepayBatchMode
  operatorId: string
  /** mode=batch 时使用 */
  managerId?: string
  teamName?: string
  /** mode=team 时使用 */
  teamSettlementId?: string
}

function toDateKey(value: Date | string): string {
  if (typeof value === 'string') {
    // 带时区的 ISO（如 UTC '...Z'）必须先按瞬时换算北京时间，
    // 否则凌晨 0-8 点打款会被算到前一天，批次日期与「同一打款日」不符。
    if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(value)) {
      const instant = new Date(value)
      if (!Number.isNaN(instant.getTime())) return toBeijingDateKey(instant)
    }
    // 纯日期 / 北京墙钟时间字符串：日期部分即北京日期，直接截取
    const matched = value.match(/^(\d{4})-(\d{2})-(\d{2})/)
    if (matched) return `${matched[1]}${matched[2]}${matched[3]}`
  }
  const date = value instanceof Date ? value : new Date()
  return toBeijingDateKey(date)
}

function toBeijingDateKey(date: Date): string {
  // 统一按北京时间取日期，避免服务器时区差异导致同一天被拆成两个批次
  const beijing = new Date(date.getTime() + 8 * 60 * 60 * 1000)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${beijing.getUTCFullYear()}${pad(beijing.getUTCMonth() + 1)}${pad(beijing.getUTCDate())}`
}

function hashKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 6).toUpperCase()
}

/** 生成预付款批次号：PAY{YYYYMMDD}-{B|S|T}{hash6} */
export function buildPrepayBatchNo(input: PrepayBatchInput): string {
  const dateKey = toDateKey(input.paidAt)
  const operatorId = input.operatorId || ''
  if (input.mode === 'batch') {
    const key = `batch|${dateKey}|${operatorId}|${input.managerId || 'all'}|${input.teamName || ''}`
    return `PAY${dateKey}-B${hashKey(key)}`
  }
  if (input.mode === 'team') {
    const key = `team|${dateKey}|${operatorId}|${input.teamSettlementId || ''}`
    return `PAY${dateKey}-T${hashKey(key)}`
  }
  const key = `single|${dateKey}|${operatorId}`
  return `PAY${dateKey}-S${hashKey(key)}`
}
