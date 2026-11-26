import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  withTransaction: vi.fn(),
}))

const walletMocks = vi.hoisted(() => ({
  readUserWallet: vi.fn(),
  readWalletRecords: vi.fn(),
  readWalletUsers: vi.fn(),
  ensureUserWalletTx: vi.fn(),
  lockUserWalletTx: vi.fn(),
  movePendingToAvailableTx: vi.fn(),
  subtractWalletPendingTx: vi.fn(),
  moveAvailableToFrozenTx: vi.fn(),
  moveFrozenToWithdrawnTx: vi.fn(),
  moveFrozenToAvailableTx: vi.fn(),
  adjustWalletAvailableTx: vi.fn(),
  findWithdrawApplyByIdempotencyKey: vi.fn(),
  findWithdrawApplyByIdempotencyKeyTx: vi.fn(),
  lockWithdrawApplyTx: vi.fn(),
  readWithdrawApplyById: vi.fn(),
  insertWithdrawApplyIgnoreTx: vi.fn(),
  approveWithdrawApplyTx: vi.fn(),
  cancelWithdrawApplyTx: vi.fn(),
  payWithdrawApplyTx: vi.fn(),
  failWithdrawApplyTx: vi.fn(),
  listWithdrawals: vi.fn(),
  countApprovedUnbatchedApplies: vi.fn(),
  readWithdrawBatchById: vi.fn(),
  readWithdrawBatchByNo: vi.fn(),
  insertWithdrawBatchIgnoreTx: vi.fn(),
  lockWithdrawBatchByNoTx: vi.fn(),
  listApprovedUnbatchedAppliesTx: vi.fn(),
  attachWithdrawAppliesTx: vi.fn(),
  refreshWithdrawBatchTotalsTx: vi.fn(),
  listWithdrawAppliesByBatch: vi.fn(),
  listWithdrawBatches: vi.fn(),
  listWalletMismatches: vi.fn(),
  listPendingWalletRecordsTx: vi.fn(),
  findRejectedOrderIdsTx: vi.fn(),
  markWalletRecordsAvailableTx: vi.fn(),
  markWalletRecordsCanceledTx: vi.fn(),
}))

const referralMocks = vi.hoisted(() => ({
  findVerificationByUser: vi.fn(),
  getReferralSettings: vi.fn(),
  getUserLevel: vi.fn(),
  insertWalletRecordIgnoreTx: vi.fn(),
  expireNode2Waiting: vi.fn(),
}))

const customerMocks = vi.hoisted(() => ({
  readCustomerByTeamUserId: vi.fn(),
}))

const jobMocks = vi.hoisted(() => ({
  withReferralJob: vi.fn(),
}))

const loggerMocks = vi.hoisted(() => ({
  warn: vi.fn(),
  error: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)
vi.mock('../../data/wallet.js', () => walletMocks)
vi.mock('../../data/referral.js', () => referralMocks)
vi.mock('../../data/customer.js', () => customerMocks)
vi.mock('../referralJob.js', () => jobMocks)
vi.mock('../../utils/logger.js', () => ({ default: loggerMocks }))

import { walletService } from '../WalletService.js'
import { encryptPayoutAccount, encryptRealName } from '../../utils/referralCrypto.js'

const conn = { query: vi.fn() }

const settings = {
  withdrawMinCents: 10000,
  withdrawBatchDays: '10,25',
  node2WindowDays: 90,
}

const walletRow = (overrides: Record<string, unknown> = {}) => ({
  userId: 'u1',
  availableCents: 30000,
  pendingCents: 0,
  frozenCents: 0,
  withdrawnCents: 0,
  version: 1,
  updatedAt: '2026-11-26 10:00:00',
  ...overrides,
})

const applyRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'wd_1',
  userId: 'u1',
  amountCents: 10000,
  status: 'applied',
  customerId: '',
  payMethodSnapshot: '支付宝',
  accountNameSnapshot: '张*三',
  accountNameEnc: null,
  accountNoMasked: '159****4400',
  accountNoEnc: null,
  batchId: '',
  idempotencyKey: 'apply-key-0001',
  appliedAt: '2026-11-26 10:00:00',
  reviewedBy: '',
  reviewedAt: null,
  paidAt: null,
  voucherUrl: '',
  failReason: '',
  createdAt: '2026-11-26 10:00:00',
  ...overrides,
})

const verification = {
  id: 'rv_1',
  userId: 'u1',
  realNameMasked: '张*三',
  status: 'approved',
}

const customer = {
  id: 'c1',
  contactName: '张三',
  alipayAccount: '15903634400',
  payMethod: 'alipay',
  cardNo: '',
  groupName: '团队甲',
}

beforeEach(() => {
  vi.clearAllMocks()
  delete process.env.REFERRAL_WITHDRAW_ENABLED
  referralMocks.getReferralSettings.mockResolvedValue(settings)
  customerMocks.readCustomerByTeamUserId.mockResolvedValue(customer)
  dbMocks.withTransaction.mockImplementation(
    async (fn: (connection: typeof conn) => Promise<unknown>) => fn(conn)
  )
  jobMocks.withReferralJob.mockImplementation(
    async (_jobName: string, _runKey: string, fn: () => Promise<Record<string, unknown>>) => ({
      skipped: false,
      stats: await fn(),
    })
  )
})

afterEach(() => {
  delete process.env.REFERRAL_WITHDRAW_ENABLED
})

describe('钱包概览', () => {
  it('无钱包记录时返回全零视图', async () => {
    walletMocks.readUserWallet.mockResolvedValue(null)

    referralMocks.getUserLevel.mockResolvedValue(null)

    const result = await walletService.getMyWallet('u1')

    expect(result).toMatchObject({
      userId: 'u1',
      availableCents: 0,
      pendingCents: 0,
      frozenCents: 0,
      withdrawnCents: 0,
      availableYuan: '0.00',
      level: { currentLevelCode: '', commissionRateBps: 0, prepayFrozen: false },
    })
  })
})

describe('提现申请', () => {
  it('功能未开启时拒绝申请', async () => {
    await expect(
      walletService.applyWithdraw({
        userId: 'u1',
        amountCents: 10000,
        idempotencyKey: 'apply-key-0001',
      })
    ).rejects.toThrow('提现功能暂未开放')
    expect(dbMocks.withTransaction).not.toHaveBeenCalled()
  })

  it('低于最低提现金额拒绝', async () => {
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'

    await expect(
      walletService.applyWithdraw({
        userId: 'u1',
        amountCents: 9999,
        idempotencyKey: 'apply-key-0001',
      })
    ).rejects.toThrow('低于 100.00 元')
  })

  it('实名未通过拒绝', async () => {
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
    walletMocks.findWithdrawApplyByIdempotencyKey.mockResolvedValue(null)
    referralMocks.findVerificationByUser.mockResolvedValue({ ...verification, status: 'pending' })

    await expect(
      walletService.applyWithdraw({
        userId: 'u1',
        amountCents: 10000,
        idempotencyKey: 'apply-key-0001',
      })
    ).rejects.toThrow('请先完成实名认证')
    expect(dbMocks.withTransaction).not.toHaveBeenCalled()
  })

  it('未填写支付宝账号拒绝', async () => {
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
    walletMocks.findWithdrawApplyByIdempotencyKey.mockResolvedValue(null)
    referralMocks.findVerificationByUser.mockResolvedValue(verification)
    customerMocks.readCustomerByTeamUserId.mockResolvedValue({
      ...customer,
      alipayAccount: '',
    })

    await expect(
      walletService.applyWithdraw({
        userId: 'u1',
        amountCents: 10000,
        idempotencyKey: 'apply-key-0001',
      })
    ).rejects.toThrow('请先在收款信息中填写支付宝账号和收款人姓名')
    expect(dbMocks.withTransaction).not.toHaveBeenCalled()
  })

  it('收款方式不是支付宝时拒绝', async () => {
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
    walletMocks.findWithdrawApplyByIdempotencyKey.mockResolvedValue(null)
    referralMocks.findVerificationByUser.mockResolvedValue(verification)
    customerMocks.readCustomerByTeamUserId.mockResolvedValue({
      ...customer,
      payMethod: 'wechat',
    })

    await expect(
      walletService.applyWithdraw({
        userId: 'u1',
        amountCents: 10000,
        idempotencyKey: 'apply-key-0001',
      })
    ).rejects.toThrow('提现仅支持支付宝收款账户')
    expect(dbMocks.withTransaction).not.toHaveBeenCalled()
  })

  it('余额不足拒绝且不冻结', async () => {
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
    walletMocks.findWithdrawApplyByIdempotencyKey.mockResolvedValue(null)
    referralMocks.findVerificationByUser.mockResolvedValue(verification)
    walletMocks.lockUserWalletTx.mockResolvedValue(walletRow({ availableCents: 5000 }))

    await expect(
      walletService.applyWithdraw({
        userId: 'u1',
        amountCents: 10000,
        idempotencyKey: 'apply-key-0001',
      })
    ).rejects.toThrow('可提现余额不足')
    expect(walletMocks.moveAvailableToFrozenTx).not.toHaveBeenCalled()
  })

  it('申请成功：快照脱敏信息并冻结余额', async () => {
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
    walletMocks.findWithdrawApplyByIdempotencyKey.mockResolvedValue(null)
    referralMocks.findVerificationByUser.mockResolvedValue(verification)
    walletMocks.lockUserWalletTx.mockResolvedValue(walletRow())
    walletMocks.insertWithdrawApplyIgnoreTx.mockResolvedValue(true)
    walletMocks.findWithdrawApplyByIdempotencyKeyTx.mockResolvedValue(applyRow())

    const result = await walletService.applyWithdraw({
      userId: 'u1',
      amountCents: 10000,
      idempotencyKey: 'apply-key-0001',
    })

    expect(result).toMatchObject({
      id: 'wd_1',
      userId: 'u1',
      amountCents: 10000,
      status: 'applied',
    })
    expect(walletMocks.insertWithdrawApplyIgnoreTx).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({
        userId: 'u1',
        amountCents: 10000,
        customerId: 'c1',
        payMethodSnapshot: '支付宝',
        accountNameSnapshot: '张*',
        accountNoMasked: '159****4400',
        accountNoEnc: expect.stringMatching(/^v1:/),
        accountNameEnc: expect.stringMatching(/^v1:/),
      })
    )
    expect(walletMocks.moveAvailableToFrozenTx).toHaveBeenCalledWith(conn, 'u1', 10000)
  })

  it('幂等键命中直接返回原申请，不重复冻结', async () => {
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
    walletMocks.findWithdrawApplyByIdempotencyKey.mockResolvedValue(applyRow())

    const result = await walletService.applyWithdraw({
      userId: 'u1',
      amountCents: 10000,
      idempotencyKey: 'apply-key-0001',
    })

    expect(result).toMatchObject({ id: 'wd_1', status: 'applied' })
    expect(dbMocks.withTransaction).not.toHaveBeenCalled()
    expect(walletMocks.moveAvailableToFrozenTx).not.toHaveBeenCalled()
  })

  it('幂等键被其他金额占用时冲突', async () => {
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
    walletMocks.findWithdrawApplyByIdempotencyKey.mockResolvedValue(applyRow())

    await expect(
      walletService.applyWithdraw({
        userId: 'u1',
        amountCents: 20000,
        idempotencyKey: 'apply-key-0001',
      })
    ).rejects.toThrow('幂等键已被占用')
  })

  it('并发下第二个请求命中唯一键时返回原申请且不重复冻结', async () => {
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
    walletMocks.findWithdrawApplyByIdempotencyKey.mockResolvedValue(null)
    referralMocks.findVerificationByUser.mockResolvedValue(verification)
    walletMocks.lockUserWalletTx.mockResolvedValue(walletRow())
    walletMocks.insertWithdrawApplyIgnoreTx.mockResolvedValue(false)
    walletMocks.findWithdrawApplyByIdempotencyKeyTx.mockResolvedValue(applyRow())

    const result = await walletService.applyWithdraw({
      userId: 'u1',
      amountCents: 10000,
      idempotencyKey: 'apply-key-0001',
    })

    expect(result).toMatchObject({ id: 'wd_1', status: 'applied' })
    expect(walletMocks.moveAvailableToFrozenTx).not.toHaveBeenCalled()
  })
})

describe('提现审核与打款', () => {
  it('显式查看返回完整支付宝收款账号与姓名', async () => {
    walletMocks.readWithdrawApplyById.mockResolvedValue(
      applyRow({
        status: 'approved',
        accountNoEnc: encryptPayoutAccount('15903634400'),
        accountNameEnc: encryptRealName('张三'),
      })
    )

    const result = await walletService.revealWithdrawAccount('wd_1')

    expect(result).toMatchObject({
      withdrawalId: 'wd_1',
      userId: 'u1',
      payMethod: '支付宝',
      accountNo: '15903634400',
      accountName: '张三',
      amountCents: 10000,
      amountYuan: '100.00',
      status: 'approved',
    })
  })

  it('收款账号密文缺失时拒绝查看', async () => {
    walletMocks.readWithdrawApplyById.mockResolvedValue(applyRow())

    await expect(walletService.revealWithdrawAccount('wd_1')).rejects.toThrow(
      '收款账号密文缺失'
    )
  })

  it('审核通过只允许 applied 状态', async () => {
    walletMocks.lockWithdrawApplyTx.mockResolvedValue(applyRow({ status: 'canceled' }))

    await expect(walletService.approveWithdraw('wd_1', 'm1')).rejects.toThrow(
      '当前状态不可审核通过'
    )
    expect(walletMocks.approveWithdrawApplyTx).not.toHaveBeenCalled()
  })

  it('审核通过返回 approved', async () => {
    walletMocks.lockWithdrawApplyTx.mockResolvedValue(applyRow())
    walletMocks.approveWithdrawApplyTx.mockResolvedValue(1)

    const result = await walletService.approveWithdraw('wd_1', 'm1')

    expect(result).toMatchObject({ status: 'approved', reviewedBy: 'm1' })
    expect(walletMocks.approveWithdrawApplyTx).toHaveBeenCalledWith(conn, 'wd_1', 'm1')
  })

  it('驳回申请把冻结金额退回可用并记录原因', async () => {
    walletMocks.lockWithdrawApplyTx.mockResolvedValue(applyRow({ status: 'applied' }))
    walletMocks.cancelWithdrawApplyTx.mockResolvedValue(1)

    const result = await walletService.rejectWithdraw('wd_1', 'm1', '收款账号有误')

    expect(result).toMatchObject({ status: 'canceled', failReason: '收款账号有误' })
    expect(walletMocks.cancelWithdrawApplyTx).toHaveBeenCalledWith(
      conn,
      'wd_1',
      'm1',
      '收款账号有误'
    )
    expect(walletMocks.moveFrozenToAvailableTx).toHaveBeenCalledWith(conn, 'u1', 10000)
  })

  it('标记打款把冻结金额转入已提现', async () => {
    walletMocks.lockWithdrawApplyTx.mockResolvedValue(applyRow({ status: 'approved' }))
    walletMocks.payWithdrawApplyTx.mockResolvedValue(1)

    const result = await walletService.markWithdrawPaid('wd_1', 'm1', 'https://v/1.png')

    expect(result).toMatchObject({ status: 'paid', voucherUrl: 'https://v/1.png' })
    expect(walletMocks.moveFrozenToWithdrawnTx).toHaveBeenCalledWith(conn, 'u1', 10000)
  })

  it('标记打款失败把冻结金额退回可用', async () => {
    walletMocks.lockWithdrawApplyTx.mockResolvedValue(applyRow({ status: 'approved' }))
    walletMocks.failWithdrawApplyTx.mockResolvedValue(1)

    const result = await walletService.markWithdrawFailed('wd_1', 'm1', '支付宝账号已注销')

    expect(result).toMatchObject({ status: 'failed', failReason: '支付宝账号已注销' })
    expect(walletMocks.moveFrozenToAvailableTx).toHaveBeenCalledWith(conn, 'u1', 10000)
  })
})

describe('手工调账', () => {
  it('写入流水并同步可用余额', async () => {
    referralMocks.insertWalletRecordIgnoreTx.mockResolvedValue(true)
    walletMocks.lockUserWalletTx.mockResolvedValue(walletRow({ availableCents: 40000 }))

    const result = await walletService.adjustWallet({
      userId: 'u1',
      amountCents: 10000,
      reason: '补偿活动',
      adminId: 'm1',
      idempotencyKey: 'adjust-key-1',
    })

    expect(result).toMatchObject({ applied: true, amountCents: 10000 })
    expect(referralMocks.insertWalletRecordIgnoreTx).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({
        type: 'admin_adjust',
        direction: 1,
        amountCents: 10000,
        status: 'available',
        idempotencyKey: 'adjust:adjust-key-1',
        createdBy: 'm1',
      })
    )
    expect(walletMocks.adjustWalletAvailableTx).toHaveBeenCalledWith(conn, 'u1', 10000)
  })

  it('调账幂等键重复时拒绝二次入账', async () => {
    referralMocks.insertWalletRecordIgnoreTx.mockResolvedValue(false)
    walletMocks.lockUserWalletTx.mockResolvedValue(walletRow())

    await expect(
      walletService.adjustWallet({
        userId: 'u1',
        amountCents: -5000,
        reason: '冲减',
        adminId: 'm1',
        idempotencyKey: 'adjust-key-1',
      })
    ).rejects.toThrow('调账幂等键已使用')
    expect(walletMocks.adjustWalletAvailableTx).not.toHaveBeenCalled()
  })
})

describe('日结任务', () => {
  it('到期流水转入可用，驳回订单流水作废', async () => {
    walletMocks.listPendingWalletRecordsTx
      .mockResolvedValueOnce([
        { id: 'r1', userId: 'u1', amountCents: 1000, orderId: 'o1' },
        { id: 'r2', userId: 'u2', amountCents: 2000, orderId: 'o2' },
      ])
      .mockResolvedValueOnce([])
    walletMocks.findRejectedOrderIdsTx.mockResolvedValue(new Set(['o2']))

    const result = await walletService.runWalletSettle('2026-11-25')

    expect(result).toEqual({
      skipped: false,
      stats: { settleDate: '2026-11-25', settled: 1, canceled: 1 },
    })
    expect(walletMocks.markWalletRecordsAvailableTx).toHaveBeenCalledWith(conn, ['r1'])
    expect(walletMocks.markWalletRecordsCanceledTx).toHaveBeenCalledWith(conn, ['r2'])
    expect(walletMocks.movePendingToAvailableTx).toHaveBeenCalledWith(conn, 'u1', 1000)
    expect(walletMocks.subtractWalletPendingTx).toHaveBeenCalledWith(conn, 'u2', 2000)
  })

  it('节点 2 超时失效任务按配置窗口执行', async () => {
    referralMocks.expireNode2Waiting.mockResolvedValue(3)

    const result = await walletService.runNode2Expiry('2026-11-25')

    expect(result).toEqual({
      skipped: false,
      stats: { expired: 3, windowDays: 90 },
    })
    expect(referralMocks.expireNode2Waiting).toHaveBeenCalledWith(90)
  })

  it('对账发现差异时写错误日志', async () => {
    walletMocks.listWalletMismatches.mockResolvedValue([
      {
        userId: 'u1',
        availableCents: 5000,
        pendingCents: 0,
        frozenCents: 0,
        withdrawnCents: 0,
        netCents: 4000,
      },
    ])

    const result = await walletService.runReconcile('2026-11-25')

    expect(result).toMatchObject({ skipped: false, stats: { mismatchCount: 1 } })
    expect(loggerMocks.error).toHaveBeenCalled()
  })
})

describe('提现批次', () => {
  it('非批次日拒绝创建', async () => {
    await expect(walletService.createWithdrawBatch('2026-11-26', 'm1')).rejects.toThrow(
      '当前日期不是提现批次日'
    )
  })

  it('无待批次申请时不创建空批次', async () => {
    walletMocks.readWithdrawBatchByNo.mockResolvedValue(null)
    walletMocks.countApprovedUnbatchedApplies.mockResolvedValue(0)

    const result = await walletService.createWithdrawBatch('2026-11-25', 'm1')

    expect(result).toMatchObject({ created: false, reason: 'NO_APPLIES', batch: null })
    expect(dbMocks.withTransaction).not.toHaveBeenCalled()
  })

  it('批次日生成批次并归集审核通过的申请', async () => {
    walletMocks.readWithdrawBatchByNo.mockResolvedValue(null)
    walletMocks.countApprovedUnbatchedApplies.mockResolvedValue(2)
    walletMocks.insertWithdrawBatchIgnoreTx.mockResolvedValue(true)
    walletMocks.lockWithdrawBatchByNoTx.mockResolvedValue({
      id: 'wb_1',
      batchNo: 'WB20261125',
      settleDate: '2026-11-25',
      totalCents: 0,
      userCount: 0,
      status: 'created',
      createdBy: 'm1',
      createdAt: '2026-11-25 00:00:00',
      exportedAt: null,
      completedAt: null,
    })
    walletMocks.listApprovedUnbatchedAppliesTx
      .mockResolvedValueOnce([{ id: 'wd_1', userId: 'u1', amountCents: 10000 }])
      .mockResolvedValueOnce([])
    walletMocks.attachWithdrawAppliesTx.mockResolvedValue(1)
    walletMocks.refreshWithdrawBatchTotalsTx.mockResolvedValue({
      totalCents: 10000,
      userCount: 1,
      itemCount: 1,
    })

    const result = await walletService.createWithdrawBatch('2026-11-25', 'm1')

    expect(result).toMatchObject({
      created: true,
      attached: 1,
      totals: { totalCents: 10000, userCount: 1, itemCount: 1 },
      batch: { batchNo: 'WB20261125', totalCents: 10000, userCount: 1 },
    })
    expect(walletMocks.insertWithdrawBatchIgnoreTx).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({ batchNo: 'WB20261125', settleDate: '2026-11-25' })
    )
    expect(walletMocks.attachWithdrawAppliesTx).toHaveBeenCalledWith(conn, 'wb_1', ['wd_1'])
  })

  it('批次生成任务在非批次日跳过', async () => {
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'

    const result = await walletService.runWithdrawBatchGenerate('2026-11-26')

    expect(result).toEqual({
      skipped: true,
      stats: { settleDate: '2026-11-26', reason: 'NOT_BATCH_DAY' },
    })
    expect(jobMocks.withReferralJob).not.toHaveBeenCalled()
  })

  it('批次生成任务在批次日创建批次', async () => {
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
    walletMocks.readWithdrawBatchByNo.mockResolvedValue(null)
    walletMocks.countApprovedUnbatchedApplies.mockResolvedValue(0)

    const result = await walletService.runWithdrawBatchGenerate('2026-11-25')

    expect(result).toEqual({
      skipped: true,
      stats: { settleDate: '2026-11-25', reason: 'NO_APPLIES' },
    })
    expect(jobMocks.withReferralJob).not.toHaveBeenCalled()
  })
})