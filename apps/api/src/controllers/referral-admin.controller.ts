import type { Request, Response } from 'express'
import { throwBadRequest } from '@promo/shared'
import { asyncHandler, sendPagination, sendSuccess } from '../utils/response.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { buildAuditDetail } from '../utils/auditDetail.js'
import { referralService } from '../services/ReferralService.js'

const VERIFICATION_STATUSES = new Set(['pending', 'approved', 'rejected'])
const RELATION_STATUSES = new Set(['pending_verify', 'active', 'frozen', 'invalid'])

function readPage(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
}

function readPageSize(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return 20
  return Math.min(parsed, 100)
}

export const adminListReferralLevels = asyncHandler(
  async (_req: Request, res: Response): Promise<void> => {
    const list = await referralService.listAdminLevels()
    sendSuccess(res, { list }, '获取成功')
  }
)

export const adminUpdateReferralLevels = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const levels = await referralService.updateAdminLevels(req.body?.levels)
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'referral',
      targetId: 'levels',
      targetName: '拉新等级配置',
      reason: '更新等级配置',
      detail: buildAuditDetail({
        summary: '更新等级配置',
        meta: { levels: levels.map((row) => `${row.levelCode}:${row.commissionRateBps}`).join(',') },
      }),
    })
    sendSuccess(res, { list: levels }, '等级配置已保存')
  }
)

export const adminGetReferralSettings = asyncHandler(
  async (_req: Request, res: Response): Promise<void> => {
    const settings = await referralService.getAdminSettings()
    sendSuccess(res, settings, '获取成功')
  }
)

export const adminUpdateReferralSettings = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const settings = await referralService.updateAdminSettings(req.body, req.user?.id || '')
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'referral',
      targetId: 'settings',
      targetName: '拉新全局参数',
      reason: '更新全局参数',
      detail: buildAuditDetail({
        summary: '更新拉新全局参数',
        meta: {
          node1RewardCents: Number(settings.node1RewardCents),
          node2RewardCents: Number(settings.node2RewardCents),
          withdrawMinCents: Number(settings.withdrawMinCents),
          withdrawBatchDays: String(settings.withdrawBatchDays),
        },
      }),
    })
    sendSuccess(res, settings, '全局参数已保存')
  }
)

export const adminListReferralRelations = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const status = String(req.query.status ?? '').trim()
    if (status && !RELATION_STATUSES.has(status)) {
      throwBadRequest('关系状态不合法')
    }
    const page = readPage(req.query.page)
    const pageSize = readPageSize(req.query.pageSize)
    const { list, total } = await referralService.listAdminRelations({
      status: status || undefined,
      keyword: String(req.query.keyword ?? '').trim() || undefined,
      page,
      pageSize,
    })
    sendPagination(res, list, total, page, pageSize)
  }
)

export const adminFreezeReferralRelation = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const relationId = String(req.params.id ?? '')
    const reason = String(req.body?.reason ?? '').trim()
    const data = await referralService.freezeRelation({
      relationId,
      reason,
      adminId: req.user?.id || '',
    })
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'referral',
      targetId: relationId,
      targetName: `邀请关系 ${relationId}`,
      reason,
      detail: buildAuditDetail({
        summary: '冻结邀请关系后续分成',
        meta: {
          inviterId: String(data.inviterId),
          inviteeId: String(data.inviteeId),
          status: String(data.status),
        },
      }),
    })
    sendSuccess(res, data, '关系已冻结，后续不再产生分成')
  }
)

export const adminUnfreezeReferralRelation = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const relationId = String(req.params.id ?? '')
    const data = await referralService.unfreezeRelation(relationId)
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'referral',
      targetId: relationId,
      targetName: `邀请关系 ${relationId}`,
      reason: '解冻邀请关系',
      detail: buildAuditDetail({
        summary: '解冻邀请关系',
        meta: {
          inviterId: String(data.inviterId),
          inviteeId: String(data.inviteeId),
          status: String(data.status),
        },
      }),
    })
    sendSuccess(res, data, '关系已解冻')
  }
)

export const adminListReferralVerifications = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const status = String(req.query.status ?? '').trim()
    if (status && !VERIFICATION_STATUSES.has(status)) {
      throwBadRequest('实名状态不合法')
    }
    const page = readPage(req.query.page)
    const pageSize = readPageSize(req.query.pageSize)
    const { list, total } = await referralService.listVerifications({ status, page, pageSize })
    sendPagination(res, list, total, page, pageSize)
  }
)

export const adminRevealReferralVerification = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const verificationId = String(req.params.id ?? '')
    const data = await referralService.revealVerification(verificationId)
    await logAdminOperation(req, {
      operationType: 'view',
      targetType: 'referral',
      targetId: data.verificationId,
      targetName: `实名认证 ${data.userId}`,
      reason: '审核查看实名明文',
      detail: buildAuditDetail({
        summary: '查看实名认证敏感信息',
        meta: { userId: data.userId },
      }),
    })
    sendSuccess(res, data, '获取成功')
  }
)

export const adminReviewReferralVerification = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const verificationId = String(req.params.id ?? '')
    const action = String(req.body?.action ?? '')
    if (action !== 'approve' && action !== 'reject') {
      throwBadRequest('审核动作不合法')
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : ''
    const result = await referralService.reviewVerification({
      verificationId,
      action,
      reason,
      adminId: req.user?.id || '',
    })
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'referral',
      targetId: result.verificationId,
      targetName: `实名认证 ${result.userId}`,
      reason,
      detail: buildAuditDetail({
        summary: result.status === 'approved' ? '实名审核通过' : '实名审核驳回',
        meta: {
          userId: result.userId,
          status: result.status,
          node1Granted: result.node1Granted ? '是' : '否',
          node1RewardCents: result.node1RewardCents,
        },
      }),
    })
    sendSuccess(res, result, result.status === 'approved' ? '审核已通过' : '审核已驳回')
  }
)