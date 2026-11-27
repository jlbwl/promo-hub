import { describe, expect, it } from 'vitest'
import type { TeamTailSettlementDetail } from '@promo/shared/types'
import { buildTeamTailSettlementDetailCsv, resolveSettlementError } from '../utils'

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

const buildDetail = (): TeamTailSettlementDetail =>
  ({
    settlement: {
      settlementNo: 'TTS202601010000000000AA',
      teamNameSnapshot: '贵州迹创',
      netAmountCents: 2400,
      adjustmentCents: 0,
      carryInCents: 0,
    },
    items: [
      {
        orderId: 'o_1',
        teamNameSnapshot: '贵州迹创',
        productNameSnapshot: '平安不限三任意卡-数据,13元',
        kind: 'qualified',
        snapshotTailCents: 1300,
        paidTailDeductionCents: 0,
        paidPrepayCents: 0,
        refundedCents: 0,
        offsetRecoveredCents: 0,
        deductionCents: 100,
        netCents: 1200,
        exceptionLabels: '',
      },
      {
        orderId: 'o_2',
        teamNameSnapshot: '贵州迹创',
        productNameSnapshot: '带"引号"商品',
        kind: 'exception',
        snapshotTailCents: 2600,
        paidTailDeductionCents: 1300,
        paidPrepayCents: 0,
        refundedCents: 0,
        offsetRecoveredCents: 100,
        deductionCents: 0,
        netCents: 1200,
        exceptionLabels: '["缺少佣金快照","待复核"]',
      },
    ],
  }) as TeamTailSettlementDetail

describe('buildTeamTailSettlementDetailCsv', () => {
  it('输出 BOM 与逐订单明细，商品含逗号/引号时仍可被 Excel 正确解析', () => {
    const csv = buildTeamTailSettlementDetailCsv(buildDetail())
    expect(csv.startsWith('\ufeff"快照单号","团队","订单号","商品","类型"')).toBe(true)
    expect(csv).toContain('"平安不限三任意卡-数据,13元"')
    expect(csv).toContain('"带""引号""商品"')
    expect(csv).toContain('"合格"')
    expect(csv).toContain('"异常"')
  })

  it('备注列解析异常标签，并追加明细合计行', () => {
    const csv = buildTeamTailSettlementDetailCsv(buildDetail())
    expect(csv).toContain('"缺少佣金快照、待复核"')
    expect(csv).toContain('"合计","2 笔"')
    expect(csv).toContain('"39.00","13.00","0.00","0.00","1.00","1.00","24.00"')
    expect(csv).toContain('结算净额 24.00；调整 0.00；抵扣往期 0.00')
    expect(csv.endsWith('\r\n')).toBe(true)
    expect(csv.trim().split('\r\n')).toHaveLength(4)
  })
})
