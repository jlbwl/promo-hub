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
  listLeadSources,
  PII_REVEAL_LIMITS,
  revealLeadPhone,
  writePiiAccessLog,
  type RevealFailureReason,
} from '../data/leadSource.js'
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

  const { list, total } = await listLeadSources({
    from: scope.from,
    to: scope.to,
    channel: scope.channel,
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
