import type { Request, Response } from 'express'
import { AppError, ErrorCode, HttpStatus } from '@promo/shared'
import { sendPagination, sendSuccess } from '../utils/response.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { formatBeijingDateTime } from '../utils/timezone.js'
import { maskPhone } from '../utils/phone.js'
import logger from '../utils/logger.js'
import {
  countActorReveals,
  countGlobalReveals,
  findLeadForRevoke,
  listLeadSources,
  PII_REVEAL_LIMITS,
  revealLeadPhone,
  revokeLeadSource,
  writePiiAccessLog,
  type RevealFailureReason,
} from '../data/leadSource.js'
import {
  addLeadFollow,
  listLeadFollowLogs,
  revokeLeadInGrowth,
  updateLeadFollowStatus,
} from '../services/growthLeadClient.js'
import { readLeadRoiScope } from './leadRoi.controller.js'

/**
 * AI 获客线索明细（列表 manager / admin 可看，解密仅 admin）。
 *
 * 隐私边界：
 * - 列表只返回掩码号（`138****4400`），不返回 phoneEnc / phoneHash / 明文；
 * - 「查看完整号码」是唯一出口：单条解密 + 必填理由 + 每次写 `lead_pii_access_log` + 限流，
 *   明文只回一次，不落日志、不落前端持久化（前端只在弹窗里显示 30 秒）；
 * - 不提供导出整表号码的能力。
 */

const LEAD_ID_MAX_LENGTH = 64
const PLAINTEXT_VISIBLE_SECONDS = 30

function badRequest(message: string): AppError {
  return new AppError(message, ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
}

function tooManyRequests(message: string): AppError {
  return new AppError(message, 429, 429)
}

/** GET /admin/leads —— 明细列表（时间范围与渠道筛选沿用 ROI 看板的解析规则） */
export async function listLeadSourceHandler(req: Request, res: Response): Promise<void> {
  const scope = readLeadRoiScope(req.query)
  const page = parsePage(req.query.page)
  const pageSize = parsePageSize(req.query.pageSize, 20)
  const followStatus = readOptionalFollowStatus(req.query.followStatus)

  const { list, total } = await listLeadSources({
    from: scope.from,
    to: scope.to,
    channel: scope.channel,
    followStatus,
    page,
    pageSize,
  })

  sendPagination(res, list, total, page, pageSize)
}

/** 失败原因 → 业务提示（不暴露密文、密钥与内部细节） */
const REVEAL_FAILURE_MESSAGE: Record<RevealFailureReason, { message: string; status: number }> = {
  not_found: { message: '线索不存在', status: HttpStatus.NOT_FOUND },
  revoked: { message: '该线索已撤回同意，号码已清除，无法查看', status: HttpStatus.BAD_REQUEST },
  cipher_unavailable: {
    message: '该线索号码已不再留存（注册成功后即清除密文），无法查看完整号码',
    status: HttpStatus.BAD_REQUEST,
  },
  key_unavailable: { message: '解密密钥未配置，暂时无法查看完整号码', status: 503 },
  decrypt_failed: { message: '号码解密失败（密文损坏或密钥版本不匹配）', status: 422 },
}

/** 限流：按 lead_pii_access_log 的实际解密次数计数，超限直接拒绝 */
async function assertRevealRateLimit(actorId: string): Promise<void> {
  const hourAgo = formatBeijingDateTime(new Date(Date.now() - 60 * 60 * 1000))
  const dayAgo = formatBeijingDateTime(new Date(Date.now() - 24 * 60 * 60 * 1000))

  const [hourCount, dayCount, globalCount] = await Promise.all([
    countActorReveals(actorId, hourAgo),
    countActorReveals(actorId, dayAgo),
    countGlobalReveals(dayAgo),
  ])

  if (
    hourCount >= PII_REVEAL_LIMITS.perActorHour ||
    dayCount >= PII_REVEAL_LIMITS.perActorDay
  ) {
    throw tooManyRequests(
      `查看完整号码过于频繁（每小时 ${PII_REVEAL_LIMITS.perActorHour} 次 / 每天 ${PII_REVEAL_LIMITS.perActorDay} 次），请稍后再试`
    )
  }
  if (globalCount >= PII_REVEAL_LIMITS.globalDay) {
    throw tooManyRequests('今日全站解密次数已达上限，请明日再试')
  }
}

/**
 * 查看理由（契约 x-pii-policy.decrypt.requiresReason）：必填，`other` 必须附说明。
 * 口径与 lead_pii_access_log.reason 的枚举一致：回访 / 客诉 / 对账 / other。
 */
const REVEAL_REASONS = new Set(['回访', '客诉', '对账', 'other'])
const REASON_NOTE_MAX_LENGTH = 255

function readRevealReason(body: unknown): { reason: string; reasonNote: string } {
  const payload = (body ?? {}) as { reason?: unknown; reasonNote?: unknown }
  const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
  if (!reason) throw badRequest('请选择查看理由')
  if (!REVEAL_REASONS.has(reason)) throw badRequest('查看理由不合法')

  const noteRaw = typeof payload.reasonNote === 'string' ? payload.reasonNote.trim() : ''
  if (noteRaw.length > REASON_NOTE_MAX_LENGTH) {
    throw badRequest(`补充说明超长（最多 ${REASON_NOTE_MAX_LENGTH} 字）`)
  }
  if (reason === 'other' && !noteRaw) throw badRequest('选择「其他」时必须填写补充说明')

  return { reason, reasonNote: noteRaw }
}

/** POST /admin/leads/:leadId/reveal-phone —— 单条解密（每次必写审计） */
export async function revealLeadPhoneHandler(req: Request, res: Response): Promise<void> {
  const leadId = String(req.params.leadId ?? '').trim()
  if (!leadId || leadId.length > LEAD_ID_MAX_LENGTH) throw badRequest('leadId 参数不合法')

  const actor = req.user
  if (!actor?.id) throw new AppError('未登录或会话已过期', ErrorCode.UNAUTHORIZED, HttpStatus.UNAUTHORIZED)

  // 理由先校验：没有合规理由就不该触发解密与限流计数
  const { reason, reasonNote } = readRevealReason(req.body)

  await assertRevealRateLimit(actor.id)

  const result = await revealLeadPhone(leadId)
  if (!result.ok) {
    const failure = REVEAL_FAILURE_MESSAGE[result.reason]
    if (result.reason === 'key_unavailable' || result.reason === 'decrypt_failed') {
      // 只记 leadId 与原因，禁止记录密文/明文
      logger.warn('[lead_source] 号码解密不可用', { leadId, reason: result.reason })
    }
    throw new AppError(failure.message, failure.status, failure.status)
  }

  await writePiiAccessLog({
    leadId,
    actorId: actor.id,
    actorRole: actor.role,
    action: 'reveal_phone',
    reason,
    reasonNote,
    ip: req.ip ?? '',
    userAgent: String(req.headers['user-agent'] ?? ''),
  })

  logger.info('[lead_source] 查看完整号码', { leadId, actorId: actor.id, reason })

  sendSuccess(
    res,
    {
      leadId,
      phone: result.phone,
      maskedPhone: maskPhone(result.phone),
      visibleSeconds: PLAINTEXT_VISIBLE_SECONDS,
    },
    '已解密，请勿传播或截图留存'
  )
}

/**
 * 撤回/删除原因（管理端必填）。与 `lead_pii_access_log.reason` 的既有枚举分开：
 * 解密理由回答"为什么看号码"，撤回理由回答"凭什么删数据"。
 */
const REVOKE_REASONS = new Set(['用户要求删除', '用户撤回同意', '误留资', 'other'])
const REVOKE_NOTE_MAX_LENGTH = 255

function readRevokeReason(body: unknown): { reason: string; reasonNote: string } {
  const payload = (body ?? {}) as { reason?: unknown; reasonNote?: unknown }
  const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
  if (!reason) throw badRequest('请选择撤回原因')
  if (!REVOKE_REASONS.has(reason)) throw badRequest('撤回原因不合法')

  const noteRaw = typeof payload.reasonNote === 'string' ? payload.reasonNote.trim() : ''
  if (noteRaw.length > REVOKE_NOTE_MAX_LENGTH) {
    throw badRequest(`补充说明超长（最多 ${REVOKE_NOTE_MAX_LENGTH} 字）`)
  }
  if (reason === 'other' && !noteRaw) throw badRequest('选择「其他」时必须填写补充说明')
  return { reason, reasonNote: noteRaw }
}

/**
 * POST /admin/leads/:leadId/revoke —— 撤回/删除（仅 admin）。
 *
 * 顺序：先让 growth 完成「墓碑 → 清理 PII」，成功后再清 promo 自己的 lead_source；
 * growth 明确返回 404（它没有这条线索）时继续本地撤回；其他失败一律中止，
 * 两边都不动，避免一边清了、另一边还留着号码。
 */
export async function revokeLeadHandler(req: Request, res: Response): Promise<void> {
  const leadId = String(req.params.leadId ?? '').trim()
  if (!leadId || leadId.length > LEAD_ID_MAX_LENGTH) throw badRequest('leadId 参数不合法')

  const actor = req.user
  if (!actor?.id) throw new AppError('未登录或会话已过期', ErrorCode.UNAUTHORIZED, HttpStatus.UNAUTHORIZED)

  const { reason, reasonNote } = readRevokeReason(req.body)
  const target = await findLeadForRevoke(leadId)
  if (!target) throw new AppError('线索不存在', 6009, HttpStatus.NOT_FOUND)

  const operator = actor.nickname || actor.id
  try {
    await revokeLeadInGrowth({
      leadId,
      phoneHash: target.phoneHash ?? undefined,
      operator,
      reason: reasonNote ? `${reason}：${reasonNote}` : reason,
    })
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode
    if (status !== HttpStatus.NOT_FOUND) {
      // 只记 leadId 与状态码，不记号码
      logger.warn('[lead_source] 撤回中止：获客系统未完成', { leadId, status })
      throw new AppError('撤回未完成：获客系统暂时不可用，请稍后重试', 6504, 502)
    }
  }

  const result = await revokeLeadSource({
    leadId,
    actorId: actor.id,
    actorRole: actor.role,
    reason,
    reasonNote,
    ip: req.ip ?? '',
    userAgent: String(req.headers['user-agent'] ?? ''),
  })

  logger.info('[lead_source] 已撤回线索', {
    leadId,
    actorId: actor.id,
    alreadyRevoked: result.alreadyRevoked,
  })

  sendSuccess(res, result, result.alreadyRevoked ? '该线索此前已撤回' : '已撤回并清除手机号')
}

/* ------------------------------------------------------------------ *
 * 跟进闭环：状态与记录的事实源在 growth，这里只做校验与转发。
 * 权限用 requireManager（列表本来 manager 可看），且**不**顺带放开解密。
 * 响应只回跟进状态与记录正文，不含手机号明文 / 哈希 / 密文。
 * ------------------------------------------------------------------ */

/** 0 待跟进 / 1 跟进中 / 2 已转化 / 3 已流失（与 growth 枚举一致） */
const FOLLOW_STATUSES = new Set([0, 1, 2, 3])
const FOLLOW_TYPES = new Set(['电话', '微信', '其他'])
const FOLLOW_CONTENT_MAX_LENGTH = 2000
const NEXT_FOLLOW_TIME_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

function requireActor(req: Request): { id: string; role: string; nickname?: string } {
  const actor = req.user
  if (!actor?.id) {
    throw new AppError('未登录或会话已过期', ErrorCode.UNAUTHORIZED, HttpStatus.UNAUTHORIZED)
  }
  return actor
}

function requireLeadId(req: Request): string {
  const leadId = String(req.params.leadId ?? '').trim()
  if (!leadId || leadId.length > LEAD_ID_MAX_LENGTH) throw badRequest('leadId 参数不合法')
  return leadId
}

/** 列表筛选：不传 / 空串表示全部；传了必须是 0–3 */
function readOptionalFollowStatus(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const status = Number(value)
  if (!Number.isInteger(status) || !FOLLOW_STATUSES.has(status)) {
    throw badRequest('跟进状态不合法')
  }
  return status
}

function readFollowPayload(body: unknown): {
  followType: string
  content: string
  nextFollowTime?: string
} {
  const payload = (body ?? {}) as {
    followType?: unknown
    content?: unknown
    nextFollowTime?: unknown
  }

  const followType = typeof payload.followType === 'string' ? payload.followType.trim() : ''
  if (!FOLLOW_TYPES.has(followType)) throw badRequest('跟进方式不合法（电话 / 微信 / 其他）')

  const content = typeof payload.content === 'string' ? payload.content.trim() : ''
  if (!content) throw badRequest('请填写跟进内容')
  if (content.length > FOLLOW_CONTENT_MAX_LENGTH) {
    throw badRequest(`跟进内容超长（最多 ${FOLLOW_CONTENT_MAX_LENGTH} 字）`)
  }

  const nextRaw = typeof payload.nextFollowTime === 'string' ? payload.nextFollowTime.trim() : ''
  if (nextRaw && !NEXT_FOLLOW_TIME_PATTERN.test(nextRaw)) {
    throw badRequest('下次跟进时间格式应为 YYYY-MM-DD HH:mm:ss')
  }

  return { followType, content, nextFollowTime: nextRaw || undefined }
}

/** GET /admin/leads/:leadId/follow-logs —— 历史跟进（时间倒序） */
export async function listLeadFollowLogsHandler(req: Request, res: Response): Promise<void> {
  const leadId = requireLeadId(req)
  requireActor(req)

  const result = await listLeadFollowLogs(leadId)
  sendSuccess(res, result, '获取成功')
}

/** POST /admin/leads/:leadId/follow —— 新增一条跟进（待跟进自动流转为跟进中） */
export async function addLeadFollowHandler(req: Request, res: Response): Promise<void> {
  const leadId = requireLeadId(req)
  const actor = requireActor(req)
  const { followType, content, nextFollowTime } = readFollowPayload(req.body)

  const result = await addLeadFollow({
    leadId,
    followType,
    content,
    nextFollowTime,
    operator: actor.nickname || actor.id,
  })

  logger.info('[lead_source] 新增跟进', {
    leadId,
    actorId: actor.id,
    followStatus: result.followStatus,
  })

  sendSuccess(res, { ...result, leadId }, '已记录跟进')
}

/** PUT /admin/leads/:leadId/status —— 人工修改跟进状态（含标记已转化 / 已流失） */
export async function updateLeadFollowStatusHandler(req: Request, res: Response): Promise<void> {
  const leadId = requireLeadId(req)
  const actor = requireActor(req)

  const raw = (req.body ?? {}) as { followStatus?: unknown }
  const status = readOptionalFollowStatus(raw.followStatus)
  if (status === undefined) throw badRequest('请选择跟进状态')

  const result = await updateLeadFollowStatus(leadId, status)

  logger.info('[lead_source] 修改跟进状态', { leadId, actorId: actor.id, followStatus: status })

  sendSuccess(res, { ...result, leadId }, '状态已更新')
}
