import { describe, expect, it } from 'vitest'
import { strictYuanToCents } from '../moneyDualWrite.js'
import { buildCommissionSnapshot, parsePrepayRatio } from '../commissionSnapshot.js'

describe('parsePrepayRatio 预付比例解析', () => {
  it('空值统一归一化为 null（未配置）', () => {
    expect(parsePrepayRatio(null)).toEqual({ ok: true, value: null })
    expect(parsePrepayRatio(undefined)).toEqual({ ok: true, value: null })
    expect(parsePrepayRatio('')).toEqual({ ok: true, value: null })
    expect(parsePrepayRatio('   ')).toEqual({ ok: true, value: null })
  })

  it('0-100 且最多两位小数合法，0 原样保留', () => {
    expect(parsePrepayRatio(0)).toEqual({ ok: true, value: 0 })
    expect(parsePrepayRatio('30')).toEqual({ ok: true, value: 30 })
    expect(parsePrepayRatio(33.33)).toEqual({ ok: true, value: 33.33 })
    expect(parsePrepayRatio(100)).toEqual({ ok: true, value: 100 })
  })

  it('越界或超过两位小数拒绝', () => {
    expect(parsePrepayRatio(-0.01).ok).toBe(false)
    expect(parsePrepayRatio(100.01).ok).toBe(false)
    expect(parsePrepayRatio(33.333).ok).toBe(false)
    expect(parsePrepayRatio('abc').ok).toBe(false)
  })
})

describe('strictYuanToCents 金额换算', () => {
  it('元转分按两位小数精确换算', () => {
    expect(strictYuanToCents(199)).toBe(19900)
    expect(strictYuanToCents('9.9')).toBe(990)
    expect(strictYuanToCents('0.01')).toBe(1)
    expect(strictYuanToCents(0)).toBe(0)
  })

  it('非法金额返回 null', () => {
    expect(strictYuanToCents(-1)).toBeNull()
    expect(strictYuanToCents('1.234')).toBeNull()
    expect(strictYuanToCents('abc')).toBeNull()
  })
})

describe('buildCommissionSnapshot 快照构造', () => {
  it('30% 预付：199 元拆分为 59.7 + 139.3，金额守恒', () => {
    const snapshot = buildCommissionSnapshot({
      orderId: 'o_1',
      productId: 'p_1',
      productName: '测试产品',
      priceCents: 19900,
      prepayRatio: 30,
    })

    expect(snapshot.productPriceCents).toBe(19900)
    expect(snapshot.prepayRatio).toBe(30)
    expect(snapshot.prepayAmountCents).toBe(5970)
    expect(snapshot.tailAmountCents).toBe(13930)
    expect(snapshot.prepayAmountCents + snapshot.tailAmountCents).toBe(snapshot.productPriceCents)
    expect(snapshot.calcFactors).toMatchObject({
      schemaVersion: 1,
      source: 'order_create',
      unit: 'cent',
      rounding: 'round_half_up',
      prepayRatio: 30,
    })
  })

  it('1 分钱 50%：四舍五入为 1 分预付，尾款 0，总额守恒', () => {
    const snapshot = buildCommissionSnapshot({
      orderId: 'o_2',
      productId: 'p_2',
      productName: '一分钱',
      priceCents: 1,
      prepayRatio: 50,
    })

    expect(snapshot.prepayAmountCents).toBe(1)
    expect(snapshot.tailAmountCents).toBe(0)
  })

  it('33.33%：整数基点计算不产生浮点漂移', () => {
    const snapshot = buildCommissionSnapshot({
      orderId: 'o_3',
      productId: 'p_3',
      productName: '测试产品',
      priceCents: 9999,
      prepayRatio: 33.33,
    })

    expect(snapshot.prepayAmountCents).toBe(3333)
    expect(snapshot.tailAmountCents).toBe(6666)
  })

  it('渠道价缺失时按放单价兜底：快照差价 0，佣金拆分不变', () => {
    const snapshot = buildCommissionSnapshot({
      orderId: 'o_channel_null',
      productId: 'p_1',
      productName: '历史产品',
      priceCents: 19900,
      prepayRatio: 30,
    })

    expect(snapshot.channelPriceCents).toBe(19900)
    expect(snapshot.productPriceCents).toBe(19900)
    expect(snapshot.prepayAmountCents + snapshot.tailAmountCents).toBe(19900)
  })

  it('渠道价高于放单价时落库双价，且不参与预付/尾款拆分', () => {
    const snapshot = buildCommissionSnapshot({
      orderId: 'o_channel',
      productId: 'p_1',
      productName: '双价产品',
      priceCents: 19900,
      channelPriceCents: 20100,
      prepayRatio: 30,
    })

    expect(snapshot.productPriceCents).toBe(19900)
    expect(snapshot.channelPriceCents).toBe(20100)
    expect(snapshot.prepayAmountCents).toBe(5970)
    expect(snapshot.tailAmountCents).toBe(13930)
    expect(snapshot.calcFactors).toMatchObject({ priceYuan: 199, channelPriceYuan: 201 })
  })

  it('渠道价低于放单价视为脏数据：回退到放单价，不产生负差价', () => {
    const snapshot = buildCommissionSnapshot({
      orderId: 'o_channel_bad',
      productId: 'p_1',
      productName: '脏数据产品',
      priceCents: 19900,
      channelPriceCents: 100,
      prepayRatio: null,
    })

    expect(snapshot.channelPriceCents).toBe(19900)
  })

  it('比例为空或 0：不预付，尾款等于全额', () => {
    for (const ratio of [null, 0]) {
      const snapshot = buildCommissionSnapshot({
        orderId: `o_${ratio}`,
        productId: 'p_1',
        productName: '测试产品',
        priceCents: 19900,
        prepayRatio: ratio,
      })
      expect(snapshot.prepayAmountCents).toBe(0)
      expect(snapshot.tailAmountCents).toBe(19900)
    }
  })

  it('非法金额或比例直接抛错，由下单事务回滚', () => {
    expect(() =>
      buildCommissionSnapshot({
        orderId: 'o_1',
        productId: 'p_1',
        productName: '测试产品',
        priceCents: -1,
        prepayRatio: 30,
      })
    ).toThrow()
    expect(() =>
      buildCommissionSnapshot({
        orderId: 'o_1',
        productId: 'p_1',
        productName: '测试产品',
        priceCents: 1.5,
        prepayRatio: 30,
      })
    ).toThrow()
    expect(() =>
      buildCommissionSnapshot({
        orderId: '',
        productId: 'p_1',
        productName: '测试产品',
        priceCents: 100,
        prepayRatio: 30,
      })
    ).toThrow()
  })
})
