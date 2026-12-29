import { describe, it, expect } from 'vitest'
import {
  pairFromChannelPriceCents,
  pairFromPriceCents,
  resolveChannelPriceCents,
  channelPriceDiffOf,
  priceYuanToCents,
} from '../channelPrice.js'

describe('渠道价 / 放单价 推导', () => {
  it('由渠道价推导放单价：渠道价 12 元、差价 2 元 → 放单价 10 元', () => {
    const result = pairFromChannelPriceCents(1200, 200)
    expect(result).toEqual({ ok: true, value: { channelPriceCents: 1200, priceCents: 1000 } })
  })

  it('由放单价反推渠道价：放单价 10 元、差价 2 元 → 渠道价 12 元', () => {
    const result = pairFromPriceCents(1000, 200)
    expect(result).toEqual({ ok: true, value: { channelPriceCents: 1200, priceCents: 1000 } })
  })

  it('渠道价低于差价时拒绝，避免放单价为负', () => {
    expect(pairFromChannelPriceCents(100, 200)).toEqual({ ok: false, reason: 'NEGATIVE_PRICE' })
    expect(pairFromChannelPriceCents(0, 0).ok).toBe(true)
  })

  it('差价 0 表示不做差价：两个价相等', () => {
    expect(pairFromChannelPriceCents(1250, 0)).toEqual({
      ok: true,
      value: { channelPriceCents: 1250, priceCents: 1250 },
    })
  })

  it('金额非法时拒绝，不产生静默 0 元', () => {
    expect(pairFromChannelPriceCents(-1, 200).ok).toBe(false)
    expect(pairFromPriceCents(1.5, 200).ok).toBe(false)
    expect(pairFromPriceCents(Number.NaN, 200).ok).toBe(false)
  })
})

describe('存量数据兜底：缺渠道价按放单价结算', () => {
  it('NULL / undefined / 空串一律回退到放单价（差价 0，不补价）', () => {
    expect(resolveChannelPriceCents(null, 1000)).toBe(1000)
    expect(resolveChannelPriceCents(undefined, 1000)).toBe(1000)
    expect(resolveChannelPriceCents('', 1000)).toBe(1000)
  })

  it('渠道价存在且不低于放单价时原样使用（兼容字符串分）', () => {
    expect(resolveChannelPriceCents(1200, 1000)).toBe(1200)
    expect(resolveChannelPriceCents('1200', 1000)).toBe(1200)
  })

  it('渠道价低于放单价的脏数据回退到放单价，不产生负差价', () => {
    expect(resolveChannelPriceCents(800, 1000)).toBe(1000)
    expect(channelPriceDiffOf(800, 1000)).toBe(0)
  })

  it('差价计算：渠道价 − 放单价，恒为非负整数分', () => {
    expect(channelPriceDiffOf(1200, 1000)).toBe(200)
    expect(channelPriceDiffOf(1000, 1000)).toBe(0)
  })

  it('元转分：两位小数精确保留，非法值返回 null', () => {
    expect(priceYuanToCents('12.34')).toBe(1234)
    expect(priceYuanToCents(12)).toBe(1200)
    expect(priceYuanToCents('abc')).toBeNull()
  })
})
