import { describe, it, expect, vi } from 'vitest'
import {
  DB_TIME_ZONE,
  applySessionTimeZone,
  beijingCompactStamp,
  beijingDateKey,
  buildTimezoneDiagnostics,
  formatBeijingDateTime,
  type TimezoneRow,
} from '../timezone.js'

const BASE_ROW: TimezoneRow = {
  sessionTimeZone: '+08:00',
  globalTimeZone: 'SYSTEM',
  systemTimeZone: 'CST',
  dbNow: '2026-11-27 21:30:00',
  dbUtcNow: '2026-11-27 13:30:00',
  dbOffsetSeconds: 28800,
}

describe('timezone utils', () => {
  it('北京时间格式化固定按 UTC+8，跨零点/跨年不偏移', () => {
    expect(formatBeijingDateTime(new Date('2026-11-27T15:59:59.000Z'))).toBe('2026-11-27 23:59:59')
    expect(formatBeijingDateTime(new Date('2026-11-27T16:00:00.000Z'))).toBe('2026-11-28 00:00:00')
    expect(beijingDateKey(new Date('2026-11-27T15:59:59.000Z'))).toBe('2026-11-27')
    expect(beijingDateKey(new Date('2026-11-27T16:00:00.000Z'))).toBe('2026-11-28')
    expect(beijingCompactStamp(new Date('2026-12-31T16:30:00.000Z'))).toBe('20270101003000')
  })

  it('会话时区为 +08:00 时判定 ok，且 DB NOW() 与绝对时间对齐', () => {
    const now = new Date('2026-11-27T13:30:00.000Z')
    const diag = buildTimezoneDiagnostics(BASE_ROW, now)

    expect(diag.ok).toBe(true)
    expect(diag.sessionTimeZone).toBe('+08:00')
    expect(diag.dbOffsetSeconds).toBe(28800)
    expect(diag.dbNowVsServerSeconds).toBe(0)
    expect(diag.clockAligned).toBe(true)
  })

  it('会话时区仍是 SYSTEM 时判定不通过，并暴露 8 小时偏差', () => {
    const now = new Date('2026-11-27T13:30:00.000Z')
    const diag = buildTimezoneDiagnostics(
      {
        ...BASE_ROW,
        sessionTimeZone: 'SYSTEM',
        dbNow: '2026-11-27 13:30:00',
        dbUtcNow: '2026-11-27 13:30:00',
        dbOffsetSeconds: 0,
      },
      now
    )

    expect(diag.ok).toBe(false)
    expect(diag.dbNowVsServerSeconds).toBe(-28800)
    expect(diag.clockAligned).toBe(false)
  })

  it('按 +08:00 构造 SET 语句，失败时回调错误', () => {
    const success = vi.fn()
    const query = vi.fn((_sql: string, cb: (error: Error | null) => void) => {
      cb(null)
      return undefined
    })
    applySessionTimeZone({ query }, success)
    expect(query).toHaveBeenCalledWith(`SET SESSION time_zone = '${DB_TIME_ZONE}'`, expect.any(Function))
    expect(success).not.toHaveBeenCalled()

    const failure = vi.fn()
    const error = new Error('denied')
    const failingQuery = vi.fn((_sql: string, cb: (error: Error | null) => void) => {
      cb(error)
      return undefined
    })
    applySessionTimeZone({ query: failingQuery }, failure)
    expect(failure).toHaveBeenCalledWith(error)
  })
})
