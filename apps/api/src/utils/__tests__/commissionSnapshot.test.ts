import { describe, expect, it } from 'vitest'
import {
  buildCommissionSnapshot,
  buildCommissionSnapshotV2,
  parsePrepayRatio,
  yuanToCents,
} from '../commissionSnapshot.js'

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

describe('yuanToCents 金额换算', () => {
  it('元转分按两位小数精确换算', () => {
    expect(yuanToCents(199)).toBe(19900)
    expect(yuanToCents('9.9')).toBe(990)
    expect(yuanToCents('0.01')).toBe(1)
    expect(yuanToCents(0)).toBe(0)
  })

  it('非法金额返回 null', () => {
    expect(yuanToCents(-1)).toBeNull()
    expect(yuanToCents('1.234')).toBeNull()
    expect(yuanToCents('abc')).toBeNull()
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

describe('buildCommissionSnapshotV2 等级加成与封顶', () => {
  const level = { levelCode: 'silver', prepayBonusPoints: 10, prepayFrozen: false }
  const base = {
    orderId: 'o_v2',
    productId: 'p_v2',
    productName: '测试产品',
    priceCents: 10000,
  }

  it('基础 60% + 等级加点 10% → 70%，金额守恒', () => {
    const snapshot = buildCommissionSnapshotV2({ ...base, prepayRatio: 60, level })

    expect(snapshot.prepayRatio).toBe(70)
    expect(snapshot.basePrepayRatio).toBe(60)
    expect(snapshot.levelBonusPoints).toBe(10)
    expect(snapshot.specialBonusPoints).toBe(0)
    expect(snapshot.prepayAmountCents).toBe(7000)
    expect(snapshot.tailAmountCents).toBe(3000)
    expect(snapshot.calcFactors).toMatchObject({
      schemaVersion: 2,
      levelCode: 'silver',
      levelBonusConfiguredPoints: 10,
      levelBonusAppliedPoints: 10,
      capApplied: false,
      legacyAboveCap: false,
      prepayCapPercent: 85,
    })
  })

  it('基础 80% + 等级加点 10% → 封顶 85%，只应用 5% 加点', () => {
    const snapshot = buildCommissionSnapshotV2({ ...base, prepayRatio: 80, level })

    expect(snapshot.prepayRatio).toBe(85)
    expect(snapshot.levelBonusPoints).toBe(5)
    expect(snapshot.prepayAmountCents).toBe(8500)
    expect(snapshot.calcFactors).toMatchObject({
      levelBonusConfiguredPoints: 10,
      levelBonusAppliedPoints: 5,
      capApplied: true,
    })
  })

  it('基础比例为空或 0 时不预付，等级加点不生效', () => {
    for (const ratio of [null, 0]) {
      const snapshot = buildCommissionSnapshotV2({ ...base, prepayRatio: ratio, level })
      expect(snapshot.prepayRatio).toBe(ratio)
      expect(snapshot.levelBonusPoints).toBe(0)
      expect(snapshot.prepayAmountCents).toBe(0)
      expect(snapshot.tailAmountCents).toBe(10000)
    }
  })

  it('存量基础 100% 保持原值，不加成也不下调', () => {
    const snapshot = buildCommissionSnapshotV2({ ...base, prepayRatio: 100, level })

    expect(snapshot.prepayRatio).toBe(100)
    expect(snapshot.basePrepayRatio).toBe(100)
    expect(snapshot.levelBonusPoints).toBe(0)
    expect(snapshot.prepayAmountCents).toBe(10000)
    expect(snapshot.calcFactors).toMatchObject({ legacyAboveCap: true, capApplied: false })
  })

  it('预付冻结时保留基础比例，加点归零', () => {
    const snapshot = buildCommissionSnapshotV2({
      ...base,
      prepayRatio: 60,
      level: { ...level, prepayFrozen: true },
    })

    expect(snapshot.prepayRatio).toBe(60)
    expect(snapshot.levelBonusPoints).toBe(0)
    expect(snapshot.prepayFrozenSnapshot).toBe(true)
    expect(snapshot.calcFactors).toMatchObject({
      prepayFrozenSnapshot: true,
      levelBonusAppliedPoints: 0,
    })
  })
})
