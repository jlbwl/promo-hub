import { describe, expect, it } from 'vitest'
import {
  assertNoMoneyFields,
  buildFirstApprovedPayload,
  buildRegisteredPayload,
} from '../eventOutbox.js'

/**
 * 事件 payload 的关联键回归。
 *
 * 2026-12-16 之前的漏：payload 里没有任何能把事件关联回线索的键
 * （注册只有 userId、首单只有 orderId），growth 拉过去只能记 unmatched，
 * "留资→注册→首单"整条转化链路算不出来。
 */

describe('user.registered payload', () => {
  it('带 phoneHash 与 keyId，且不含手机号明文', () => {
    const payload = buildRegisteredPayload({
      userId: 'u_1',
      registeredAt: '2026-12-16T10:00:00.000Z',
      phoneHash: 'a'.repeat(64),
      phoneHashKeyId: 'h1',
    })

    expect(payload.userId).toBe('u_1')
    expect(payload.phoneHash).toBe('a'.repeat(64))
    expect(payload.phoneHashKeyId).toBe('h1')
    expect(payload.registeredAt).toBe('2026-12-16T10:00:00.000Z')
    expect(JSON.stringify(payload)).not.toMatch(/1[3-9]\d{9}/)
    expect(() => assertNoMoneyFields(payload)).not.toThrow()
  })

  it('无哈希时不带 phoneHash 字段（而不是 null）', () => {
    const payload = buildRegisteredPayload({
      userId: 'u_2',
      registeredAt: '2026-12-16T10:00:00.000Z',
    })

    expect('phoneHash' in payload).toBe(false)
    expect('phoneHashKeyId' in payload).toBe(false)
  })
})

describe('order.first_approved payload', () => {
  it('带 userId，且不含任何金额字段', () => {
    const payload = buildFirstApprovedPayload({
      orderId: 'o_1',
      userId: 'u_9',
      approvedAt: '2026-12-16 18:00:00',
      productId: 'p_1',
    })

    expect(payload.userId).toBe('u_9')
    expect(payload.orderId).toBe('o_1')
    expect(() => assertNoMoneyFields(payload)).not.toThrow()
    expect(Object.keys(payload).some((k) => /amount|price|fee|commission/i.test(k))).toBe(false)
  })

  it('userId 缺失时给空串占位，保持字段形状稳定', () => {
    const payload = buildFirstApprovedPayload({
      orderId: 'o_2',
      approvedAt: '2026-12-16 18:00:00',
    })

    expect(payload.userId).toBe('')
  })
})
