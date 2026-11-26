import { describe, expect, it } from 'vitest'
import type { AdminWithdrawal, WithdrawBatch } from '../api'
import {
  RELATION_STATUS_LABELS,
  VERIFICATION_STATUS_LABELS,
  WITHDRAW_STATUS_LABELS,
  buildBatchCsvRows,
  describeWalletRecordTarget,
  formatBps,
  normalizeBatchDays,
  parseSignedYuan,
} from '../utils'

describe('状态文案', () => {
  it('覆盖关系、实名与提现的后端枚举', () => {
    expect(RELATION_STATUS_LABELS.active).toBe('生效中')
    expect(RELATION_STATUS_LABELS.frozen).toBe('已冻结')
    expect(VERIFICATION_STATUS_LABELS.pending).toBe('待审核')
    expect(WITHDRAW_STATUS_LABELS.applied).toBe('待审核')
    expect(WITHDRAW_STATUS_LABELS.paid).toBe('已打款')
  })
})

describe('费率展示', () => {
  it('按 bps 换算并去掉多余的 0', () => {
    expect(formatBps(300)).toBe('3%')
    expect(formatBps(250)).toBe('2.5%')
    expect(formatBps(1000)).toBe('10%')
    expect(formatBps(null)).toBe('0%')
  })
})

describe('流水关联对象', () => {
  it('按订单、关系、被邀请人的优先级展示', () => {
    expect(
      describeWalletRecordTarget({ orderId: 'o1', inviteRelationId: 'r1', inviteeId: 'u1' })
    ).toBe('订单 o1')
    expect(
      describeWalletRecordTarget({ orderId: '', inviteRelationId: 'r1', inviteeId: 'u1' })
    ).toBe('关系 r1')
    expect(describeWalletRecordTarget({ orderId: '', inviteRelationId: '', inviteeId: 'u1' })).toBe(
      '被邀请人 u1'
    )
    expect(describeWalletRecordTarget({ orderId: '', inviteRelationId: '', inviteeId: '' })).toBe(
      '—'
    )
  })
})

describe('提现批次日', () => {
  it('去重、升序并允许空格', () => {
    expect(normalizeBatchDays('10,25')).toBe('10,25')
    expect(normalizeBatchDays('25, 10, 10')).toBe('10,25')
    expect(normalizeBatchDays('1')).toBe('1')
  })

  it('任一段非法时整体拒绝', () => {
    expect(normalizeBatchDays('10,32')).toBeNull()
    expect(normalizeBatchDays('0,15')).toBeNull()
    expect(normalizeBatchDays('10,abc')).toBeNull()
    expect(normalizeBatchDays('')).toBeNull()
  })
})

describe('带符号金额解析', () => {
  it('保留正负方向并换算为分', () => {
    expect(parseSignedYuan('100')).toBe(10000)
    expect(parseSignedYuan(' 12.34 ')).toBe(1234)
    expect(parseSignedYuan('-5')).toBe(-500)
    expect(parseSignedYuan('0.01')).toBe(1)
  })

  it('拒绝空值、0、超两位小数与非法输入', () => {
    expect(parseSignedYuan('')).toBeNull()
    expect(parseSignedYuan('0')).toBeNull()
    expect(parseSignedYuan('-0.00')).toBeNull()
    expect(parseSignedYuan('1.234')).toBeNull()
    expect(parseSignedYuan('abc')).toBeNull()
  })
})

describe('提现批次导出', () => {
  const batch = { batchNo: 'B20261126', settleDate: '2026-11-26' } as WithdrawBatch
  const item = {
    userId: 'u1',
    amountCents: 12345,
    status: 'paid',
    customerId: 'C001',
    payMethod: '支付宝',
    accountName: '张*',
    accountNoMasked: '159****4400',
    appliedAt: '2026-11-20 10:00:00',
    paidAt: '',
    voucherUrl: '',
    failReason: '',
    phone: '138****0000',
    name: '张三',
  } as AdminWithdrawal

  it('表头与状态文案固定，金额按元输出', () => {
    const [header, row] = buildBatchCsvRows(batch, [item])
    expect(header).toHaveLength(15)
    expect(header[0]).toBe('批次号')
    expect(row[0]).toBe('B20261126')
    expect(row[5]).toBe('123.45')
    expect(row[8]).toBe('159****4400')
    expect(row[10]).toBe('已打款')
    expect(row[12]).toBe('')
  })
})