import type { Request, Response } from 'express'
import { throwBadRequest } from '@promo/shared'
import { asyncHandler, sendPagination, sendSuccess } from '../utils/response.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { buildAuditDetail } from '../utils/auditDetail.js'
import { walletService } from '../services/WalletService.js'
import { levelService } from '../services/LevelService.js'
import { referralService } from '../services/ReferralService.js'

const WITHDRAW_STATUSES = new Set(['applied', 'approved', 'paid', 'failed', 'canceled'])
const WALLET_RECORD_TYPES = new Set([
  'invite_node1',
  'invite_node2',
  'referral_share',
  'referral_reversal',
  'admin_adjust',
])
const WALLET_RECORD_STATUSES = new Set(['pending', 'available', 'canceled'])

function readDate(value: unknown, label: string): string | undefined {
  const text = String(value ?? '').trim()
  if (!text) return undefined
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throwBadRequest(`${label}格式应为 YYYY-MM-DD`)
  }
  return text
}

function readStatus(value: unknown, allowed: Set<string>, label: string): string {
  const status = String(value ?? '').trim()
  if (status && !allowed.has(status)) {
    throwBadRequest(`${label}不合法`)
  }
  return status
}

export const adminListWalletUsers = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const page = parsePage(req.query.page)
    const pageSize = parsePageSize(req.query.pageSize, 20)
    const { list, total } = await walletService.listAdminWalletUsers({
      keyword: String(req.query.keyword ?? '').trim() || undefined,
      page,
      pageSize,
    })
    sendPagination(res, list, total, page, pageSize)
  }
)

export const adminListWalletRecords = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const page = parsePage(req.query.page)
    const pageSize = parsePageSize(req.query.pageSize, 20)
    const type = readStatus(req.query.type, WALLET_RECORD_TYPES, '流水类型')
    const status = readStatus(req.query.status, WALLET_RECORD_STATUSES, '流水状态')
    const { list, total } = await walletService.listAdminWalletRecords({
      userId: String(req.query.userId ?? '').trim() || undefined,
      type: type || undefined,
      status: status || undefined,
      keyword: String(req.query.keyword ?? '').trim() || undefined,
      startDate: readDate(req.query.startDate, '开始日期'),
      endDate: readDate(req.query.endDate, '结束日期'),
      includeShadow: ['1', 'true', 'yes'].includes(String(req.query.includeShadow ?? '').toLowerCase()),
      page,
      pageSize,
    })
    sendPagination(res, list, total, page, pageSize)
  }
)

export const adminListWithdrawals = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const page = parsePage(req.query.page)
    const pageSize = parsePageSize(req.query.pageSize, 20)
    const status = readStatus(req.query.status, WITHDRAW_STATUSES, '提现状态')
    const { list, total } = await walletService.listAdminWithdrawals({
      status: status || undefined,
      keyword: String(req.query.keyword ?? '').trim() || undefined,
      page,
      pageSize,
    })
    sendPagination(res, list, total, page, pageSize)
  }
)

export const adminRevealWithdrawalAccount = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.id ?? '')
    const data = await walletService.revealWithdrawAccount(id)
    await logAdminOperation(req, {
      operationType: 'view',
      targetType: 'referral',
      targetId: id,
      targetName: `提现收款账号 ${id}`,
      reason: '查看提现完整收款账号',
      detail: buildAuditDetail({
        summary: '查看提现收款账号',
        meta: {
          userId: String(data.userId),
          amountCents: Number(data.amountCents),
        },
      }),
    })
    sendSuccess(res, data, '获取成功')
  }
)

export const adminApproveWithdrawal = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.id ?? '')
    const data = await walletService.approveWithdraw(id, req.user?.id || '')
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'referral',
      targetId: id,
      targetName: `提现申请 ${id}`,
      reason: '提现审核通过',
      detail: buildAuditDetail({
        summary: '提现审核通过',
        meta: { amountCents: Number(data.amountCents), userId: String(data.userId) },
      }),
    })
    sendSuccess(res, data, '已审核通过')
  }
)

export const adminRejectWithdrawal = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.id ?? '')
    const reason = String(req.body?.reason ?? '').trim()
    const data = await walletService.rejectWithdraw(id, req.user?.id || '', reason)
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'referral',
      targetId: id,
      targetName: `提现申请 ${id}`,
      reason,
      detail: buildAuditDetail({
        summary: '提现申请驳回',
        meta: { amountCents: Number(data.amountCents), userId: String(data.userId) },
      }),
    })
    sendSuccess(res, data, '已驳回')
  }
)

export const adminMarkWithdrawalPaid = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.id ?? '')
    const voucherUrl = String(req.body?.voucherUrl ?? '').trim()
    const data = await walletService.markWithdrawPaid(id, req.user?.id || '', voucherUrl)
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'referral',
      targetId: id,
      targetName: `提现申请 ${id}`,
      reason: '提现打款完成',
      detail: buildAuditDetail({
        summary: '提现打款完成',
        meta: {
          amountCents: Number(data.amountCents),
          userId: String(data.userId),
          voucherUrl,
        },
      }),
    })
    sendSuccess(res, data, '已标记打款')
  }
)

export const adminMarkWithdrawalFailed = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.id ?? '')
    const reason = String(req.body?.failReason ?? '').trim()
    const data = await walletService.markWithdrawFailed(id, req.user?.id || '', reason)
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'referral',
      targetId: id,
      targetName: `提现申请 ${id}`,
      reason,
      detail: buildAuditDetail({
        summary: '提现打款失败',
        meta: { amountCents: Number(data.amountCents), userId: String(data.userId) },
      }),
    })
    sendSuccess(res, data, '已标记失败，金额已退回可用余额')
  }
)

export const adminAdjustWallet = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = String(req.params.userId ?? '').trim()
    const amountCents = Number(req.body?.amountCents)
    const reason = String(req.body?.reason ?? '').trim()
    const idempotencyKey = String(req.body?.idempotencyKey ?? '').trim() || undefined
    const data = await walletService.adjustWallet({
      userId,
      amountCents,
      reason,
      adminId: req.user?.id || '',
      idempotencyKey,
    })
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'referral',
      targetId: userId,
      targetName: `钱包调账 ${userId}`,
      reason,
      detail: buildAuditDetail({
        summary: '手工调账',
        meta: { amountCents, idempotencyKey: String(data.idempotencyKey) },
      }),
    })
    sendSuccess(res, data, '调账完成')
  }
)

export const adminListWithdrawBatches = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const page = parsePage(req.query.page)
    const pageSize = parsePageSize(req.query.pageSize, 20)
    const { list, total } = await walletService.listAdminWithdrawBatches({ page, pageSize })
    sendPagination(res, list, total, page, pageSize)
  }
)

export const adminGetWithdrawBatch = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const data = await walletService.getWithdrawBatch(String(req.params.id ?? ''))
    sendSuccess(res, data, '获取成功')
  }
)

export const adminCreateWithdrawBatch = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const settleDate = String(req.body?.settleDate ?? '').trim()
    const data = await walletService.createWithdrawBatch(settleDate, req.user?.id || '')
    await logAdminOperation(req, {
      operationType: 'create',
      targetType: 'referral',
      targetId: String((data.batch as { id?: string } | null)?.id ?? settleDate),
      targetName: `提现批次 ${settleDate}`,
      reason: '生成提现批次',
      detail: buildAuditDetail({
        summary: '生成提现批次',
        meta: {
          settleDate,
          created: data.created ? '是' : '否',
          attached: Number(data.attached),
        },
      }),
    })
    sendSuccess(res, data, data.created ? '批次已生成' : '批次已存在或暂无可归集申请')
  }
)

const JOB_RUNNERS: Record<
  string,
  (runKey?: string) => Promise<{ skipped: boolean; stats: Record<string, unknown> }>
> = {
  observe_check: (runKey) => referralService.runObserveCheck(runKey),
  fraud_check: (runKey) => levelService.runFraudCheck(runKey),
  level_recalc: (runKey) => levelService.runLevelRecalc(runKey),
  wallet_settle: (runKey) => walletService.runWalletSettle(runKey),
  node2_expiry: (runKey) => walletService.runNode2Expiry(runKey),
  withdraw_batch_generate: (runKey) => walletService.runWithdrawBatchGenerate(runKey),
  wallet_reconcile: (runKey) => walletService.runReconcile(runKey),
  invite_event_cleanup: (runKey) => referralService.runInviteEventCleanup(runKey),
}

export const adminRunReferralJob = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const name = String(req.params.name ?? '').trim()
    const runner = JOB_RUNNERS[name]
    if (!runner) throwBadRequest('未知任务')
    const runKey = String(req.body?.runKey ?? '').trim()
    if (runKey && !/^[A-Za-z0-9_-]{1,64}$/.test(runKey)) {
      throwBadRequest('runKey 格式不合法')
    }
    const result = await runner(runKey || undefined)
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'referral',
      targetId: name,
      targetName: `拉新任务 ${name}`,
      reason: '手动补跑任务',
      detail: buildAuditDetail({
        summary: '手动补跑拉新任务',
        meta: {
          job: name,
          runKey: runKey || '默认',
          skipped: result.skipped ? '是' : '否',
        },
      }),
    })
    sendSuccess(res, { job: name, ...result }, result.skipped ? '任务已跳过' : '任务执行完成')
  }
)

export const adminGetReconciliation = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const limit = Number.parseInt(String(req.query.limit ?? '200'), 10)
    const data = await walletService.getReconciliation(Number.isFinite(limit) ? limit : 200)
    sendSuccess(res, data, '获取成功')
  }
)

export const adminGetShadowReport = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined
    const limit = Number.parseInt(String(req.query.limit ?? '2000'), 10)
    const data = await walletService.getShadowReport({
      startDate,
      endDate,
      limit: Number.isFinite(limit) ? limit : 2000,
    })
    sendSuccess(res, data, '获取成功')
  }
)