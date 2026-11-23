import { describe, expect, it } from 'vitest'
import { resolveSettlementError } from '../utils'

const conflict = (reason: string) => ({ code: 409, data: { reason } })

describe('resolveSettlementError', () => {
  it('传入动作时返回该动作对应的后端原文', () => {
    expect(resolveSettlementError(conflict('INVALID_RECEIPT_STATUS'), '兜底', 'register')).toBe(
      '该应收单已登记付款，等待平台确认'
    )
    expect(resolveSettlementError(conflict('RECEIPT_NOT_UNREGISTERED'), '兜底', 'recompute')).toBe(
      '仅「应缴未登记」的应收单可以重算金额'
    )
  })

  it('动作未命中专用文案时回退单值映射', () => {
    expect(resolveSettlementError(conflict('INVALID_RECEIPT_STATUS'), '兜底', 'pay')).toBe(
      '应收单状态已变化，请刷新后重试'
    )
  })

  it('未知错误码或无 reason 时回退调用方文案，不返回空串', () => {
    expect(resolveSettlementError(conflict('NOT_MAPPED_CODE'), '兜底文案')).toBe('兜底文案')
    expect(resolveSettlementError({ code: 500 }, '兜底文案')).toBe('兜底文案')
  })
})
