import { describe, expect, it } from 'vitest'
import { buildPrepayBatchNo } from '../paymentBatchNo.js'

describe('预付款打款批次号', () => {
  it('同一批量打款输入始终生成同一 PAY 批次号（可复现、非随机）', () => {
    const input = {
      paidAt: '2026-12-20',
      mode: 'batch' as const,
      operatorId: 'admin_1',
      managerId: 'm_1',
      teamName: '金卢比22',
    }
    const first = buildPrepayBatchNo(input)
    const second = buildPrepayBatchNo({ ...input })
    expect(first).toBe(second)
    expect(first).toMatch(/^PAY20261220-B[0-9A-F]{6}$/)
  })

  it('不同团队/操作人/日期生成不同批次号', () => {
    const base = {
      paidAt: '2026-12-20',
      mode: 'batch' as const,
      operatorId: 'admin_1',
      managerId: '',
      teamName: '金卢比22',
    }
    const a = buildPrepayBatchNo(base)
    const b = buildPrepayBatchNo({ ...base, teamName: '好嗨友' })
    const c = buildPrepayBatchNo({ ...base, operatorId: 'admin_2' })
    const d = buildPrepayBatchNo({ ...base, paidAt: '2026-12-21' })
    expect(new Set([a, b, c, d]).size).toBe(4)
  })

  it('单笔打款按「日期 + 操作人」归组，团队尾款走 T 前缀', () => {
    expect(
      buildPrepayBatchNo({ paidAt: new Date('2026-12-20T13:00:00Z'), mode: 'single', operatorId: 'admin_1' })
    ).toMatch(/^PAY20261220-S[0-9A-F]{6}$/)
    expect(
      buildPrepayBatchNo({
        paidAt: '2026-12-20 21:00:00',
        mode: 'team',
        operatorId: 'admin_1',
        teamSettlementId: 'tts_1',
      })
    ).toMatch(/^PAY20261220-T[0-9A-F]{6}$/)
  })

  it('UTC ISO 字符串按北京时间取日期，凌晨打款不会被算到前一天', () => {
    // 2026-12-20T16:30:00Z = 北京时间 2026-12-21 00:30
    expect(
      buildPrepayBatchNo({
        paidAt: '2026-12-20T16:30:00.000Z',
        mode: 'single',
        operatorId: 'admin_1',
      })
    ).toMatch(/^PAY20261221-S[0-9A-F]{6}$/)
    // 北京墙钟字符串直接取日期部分，不做时区二次换算
    expect(
      buildPrepayBatchNo({
        paidAt: '2026-12-20 23:30:00',
        mode: 'single',
        operatorId: 'admin_1',
      })
    ).toMatch(/^PAY20261220-S[0-9A-F]{6}$/)
  })
})
