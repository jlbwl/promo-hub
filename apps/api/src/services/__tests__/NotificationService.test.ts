import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMocks = vi.hoisted(() => ({
  insertNotifications: vi.fn(),
  readSettlementNotifyTargets: vi.fn(),
  readTeamTailNotifyTargets: vi.fn(),
}))

const loggerMocks = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }))

vi.mock('../../data/notification.js', () => dataMocks)
vi.mock('../../utils/logger.js', () => ({ default: loggerMocks }))

import {
  createSettlementPaidNotifications,
  createTeamTailPaidNotifications,
  queueSettlementPaidNotifications,
} from '../NotificationService.js'

const prepayTarget = {
  settlementId: 'cs_1',
  orderId: 'o1',
  userId: 'u1',
  settleStage: 'prepay' as const,
  amountCents: 3000,
  productName: '产品A',
  userName: '张三',
  userPhone: '13800138000',
  batchNo: 'ST20261220103000123',
}

beforeEach(() => {
  vi.clearAllMocks()
  dataMocks.insertNotifications.mockResolvedValue(1)
  dataMocks.readSettlementNotifyTargets.mockResolvedValue([prepayTarget])
})

describe('NotificationService 文案与降级', () => {
  it('预付款通知固化产品名、金额、客户姓名与脱敏手机号，并使用 PAY 打款批次', async () => {
    await createSettlementPaidNotifications(['cs_1'], { prepayBatchNo: 'PAY20261220-BABCDEF' })

    expect(dataMocks.readSettlementNotifyTargets).toHaveBeenCalledWith(['cs_1'])
    expect(dataMocks.insertNotifications).toHaveBeenCalledWith([
      {
        userId: 'u1',
        type: 'prepayment',
        title: '预付款已打款',
        content: '张三（138****8000）的订单「产品A」的预付款¥30.00 已打款到账，请注意查收。',
        batchType: 'prepay',
        batchNo: 'PAY20261220-BABCDEF',
        amountCents: 3000,
      },
    ])
  })

  it('预付款没有 PAY 批次时写入 batchNo=null，供角标折叠为虚拟批次', async () => {
    dataMocks.readSettlementNotifyTargets.mockResolvedValue([
      { ...prepayTarget, batchNo: '' },
    ])
    await createSettlementPaidNotifications(['cs_1'])

    const rows = dataMocks.insertNotifications.mock.calls[0][0] as Array<{ batchNo?: string | null }>
    expect(rows[0]?.batchNo).toBeNull()
  })

  it('正文包含姓名与脱敏手机号，且不含完整手机号', async () => {
    await createSettlementPaidNotifications(['cs_1'])

    const rows = dataMocks.insertNotifications.mock.calls[0][0] as Array<{ content: string }>
    const content = rows[0]?.content || ''
    expect(content).toContain('张三')
    expect(content).toContain('138****8000')
    expect(content).not.toContain('13800138000')
  })

  it('尾款通知类型为 settlement，金额为分转元，同样带客户信息', async () => {
    dataMocks.readSettlementNotifyTargets.mockResolvedValue([
      { ...prepayTarget, settleStage: 'tail', amountCents: 12345 },
    ])
    await createSettlementPaidNotifications(['cs_2'])

    const rows = dataMocks.insertNotifications.mock.calls[0][0] as Array<Record<string, string>>
    expect(rows[0]).toMatchObject({
      type: 'settlement',
      title: '结算款已打款',
      content: '张三（138****8000）的订单「产品A」的结算款（尾款）¥123.45 已打款到账，请注意查收。',
      batchType: 'settlement',
      batchNo: 'ST20261220103000123',
      amountCents: 12345,
    })
    expect(rows[0]?.content).not.toContain('13800138000')
  })

  it('金额为 0 的流水不产生通知（没有实际资金变动）', async () => {
    dataMocks.readSettlementNotifyTargets.mockResolvedValue([
      { ...prepayTarget, amountCents: 0 },
    ])
    await createSettlementPaidNotifications(['cs_1'])

    expect(dataMocks.insertNotifications).toHaveBeenCalledWith([])
  })

  it('团队尾款按明细逐单生成通知：预付款走 PAY 批次、尾款走 ST 批次', async () => {
    dataMocks.readTeamTailNotifyTargets.mockResolvedValue([
      { ...prepayTarget, settleStage: 'prepay' },
      { ...prepayTarget, settlementId: 'cs_2', settleStage: 'tail', batchNo: 'ST20261215000001' },
    ])
    await createTeamTailPaidNotifications('tts_1', { prepayBatchNo: 'PAY20261220-TABCDEF' })

    expect(dataMocks.readTeamTailNotifyTargets).toHaveBeenCalledWith('tts_1')
    const rows = dataMocks.insertNotifications.mock.calls[0][0] as Array<{
      batchType: string
      batchNo: string | null
    }>
    expect(rows.map((row) => [row.batchType, row.batchNo])).toEqual([
      ['prepay', 'PAY20261220-TABCDEF'],
      ['settlement', 'ST20261215000001'],
    ])
  })

  it('空参数不触发任何查询', async () => {
    await expect(createSettlementPaidNotifications([])).resolves.toBe(0)
    await expect(createTeamTailPaidNotifications('')).resolves.toBe(0)
    expect(dataMocks.readSettlementNotifyTargets).not.toHaveBeenCalled()
    expect(dataMocks.readTeamTailNotifyTargets).not.toHaveBeenCalled()
  })

  it('异步派发失败只记日志，不向调用方抛出', async () => {
    dataMocks.readSettlementNotifyTargets.mockRejectedValue(new Error('db down'))

    expect(() => queueSettlementPaidNotifications(['cs_1'])).not.toThrow()
    // 等待 setImmediate 回调执行完毕
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(loggerMocks.warn).toHaveBeenCalledWith(
      '[通知] 预付款/结算款通知写入失败（不影响打款结果）',
      expect.objectContaining({ settlementCount: 1 })
    )
  })
})
