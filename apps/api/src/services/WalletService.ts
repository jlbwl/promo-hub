import { randomUUID } from 'node:crypto'
import { throwBadRequest, throwConflict, throwNotFound } from '@promo/shared'
import { referralFlags } from '../config/referral.js'
import { withTransaction } from '../db.js'
import { readCustomerByTeamUserId } from '../data/customer.js'
import {
  expireNode2Waiting,
  findVerificationByUser,
  getReferralSettings,
  getUserLevel,
  insertWalletRecordIgnoreTx,
} from '../data/referral.js'
import {
  adjustWalletAvailableTx,
  approveWithdrawApplyTx,
  attachWithdrawAppliesTx,
  cancelWithdrawApplyTx,
  countApprovedUnbatchedApplies,
  ensureUserWalletTx,
  failWithdrawApplyTx,
  findRejectedOrderIdsTx,
  findWithdrawApplyByIdempotencyKey,
  findWithdrawApplyByIdempotencyKeyTx,
  insertWithdrawApplyIgnoreTx,
  insertWithdrawBatchIgnoreTx,
  listApprovedUnbatchedAppliesTx,
  listPendingWalletRecordsTx,
  listWalletMismatches,
  listWithdrawAppliesByBatch,
  listWithdrawals,
  lockUserWalletTx,
  lockWithdrawApplyTx,
  lockWithdrawBatchByNoTx,
  markWalletRecordsAvailableTx,
  markWalletRecordsCanceledTx,
  moveAvailableToFrozenTx,
  moveFrozenToAvailableTx,
  moveFrozenToWithdrawnTx,
  movePendingToAvailableTx,
  listWithdrawBatches,
  payWithdrawApplyTx,
  readUserWallet,
  readShadowReportData,
  readWalletRecords,
  readWalletUsers,
  readWithdrawApplyById,
  readWithdrawBatchById,
  readWithdrawBatchByNo,
  refreshWithdrawBatchTotalsTx,
  subtractWalletPendingTx,
  type UserWalletRow,
  type WalletRecordRow,
  type WithdrawApplyRow,
  type WithdrawBatchRow,
} from '../data/wallet.js'
import logger from '../utils/logger.js'
import {
  decryptPayoutAccount,
  decryptRealName,
  encryptPayoutAccount,
  encryptRealName,
  maskAlipayAccount,
  maskRealName,
} from '../utils/referralCrypto.js'
import { PAY_METHOD_LABELS } from '../utils/customerImport.js'
import { beijingDateKey, isWithdrawBatchDayKey, parseWithdrawBatchDays } from '../utils/referralTime.js'
import { withReferralJob, type ReferralJobResult } from './referralJob.js'
import { checkShadowRecords } from '../utils/referralShadow.js'

const SETTLE_BATCH_SIZE = 500
const BATCH_ATTACH_SIZE = 200
const DEFAULT_WITHDRAW_MIN_CENTS = 10000
const DEFAULT_NODE2_WINDOW_DAYS = 90

const toInt = (value: unknown, fallback = 0): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback
}

const centsToYuan = (cents: number): string => (cents / 100).toFixed(2)

const newId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, '')}`

const newIdempotencyKey = (prefix: string): string => `${prefix}_${randomUUID()}`

interface WalletSettings {
  withdrawMinCents: number
  withdrawBatchDays: string
  node2WindowDays: number
}

async function loadWalletSettings(): Promise<WalletSettings> {
  const row = await getReferralSettings()
  const minCents = toInt(row?.withdrawMinCents, DEFAULT_WITHDRAW_MIN_CENTS)
  return {
    withdrawMinCents: minCents > 0 ? minCents : DEFAULT_WITHDRAW_MIN_CENTS,
    withdrawBatchDays: row?.withdrawBatchDays || '10,25',
    node2WindowDays:
      toInt(row?.node2WindowDays, DEFAULT_NODE2_WINDOW_DAYS) || DEFAULT_NODE2_WINDOW_DAYS,
  }
}

function walletView(row: UserWalletRow | null, userId: string): Record<string, unknown> {
  const availableCents = toInt(row?.availableCents)
  const pendingCents = toInt(row?.pendingCents)
  const frozenCents = toInt(row?.frozenCents)
  const withdrawnCents = toInt(row?.withdrawnCents)
  return {
    userId,
    availableCents,
    pendingCents,
    frozenCents,
    withdrawnCents,
    availableYuan: centsToYuan(availableCents),
    pendingYuan: centsToYuan(pendingCents),
    frozenYuan: centsToYuan(frozenCents),
    withdrawnYuan: centsToYuan(withdrawnCents),
    updatedAt: row?.updatedAt ?? null,
  }
}

function recordView(
  row: WalletRecordRow & { phone?: string; name?: string },
  includeSnapshot = false
): Record<string, unknown> {
  const amountCents = toInt(row.amountCents)
  return {
    id: row.id,
    userId: row.userId,
    type: row.type,
    direction: toInt(row.direction, 1),
    amountCents,
    amountYuan: centsToYuan(amountCents),
    status: row.status,
    settleDate: row.settleDate,
    orderId: row.orderId,
    inviteeId: row.inviteeId,
    inviteRelationId: row.inviteRelationId,
    rateBps: toInt(row.rateBps),
    isShadow: Boolean(Number(row.isShadow)),
    remark: row.remark,
    createdAt: row.createdAt,
    phone: row.phone,
    name: row.name,
    ...(includeSnapshot ? { calcSnapshot: row.calcSnapshot ?? null } : {}),
  }
}

function withdrawalView(
  row: WithdrawApplyRow & { phone?: string; name?: string }
): Record<string, unknown> {
  const amountCents = toInt(row.amountCents)
  return {
    id: row.id,
    userId: row.userId,
    amountCents,
    amountYuan: centsToYuan(amountCents),
    status: row.status,
    customerId: row.customerId,
    payMethod: row.payMethodSnapshot,
    accountName: row.accountNameSnapshot,
    accountNoMasked: row.accountNoMasked,
    batchId: row.batchId,
    appliedAt: row.appliedAt,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    paidAt: row.paidAt,
    voucherUrl: row.voucherUrl,
    failReason: row.failReason,
    phone: row.phone,
    name: row.name,
  }
}

function batchView(row: WithdrawBatchRow): Record<string, unknown> {
  const totalCents = toInt(row.totalCents)
  return {
    id: row.id,
    batchNo: row.batchNo,
    settleDate: row.settleDate,
    totalCents,
    totalYuan: centsToYuan(totalCents),
    userCount: toInt(row.userCount),
    status: row.status,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    exportedAt: row.exportedAt,
    completedAt: row.completedAt,
  }
}

function assertIdempotencyKey(value: unknown, label: string): string {
  const key = String(value ?? '').trim()
  if (!/^[A-Za-z0-9:_-]{8,120}$/.test(key)) {
    throwBadRequest(`${label}格式不合法`)
  }
  return key
}

function assertAmount(amountCents: unknown): number {
  const amount = Number(amountCents)
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throwBadRequest('金额必须为正整数分')
  }
  return amount
}

function assertDateKey(value: unknown, label: string): string {
  const key = String(value ?? '').trim()
  const parsed = new Date(`${key}T00:00:00Z`)
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(key) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== key
  ) {
    throwBadRequest(`${label}格式应为 YYYY-MM-DD`)
  }
  return key
}

async function settlePendingRecords(runKey: string): Promise<{
  settled: number
  canceled: number
}> {
  let settled = 0
  let canceled = 0

  for (;;) {
    const result = await withTransaction(async (conn) => {
      const rows = await listPendingWalletRecordsTx(conn, runKey, SETTLE_BATCH_SIZE)
      if (rows.length === 0) return { done: true, settled: 0, canceled: 0 }

      const orderIds = Array.from(new Set(rows.map((row) => row.orderId).filter(Boolean)))
      const rejectedOrderIds = await findRejectedOrderIdsTx(conn, orderIds)
      const canceledRows = rows.filter(
        (row) => row.orderId && rejectedOrderIds.has(row.orderId)
      )
      const settleRows = rows.filter(
        (row) => !row.orderId || !rejectedOrderIds.has(row.orderId)
      )

      if (canceledRows.length > 0) {
        await markWalletRecordsCanceledTx(
          conn,
          canceledRows.map((row) => row.id)
        )
        const byUser = new Map<string, number>()
        for (const row of canceledRows) {
          byUser.set(row.userId, (byUser.get(row.userId) ?? 0) + toInt(row.amountCents))
        }
        for (const [userId, amountCents] of byUser) {
          await ensureUserWalletTx(conn, userId)
          await subtractWalletPendingTx(conn, userId, amountCents)
        }
      }

      if (settleRows.length > 0) {
        await markWalletRecordsAvailableTx(
          conn,
          settleRows.map((row) => row.id)
        )
        const byUser = new Map<string, number>()
        for (const row of settleRows) {
          byUser.set(row.userId, (byUser.get(row.userId) ?? 0) + toInt(row.amountCents))
        }
        for (const [userId, amountCents] of byUser) {
          await ensureUserWalletTx(conn, userId)
          await movePendingToAvailableTx(conn, userId, amountCents)
        }
      }

      return { done: false, settled: settleRows.length, canceled: canceledRows.length }
    })

    if (result.done) break
    settled += result.settled
    canceled += result.canceled
  }

  return { settled, canceled }
}

async function createWithdrawBatch(
  settleDate: string,
  operator: string
): Promise<Record<string, unknown>> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(settleDate)) {
    throwBadRequest('结算日期格式应为 YYYY-MM-DD')
  }
  const settings = await loadWalletSettings()
  const batchDays = parseWithdrawBatchDays(settings.withdrawBatchDays)
  if (!isWithdrawBatchDayKey(settleDate, batchDays)) {
    throwBadRequest('当前日期不是提现批次日')
  }

  const batchNo = `WB${settleDate.replace(/-/g, '')}`
  const existing = await readWithdrawBatchByNo(batchNo)
  if (!existing && (await countApprovedUnbatchedApplies()) === 0) {
    return { created: false, reason: 'NO_APPLIES', batch: null, attached: 0 }
  }

  return withTransaction(async (conn) => {
    const inserted = await insertWithdrawBatchIgnoreTx(conn, {
      id: newId('wb'),
      batchNo,
      settleDate,
      createdBy: operator,
    })
    const batch = await lockWithdrawBatchByNoTx(conn, batchNo)
    if (!batch) throw new Error(`提现批次 ${batchNo} 写入后不可见`)

    let attached = 0
    for (;;) {
      const rows = await listApprovedUnbatchedAppliesTx(conn, BATCH_ATTACH_SIZE)
      if (rows.length === 0) break
      const affected = await attachWithdrawAppliesTx(
        conn,
        batch.id,
        rows.map((row) => row.id)
      )
      attached += affected
      if (affected === 0) break
    }

    const totals = await refreshWithdrawBatchTotalsTx(conn, batch.id)
    return {
      created: inserted,
      batch: batchView({
        ...batch,
        totalCents: totals.totalCents,
        userCount: totals.userCount,
      }),
      attached,
      totals,
    }
  })
}

export const walletService = {
  async getMyWallet(userId: string): Promise<Record<string, unknown>> {
    const [wallet, level, settings] = await Promise.all([
      readUserWallet(userId),
      getUserLevel(userId),
      loadWalletSettings(),
    ])
    return {
      ...walletView(wallet, userId),
      level: {
        currentLevelCode: level?.currentLevelCode || '',
        maxLevelCode: level?.maxLevelCode || '',
        commissionRateBps: toInt(level?.commissionRateBps),
        prepayBonusPoints: toInt(level?.prepayBonusPoints),
        prepayFrozen: Boolean(Number(level?.prepayFrozen)),
        frozenReason: level?.frozenReason || '',
      },
      withdraw: {
        enabled: referralFlags.withdrawEnabled,
        minCents: settings.withdrawMinCents,
        minYuan: centsToYuan(settings.withdrawMinCents),
        batchDays: settings.withdrawBatchDays,
      },
    }
  },

  async listMyWalletRecords(params: {
    userId: string
    type?: string
    status?: string
    startDate?: string
    endDate?: string
    page: number
    pageSize: number
  }): Promise<{ list: Array<Record<string, unknown>>; total: number }> {
    const { list, total } = await readWalletRecords({
      userId: params.userId,
      type: params.type,
      status: params.status,
      startDate: params.startDate,
      endDate: params.endDate,
      page: params.page,
      pageSize: params.pageSize,
    })
    return { list: list.map((row) => recordView(row)), total }
  },

  async listMyWithdrawals(params: {
    userId: string
    page: number
    pageSize: number
  }): Promise<{ list: Array<Record<string, unknown>>; total: number }> {
    const { list, total } = await listWithdrawals({
      userId: params.userId,
      page: params.page,
      pageSize: params.pageSize,
    })
    return { list: list.map(withdrawalView), total }
  },

  /**
   * 提现申请：实名通过 + 最低金额 + 可用余额校验，
   * 申请落库与 available→frozen 在同一事务，幂等键防止重复冻结。
   */
  async applyWithdraw(input: {
    userId: string
    amountCents: number
    idempotencyKey: string
  }): Promise<Record<string, unknown>> {
    if (!referralFlags.withdrawEnabled) {
      throwBadRequest('提现功能暂未开放')
    }
    const amountCents = assertAmount(input.amountCents)
    const idempotencyKey = assertIdempotencyKey(input.idempotencyKey, '提现幂等键')

    const settings = await loadWalletSettings()
    if (amountCents < settings.withdrawMinCents) {
      throwBadRequest(`单笔提现不能低于 ${centsToYuan(settings.withdrawMinCents)} 元`)
    }

    const existing = await findWithdrawApplyByIdempotencyKey(idempotencyKey)
    if (existing) {
      if (existing.userId !== input.userId || toInt(existing.amountCents) !== amountCents) {
        throwConflict('提现幂等键已被占用')
      }
      return withdrawalView(existing)
    }

    const verification = await findVerificationByUser(input.userId)
    if (!verification || verification.status !== 'approved') {
      throwBadRequest('请先完成实名认证并通过审核')
    }
    const customer = await readCustomerByTeamUserId(input.userId)
    const alipayAccount = (customer?.alipayAccount || '').trim()
    const contactName = customer?.contactName.trim() || ''
    if (!customer || !alipayAccount || !contactName) {
      throwBadRequest('请先在收款信息中填写支付宝账号和收款人姓名')
    }
    if (customer.payMethod !== 'alipay') {
      throwBadRequest('提现仅支持支付宝收款账户，请先在收款信息中修改收款方式')
    }

    const apply = await withTransaction(async (conn) => {
      await ensureUserWalletTx(conn, input.userId)
      const wallet = await lockUserWalletTx(conn, input.userId)
      const availableCents = toInt(wallet?.availableCents)
      if (availableCents < amountCents) {
        throwBadRequest('可提现余额不足')
      }

      const inserted = await insertWithdrawApplyIgnoreTx(conn, {
        id: newId('wd'),
        userId: input.userId,
        amountCents,
        customerId: customer.id,
        payMethodSnapshot: PAY_METHOD_LABELS.alipay,
        accountNameSnapshot: maskRealName(contactName),
        accountNoMasked: maskAlipayAccount(alipayAccount),
        accountNoEnc: encryptPayoutAccount(alipayAccount),
        accountNameEnc: encryptRealName(contactName),
        idempotencyKey,
      })
      if (!inserted) {
        const raced = await findWithdrawApplyByIdempotencyKeyTx(conn, idempotencyKey)
        if (!raced) throwConflict('提现申请冲突，请重试')
        if (raced.userId !== input.userId || toInt(raced.amountCents) !== amountCents) {
          throwConflict('提现幂等键已被占用')
        }
        return raced
      }

      await moveAvailableToFrozenTx(conn, input.userId, amountCents)
      const created = await findWithdrawApplyByIdempotencyKeyTx(conn, idempotencyKey)
      if (!created) throw new Error('提现申请写入后不可见')
      return created
    })

    return withdrawalView(apply)
  },

  async listAdminWithdrawals(params: {
    status?: string
    keyword?: string
    page: number
    pageSize: number
  }): Promise<{ list: Array<Record<string, unknown>>; total: number }> {
    const { list, total } = await listWithdrawals(params)
    return { list: list.map(withdrawalView), total }
  },

  async revealWithdrawAccount(id: string): Promise<Record<string, unknown>> {
    const row = await readWithdrawApplyById(id)
    if (!row) throwNotFound('提现申请不存在')
    if (!row.accountNoEnc || !row.accountNameEnc) {
      throwNotFound('收款账号密文缺失，无法查看')
    }
    const amountCents = toInt(row.amountCents)
    return {
      withdrawalId: row.id,
      userId: row.userId,
      payMethod: row.payMethodSnapshot,
      accountName: decryptRealName(row.accountNameEnc),
      accountNo: decryptPayoutAccount(row.accountNoEnc),
      amountCents,
      amountYuan: centsToYuan(amountCents),
      status: row.status,
    }
  },

  async approveWithdraw(id: string, adminId: string): Promise<Record<string, unknown>> {
    return withTransaction(async (conn) => {
      const apply = await lockWithdrawApplyTx(conn, id)
      if (!apply) throwNotFound('提现申请不存在')
      if (apply.status === 'approved' || apply.status === 'paid') return withdrawalView(apply)
      if (apply.status !== 'applied') throwBadRequest('当前状态不可审核通过')

      const affected = await approveWithdrawApplyTx(conn, id, adminId)
      if (affected === 0) throwConflict('申请状态已变化，请刷新后重试')
      return withdrawalView({
        ...apply,
        status: 'approved',
        reviewedBy: adminId,
        reviewedAt: new Date(),
      })
    })
  },

  async rejectWithdraw(
    id: string,
    adminId: string,
    reason: string
  ): Promise<Record<string, unknown>> {
    const failReason = String(reason ?? '').trim()
    if (!failReason) throwBadRequest('驳回原因不能为空')
    if (failReason.length > 500) throwBadRequest('驳回原因不能超过 500 字')

    return withTransaction(async (conn) => {
      const apply = await lockWithdrawApplyTx(conn, id)
      if (!apply) throwNotFound('提现申请不存在')
      if (apply.status === 'canceled') return withdrawalView(apply)
      if (apply.status !== 'applied') throwBadRequest('当前状态不可驳回')

      const affected = await cancelWithdrawApplyTx(conn, id, adminId, failReason)
      if (affected === 0) throwConflict('申请状态已变化，请刷新后重试')

      await ensureUserWalletTx(conn, apply.userId)
      await moveFrozenToAvailableTx(conn, apply.userId, toInt(apply.amountCents))
      return withdrawalView({
        ...apply,
        status: 'canceled',
        reviewedBy: adminId,
        reviewedAt: new Date(),
        failReason,
      })
    })
  },

  async markWithdrawPaid(
    id: string,
    adminId: string,
    voucherUrl: string
  ): Promise<Record<string, unknown>> {
    const voucher = String(voucherUrl ?? '').trim()
    if (!voucher) throwBadRequest('打款凭证不能为空')
    if (voucher.length > 1000) throwBadRequest('打款凭证地址不能超过 1000 字符')

    return withTransaction(async (conn) => {
      const apply = await lockWithdrawApplyTx(conn, id)
      if (!apply) throwNotFound('提现申请不存在')
      if (apply.status === 'paid') return withdrawalView(apply)
      if (apply.status !== 'approved') throwBadRequest('仅审核通过的申请可标记打款')

      const affected = await payWithdrawApplyTx(conn, id, adminId, voucher)
      if (affected === 0) throwConflict('申请状态已变化，请刷新后重试')

      await ensureUserWalletTx(conn, apply.userId)
      await moveFrozenToWithdrawnTx(conn, apply.userId, toInt(apply.amountCents))
      return withdrawalView({
        ...apply,
        status: 'paid',
        reviewedBy: adminId,
        paidAt: new Date(),
        voucherUrl: voucher,
      })
    })
  },

  async markWithdrawFailed(
    id: string,
    adminId: string,
    failReason: string
  ): Promise<Record<string, unknown>> {
    const reason = String(failReason ?? '').trim()
    if (!reason) throwBadRequest('打款失败原因不能为空')
    if (reason.length > 500) throwBadRequest('打款失败原因不能超过 500 字')

    return withTransaction(async (conn) => {
      const apply = await lockWithdrawApplyTx(conn, id)
      if (!apply) throwNotFound('提现申请不存在')
      if (apply.status === 'failed') return withdrawalView(apply)
      if (apply.status !== 'approved') throwBadRequest('仅审核通过的申请可标记失败')

      const affected = await failWithdrawApplyTx(conn, id, adminId, reason)
      if (affected === 0) throwConflict('申请状态已变化，请刷新后重试')

      await ensureUserWalletTx(conn, apply.userId)
      await moveFrozenToAvailableTx(conn, apply.userId, toInt(apply.amountCents))
      return withdrawalView({
        ...apply,
        status: 'failed',
        reviewedBy: adminId,
        reviewedAt: new Date(),
        failReason: reason,
      })
    })
  },

  /**
   * 管理员手工调账：只允许调整 available，必须留原因与操作人；
   * 流水与余额同事务写入，幂等键重复时拒绝而不是二次入账。
   */
  async adjustWallet(input: {
    userId: string
    amountCents: number
    reason: string
    adminId: string
    idempotencyKey?: string
  }): Promise<Record<string, unknown>> {
    const userId = String(input.userId ?? '').trim()
    if (!userId) throwBadRequest('缺少用户 ID')
    const amountCents = Number(input.amountCents)
    if (!Number.isSafeInteger(amountCents) || amountCents === 0) {
      throwBadRequest('调账金额必须为非零整数分')
    }
    const reason = String(input.reason ?? '').trim()
    if (!reason) throwBadRequest('调账原因不能为空')
    if (reason.length > 500) throwBadRequest('调账原因不能超过 500 字')
    const suppliedKey = input.idempotencyKey
      ? assertIdempotencyKey(input.idempotencyKey, '调账幂等键')
      : ''
    if (suppliedKey.length > 111) {
      throwBadRequest('调账幂等键过长')
    }
    const idempotencyKey = suppliedKey ? `adjust:${suppliedKey}` : newIdempotencyKey('adjust')

    return withTransaction(async (conn) => {
      await ensureUserWalletTx(conn, userId)
      await lockUserWalletTx(conn, userId)

      const inserted = await insertWalletRecordIgnoreTx(conn, {
        id: newId('wr'),
        userId,
        type: 'admin_adjust',
        amountCents: Math.abs(amountCents),
        direction: amountCents > 0 ? 1 : -1,
        status: 'available',
        settleDate: null,
        orderId: '',
        rateBps: 0,
        isShadow: false,
        idempotencyKey,
        remark: reason,
        createdBy: input.adminId,
        calcSnapshot: { reason, amountCents },
      })
      if (!inserted) {
        throwConflict('调账幂等键已使用')
      }

      await adjustWalletAvailableTx(conn, userId, amountCents)
      const wallet = await lockUserWalletTx(conn, userId)
      return {
        applied: true,
        idempotencyKey,
        amountCents,
        wallet: walletView(wallet, userId),
      }
    })
  },

  async listAdminWalletUsers(params: {
    keyword?: string
    page: number
    pageSize: number
  }): Promise<{ list: Array<Record<string, unknown>>; total: number }> {
    const { list, total } = await readWalletUsers(params)
    return {
      list: list.map((row) => ({
        ...walletView(row, row.userId),
        phone: row.phone,
        name: row.name,
      })),
      total,
    }
  },

  async listAdminWalletRecords(params: {
    userId?: string
    type?: string
    status?: string
    keyword?: string
    startDate?: string
    endDate?: string
    includeShadow?: boolean
    page: number
    pageSize: number
  }): Promise<{ list: Array<Record<string, unknown>>; total: number }> {
    const { list, total } = await readWalletRecords(params)
    return { list: list.map((row) => recordView(row, true)), total }
  },

  async listAdminWithdrawBatches(params: {
    page: number
    pageSize: number
  }): Promise<{ list: Array<Record<string, unknown>>; total: number }> {
    const { list, total } = await listWithdrawBatches(params)
    return { list: list.map(batchView), total }
  },

  async getWithdrawBatch(id: string): Promise<Record<string, unknown>> {
    const batch = await readWithdrawBatchById(id)
    if (!batch) throwNotFound('提现批次不存在')
    const items = await listWithdrawAppliesByBatch(batch.id)
    return {
      batch: batchView(batch),
      items: items.map(withdrawalView),
    }
  },

  async createWithdrawBatch(settleDate: string, adminId: string): Promise<Record<string, unknown>> {
    return createWithdrawBatch(settleDate, adminId)
  },

  async runWalletSettle(runKey: string = beijingDateKey()): Promise<ReferralJobResult> {
    return withReferralJob('wallet_settle', runKey, async () => {
      const result = await settlePendingRecords(runKey)
      return { settleDate: runKey, ...result }
    })
  },

  async runNode2Expiry(runKey: string = beijingDateKey()): Promise<ReferralJobResult> {
    return withReferralJob('node2_expiry', runKey, async () => {
      const settings = await loadWalletSettings()
      const expired = await expireNode2Waiting(settings.node2WindowDays)
      return { expired, windowDays: settings.node2WindowDays }
    })
  },

  async getReconciliation(limit = 200): Promise<Record<string, unknown>> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit) || 200, 1), 500)
    const mismatches = await listWalletMismatches(safeLimit)
    return { mismatchCount: mismatches.length, mismatches }
  },

  async getShadowReport(params: {
    startDate?: string
    endDate?: string
    limit?: number
  }): Promise<Record<string, unknown>> {
    const endDate = params.endDate
      ? assertDateKey(params.endDate, '结束日期')
      : beijingDateKey()
    const startDate = params.startDate
      ? assertDateKey(params.startDate, '开始日期')
      : beijingDateKey(
          new Date(new Date(`${endDate}T00:00:00Z`).getTime() - 13 * 24 * 60 * 60 * 1000)
        )
    const days = Math.round(
      (new Date(`${endDate}T00:00:00Z`).getTime() -
        new Date(`${startDate}T00:00:00Z`).getTime()) /
        (24 * 60 * 60 * 1000)
    )
    if (days < 0) throwBadRequest('开始日期不能晚于结束日期')
    if (days > 62) throwBadRequest('单次核验区间不能超过 62 天')

    const limit = Math.min(Math.max(Math.trunc(Number(params.limit)) || 2000, 1), 5000)
    const data = await readShadowReportData({ startDate, endDate, limit })
    const check = checkShadowRecords(data.shadowRecords)
    const shadowAmountCents = data.shadowRecords.reduce((sum, row) => sum + row.amountCents, 0)
    const shadowModeActive = referralFlags.shareEnabled && referralFlags.shareMode === 'shadow'
    const status =
      check.mismatches.length > 0
        ? 'mismatch'
        : shadowModeActive && data.liveModeCount > 0
          ? 'live_detected'
          : data.shadowRecords.length === 0
            ? 'no_data'
            : 'ok'

    return {
      startDate,
      endDate,
      mode: referralFlags.shareMode,
      shareEnabled: referralFlags.shareEnabled,
      status,
      recordCount: data.shadowRecords.length,
      amountCents: shadowAmountCents,
      checkedCount: check.checked,
      mismatchCount: check.mismatches.length,
      mismatches: check.mismatches,
      liveModeCount: data.liveModeCount,
      liveModeRecords: data.liveModeRecords,
      truncated: data.shadowRecords.length >= limit,
    }
  },

  async runReconcile(runKey: string = beijingDateKey()): Promise<ReferralJobResult> {
    return withReferralJob('wallet_reconcile', runKey, async () => {
      const mismatches = await listWalletMismatches()
      if (mismatches.length > 0) {
        logger.error('[referral] 钱包对账不平', {
          count: mismatches.length,
          sample: mismatches.slice(0, 5),
        })
      }
      return { mismatchCount: mismatches.length, mismatches }
    })
  },

  async runWithdrawBatchGenerate(runKey: string = beijingDateKey()): Promise<ReferralJobResult> {
    if (!referralFlags.withdrawEnabled) {
      return { skipped: true, stats: { disabled: true } }
    }
    const settings = await loadWalletSettings()
    if (!isWithdrawBatchDayKey(runKey, parseWithdrawBatchDays(settings.withdrawBatchDays))) {
      return { skipped: true, stats: { settleDate: runKey, reason: 'NOT_BATCH_DAY' } }
    }
    // 空跑不占用当日幂等键：当日后续审核通过的申请仍能由下一个调度周期生成批次
    if ((await countApprovedUnbatchedApplies()) === 0) {
      return { skipped: true, stats: { settleDate: runKey, reason: 'NO_APPLIES' } }
    }
    return withReferralJob('withdraw_batch_generate', runKey, async () => {
      const result = await createWithdrawBatch(runKey, 'system')
      return { settleDate: runKey, ...result }
    })
  },
}