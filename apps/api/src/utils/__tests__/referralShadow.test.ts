import { describe, expect, it } from 'vitest'
import { checkShadowRecords, expectedShadowCents } from '../referralShadow.js'

const share = (overrides: Record<string, unknown> = {}) => ({
  id: 'wr_1',
  userId: 'u_inviter',
  type: 'referral_share',
  amountCents: 800,
  orderId: 'ord_1',
  calcSnapshot: {
    schemaVersion: 1,
    orderPriceCents: 10000,
    rateBps: 800,
    mode: 'shadow',
  },
  ...overrides,
})

describe('影子流水重算', () => {
  it('分成按快照订单金额与分成率重算', () => {
    expect(expectedShadowCents(share())).toEqual({ expectedCents: 800, reason: '' })
    expect(checkShadowRecords([share()])).toEqual({ checked: 1, mismatches: [] })
  })

  it('分成金额不一致时输出差额', () => {
    const result = checkShadowRecords([share({ amountCents: 799 })])
    expect(result.mismatches).toEqual([
      expect.objectContaining({
        recordId: 'wr_1',
        expectedCents: 800,
        diffCents: -1,
        reason: '金额与快照重算不一致',
      }),
    ])
  })

  it('节点 2 奖励按快照奖励金额核对', () => {
    const record = share({
      id: 'wr_2',
      type: 'invite_node2',
      amountCents: 10000,
      calcSnapshot: { schemaVersion: 1, node: 2, rewardCents: 10000, mode: 'shadow' },
    })
    expect(expectedShadowCents(record)).toEqual({ expectedCents: 10000, reason: '' })
  })

  it('快照为 JSON 字符串时也能解析', () => {
    const record = share({
      calcSnapshot: JSON.stringify({
        orderPriceCents: 19900,
        rateBps: 300,
        mode: 'shadow',
      }),
    })
    expect(expectedShadowCents(record).expectedCents).toBe(597)
  })

  it('快照缺失、模式不符或字段不完整时标记原因', () => {
    expect(expectedShadowCents(share({ calcSnapshot: null })).reason).toBe('快照缺失或无法解析')
    expect(
      expectedShadowCents(share({ calcSnapshot: { orderPriceCents: 10000, rateBps: 800 } }))
        .reason
    ).toBe('快照模式不是 shadow')
    expect(
      expectedShadowCents(share({ calcSnapshot: { orderPriceCents: 0, rateBps: 800, mode: 'shadow' } }))
        .reason
    ).toBe('快照缺少订单金额或分成率')
    expect(
      expectedShadowCents(share({ calcSnapshot: { rewardCents: 0, mode: 'shadow' }, type: 'invite_node2' }))
        .reason
    ).toBe('快照缺少节点奖励金额')
  })

  it('非分成/节点奖励流水不参与核对', () => {
    const result = checkShadowRecords([share({ type: 'referral_reversal', amountCents: 800 })])
    expect(result).toEqual({ checked: 0, mismatches: [] })
  })
})