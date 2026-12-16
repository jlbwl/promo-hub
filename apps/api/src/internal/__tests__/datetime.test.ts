import { describe, expect, it } from 'vitest'
import { toMysqlDateTime } from '../services/leads.js'

/**
 * 时间落库口径（东八区）。
 *
 * 起因：线上 POST /internal/v1/leads 返回 500，根因是 consent.acceptedAt 原样透传
 * ISO 串（`...T..Z`）给 DATETIME 列，STRICT_TRANS_TABLES 下报 1292；
 * 同时 occurredAt 曾用 toISOString() 落 UTC，会比实际早 8 小时。
 */
describe('toMysqlDateTime（东八区落库）', () => {
  it('ISO 带 Z → 东八区墙钟', () => {
    expect(toMysqlDateTime('2026-12-16T05:20:13.000Z', 't')).toBe('2026-12-16 13:20:13')
  })

  it('ISO 带毫秒 → 截到秒（DATETIME 精度）', () => {
    expect(toMysqlDateTime('2026-12-16T05:20:13.450Z', 't')).toBe('2026-12-16 13:20:13')
  })

  it('无时区的 MySQL 串 → 原样保留（已是东八区墙钟）', () => {
    expect(toMysqlDateTime('2026-12-16 13:20:13', 't')).toBe('2026-12-16 13:20:13')
  })

  it('非法时间 → 400 / 6006，不允许冒泡成 500', () => {
    try {
      toMysqlDateTime('not-a-date', 'consent.acceptedAt')
      throw new Error('应当抛错')
    } catch (err) {
      const e = err as { statusCode?: number; code?: number; message?: string }
      expect(e.statusCode).toBe(400)
      expect(e.code).toBe(6006)
      expect(String(e.message)).toContain('consent.acceptedAt')
    }
  })

  it('缺失/空值 → 400 / 6006', () => {
    for (const v of ['', null, undefined, '   ']) {
      expect(() => toMysqlDateTime(v, 'occurredAt')).toThrow()
    }
  })

  it('落库值与东八区一致（固定时间点比对）', () => {
    // 2026-12-16T00:00:00Z == 北京时间 08:00:00
    expect(toMysqlDateTime('2026-12-16T00:00:00Z', 't')).toBe('2026-12-16 08:00:00')
    // 跨日：2026-12-16T17:30:00Z == 北京时间 次日 01:30:00
    expect(toMysqlDateTime('2026-12-16T17:30:00Z', 't')).toBe('2026-12-17 01:30:00')
  })
})
