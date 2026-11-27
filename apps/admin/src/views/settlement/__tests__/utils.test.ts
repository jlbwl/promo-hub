import { describe, expect, it } from 'vitest'
import { resolveSettlementError } from '../utils'

const conflict = (reason: string) => ({ code: 409, data: { reason } })

describe('resolveSettlementError', () => {
  it('传入动作时返回该动作对应的后端原文', () => {
    expect(resolveSettlementError(conflict('TEAM_SETTLEMENT_PAID'), '兜底', 'voucher')).toBe(
      '已打款的结算单不能继续上传凭证'
    )
    expect(resolveSettlementError(conflict('INVALID_RECEIPT_STATUS'), '兜底', 'review')).toBe(
      '仅「已登记待确认」的应收单可以复核'
    )
  })

  it('动作未命中专用文案时回退单值映射', () => {
    expect(resolveSettlementError(conflict('TEAM_SETTLEMENT_PAID'), '兜底', 'recompute')).toBe(
      '该结算单已打款，不能再次确认'
    )
  })

  it('未知错误码或无 reason 时回退调用方文案，不返回空串', () => {
    expect(resolveSettlementError(conflict('NOT_MAPPED_CODE'), '兜底文案')).toBe('兜底文案')
    expect(resolveSettlementError({ code: 500 }, '兜底文案')).toBe('兜底文案')
  })
})
