/** 北京时间日期键（YYYY-MM-DD），用作每日任务 runKey */
export function beijingDateKey(date: Date = new Date()): string {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/** 北京时间 ISO 周键（YYYY-Www），用作每周任务 runKey */
export function isoWeekKey(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000)
  const utc = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()))
  const day = utc.getUTCDay() || 7
  utc.setUTCDate(utc.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

const DEFAULT_WITHDRAW_BATCH_DAYS = [10, 25]

/** 解析提现批次日配置（逗号分隔的 1~31），非法或为空时回退 10/25 */
export function parseWithdrawBatchDays(raw: string | null | undefined): number[] {
  const days = String(raw ?? '')
    .split(',')
    .map((item) => Number.parseInt(item.trim(), 10))
    .filter((day) => Number.isInteger(day) && day >= 1 && day <= 31)
  const unique = Array.from(new Set(days)).sort((a, b) => a - b)
  return unique.length > 0 ? unique : [...DEFAULT_WITHDRAW_BATCH_DAYS]
}

export function isWithdrawBatchDayKey(dateKey: string, days: number[]): boolean {
  const day = Number.parseInt(dateKey.slice(8, 10), 10)
  return days.includes(day)
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/**
 * 下个提现批次日（北京时间，严格晚于当日）。
 * 分成/节点 2 的 settleDate 统一取该日期，日结任务据此把 pending 转入 available。
 */
export function nextWithdrawBatchDateKey(
  rawDays: string | null | undefined,
  now: Date = new Date()
): string {
  const days = parseWithdrawBatchDays(rawDays)
  const todayKey = beijingDateKey(now)
  const year = Number.parseInt(todayKey.slice(0, 4), 10)
  const month = Number.parseInt(todayKey.slice(5, 7), 10)
  const today = Number.parseInt(todayKey.slice(8, 10), 10)

  const laterThisMonth = days.find((day) => day > today)
  if (laterThisMonth !== undefined) {
    const day = Math.min(laterThisMonth, daysInMonth(year, month))
    return `${year}-${pad2(month)}-${pad2(day)}`
  }

  const nextYear = month === 12 ? year + 1 : year
  const nextMonth = month === 12 ? 1 : month + 1
  const day = Math.min(days[0], daysInMonth(nextYear, nextMonth))
  return `${nextYear}-${pad2(nextMonth)}-${pad2(day)}`
}