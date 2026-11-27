import { describe, it, expect } from 'vitest'
import { formatMySQLDateTime } from '../utils.js'

describe('DATETIME 时区处理（北京时间 UTC+8）', () => {
  it('Date 对象按北京时间输出，不出现 8 小时偏差', () => {
    // mysql2 以 +08:00 解析：北京时间 2026-11-27 15:32:48 对应 epoch 07:32:48Z
    expect(formatMySQLDateTime(new Date('2026-11-27T07:32:48Z'))).toBe('2026-11-27 15:32:48')
  })

  it('已是 MySQL DATETIME 字符串时原样返回，避免二次偏移', () => {
    expect(formatMySQLDateTime('2026-11-27 15:32:48')).toBe('2026-11-27 15:32:48')
  })

  it('ISO 字符串按真实时刻换算到北京时间', () => {
    expect(formatMySQLDateTime('2026-11-27T07:32:48.000Z')).toBe('2026-11-27 15:32:48')
    expect(formatMySQLDateTime('2026-11-27T15:32:48+08:00')).toBe('2026-11-27 15:32:48')
  })

  it('空值与非法值返回 null', () => {
    expect(formatMySQLDateTime(null)).toBeNull()
    expect(formatMySQLDateTime(undefined)).toBeNull()
    expect(formatMySQLDateTime('not-a-date')).toBeNull()
  })
})
