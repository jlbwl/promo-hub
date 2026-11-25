/**
 * 订单操作可用性测试：按钮可见/可用必须与订单状态匹配
 */
import { describe, it, expect } from 'vitest'
import {
  canDeleteOrder,
  canPurgeOrder,
  canSubmitFundAccount,
  orderActionHint,
  purgeDisabledReason,
} from '../orderActions'
import type { Order } from '@promo/shared/types'

type Status = Order['status']

describe('canSubmitFundAccount', () => {
  it.each<[Status, boolean]>([
    ['pending', true],
    ['approved', false],
    ['pending_payment', false],
    ['settled', false],
    ['rejected', false],
  ])('状态 %s -> %s', (status, expected) => {
    expect(canSubmitFundAccount(status)).toBe(expected)
  })
})

describe('canDeleteOrder', () => {
  it.each<[Status, boolean]>([
    ['pending', true],
    ['approved', false],
    ['pending_payment', false],
    ['settled', false],
    ['rejected', false],
  ])('状态 %s -> %s', (status, expected) => {
    expect(canDeleteOrder(status)).toBe(expected)
  })
})

describe('canPurgeOrder', () => {
  it('可用性取自服务端判定，判定缺失按不可删处理', () => {
    expect(canPurgeOrder({ canPurge: true })).toBe(true)
    expect(canPurgeOrder({ canPurge: false })).toBe(false)
    expect(canPurgeOrder({})).toBe(false)
  })

  it('禁用时展示服务端下发的原因', () => {
    expect(purgeDisabledReason({ canPurge: true })).toBe('')
    expect(purgeDisabledReason({ canPurge: false, purgeBlockedReason: '已审核驳回' })).toBe(
      '已审核驳回，不可永久删除'
    )
    expect(purgeDisabledReason({ canPurge: false })).toBe('订单状态已变化，不可永久删除')
  })
})

describe('orderActionHint', () => {
  it('仅待审核状态返回空提示', () => {
    expect(orderActionHint('pending')).toBe('')
    expect(orderActionHint('approved')).not.toBe('')
    expect(orderActionHint('settled')).not.toBe('')
  })
})
