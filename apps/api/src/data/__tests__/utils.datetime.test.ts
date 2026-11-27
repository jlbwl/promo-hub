import { describe, it, expect } from 'vitest'
import { beijingWallClockToIso, formatMySQLDateTime, toBeijingText } from '../utils.js'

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

describe('读路径 ISO 传输口径（北京时间墙钟 → ISO 瞬时）', () => {
  it('北京墙钟字符串按 +08:00 解释后转 ISO', () => {
    expect(beijingWallClockToIso('2026-11-27 21:00:00')).toBe('2026-11-27T13:00:00.000Z')
  })

  it('Date 与带时区 ISO 保持同一瞬时', () => {
    expect(beijingWallClockToIso(new Date('2026-11-27T13:00:00Z'))).toBe('2026-11-27T13:00:00.000Z')
    expect(beijingWallClockToIso('2026-11-27T21:00:00+08:00')).toBe('2026-11-27T13:00:00.000Z')
  })

  it('纯日期按北京时间零点解释', () => {
    expect(beijingWallClockToIso('2026-11-27')).toBe('2026-11-26T16:00:00.000Z')
  })

  it('空值与非法值返回空串', () => {
    expect(beijingWallClockToIso(null)).toBe('')
    expect(beijingWallClockToIso('not-a-date')).toBe('')
  })
})

describe('导出时间文本（任何输入都还原为北京墙钟）', () => {
  it('ISO 瞬时导出为北京时间，不早 8 小时', () => {
    expect(toBeijingText('2026-11-27T13:00:00.000Z')).toBe('2026-11-27 21:00:00')
  })

  it('Date / 北京墙钟字符串保持原时刻', () => {
    expect(toBeijingText(new Date('2026-11-27T13:00:00Z'))).toBe('2026-11-27 21:00:00')
    expect(toBeijingText('2026-11-27 21:00:00')).toBe('2026-11-27 21:00:00')
  })

  it('空值返回空串', () => {
    expect(toBeijingText(null)).toBe('')
  })
})
