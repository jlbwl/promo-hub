import { Router } from 'express'
import type { Request } from 'express'
import { asyncHandler, sendSuccess } from '../../utils/response.js'
import { internalAuth, parseRawJson } from '../auth/hmac.js'
import { upsertLead, lookupIdentity, revokeConsent } from '../services/leads.js'
import { readEvents } from '../services/events.js'
import { sendInternalSmsCode, verifyInternalSmsCode } from '../services/smsGateway.js'
import { getCommissionSummary } from '../services/commissionSummary.js'

/**
 * /internal/v1 路由（growth → promo 服务间接口）。
 *
 * 挂载位置约束：必须挂在 `express.json()` **之前**，且以 `express.raw()` 取原始字节，
 * 否则 body 已被解析，HMAC 的 SHA256(body) 无法复现。
 *
 * 安全：不注册 `/api/internal` 别名（Nginx 会剥 /api 前缀，别名会让公网可达），
 * 公网 404 由三层保证：Nginx 无 location + 无别名 + 应用层 HMAC。
 */
const router: Router = Router()

/**
 * 允许跳过 CSRF / 鉴权的路径白名单。
 * 永远不应包含 internal —— 单测会断言这一点（防止后人图省事把 internal 挪到 CSRF 之后再加白名单）。
 */
export const bypassPaths: string[] = []

router.use(internalAuth)

/** body 解析：失败一律按 6006 处理，不把 JSON.parse 的原始错误抛给调用方 */
function bodyOf<T>(req: Request): T {
  try {
    return parseRawJson<T>(req)
  } catch {
    const err = new Error('请求体不是合法 JSON') as Error & { statusCode?: number; code?: number }
    err.statusCode = 400
    err.code = 6006
    throw err
  }
}

router.post(
  '/leads',
  asyncHandler(async (req, res) => {
    const body = bodyOf<Record<string, unknown>>(req)
    const data = await upsertLead({
      ...body,
      sourceIp: req.ip,
      userAgent: req.get('user-agent') ?? '',
    })
    sendSuccess(res, data, 'ok')
  })
)

router.get(
  '/identities/lookup',
  asyncHandler(async (req, res) => {
    const data = await lookupIdentity(req.query.phoneHash)
    sendSuccess(res, data, 'ok')
  })
)

router.get(
  '/events',
  asyncHandler(async (req, res) => {
    const data = await readEvents({
      cursor: req.query.cursor,
      limit: req.query.limit,
      types: req.query.types,
      upperBound: req.query.upperBound,
    })
    sendSuccess(res, data, 'ok')
  })
)

router.post(
  '/consent/revoke',
  asyncHandler(async (req, res) => {
    const body = bodyOf<Record<string, unknown>>(req)
    const data = await revokeConsent(body)
    sendSuccess(res, data, 'ok')
  })
)

router.get(
  '/commission/summary',
  asyncHandler(async (req, res) => {
    const auth = (req as Request & { internalAuth?: { keyId: string } }).internalAuth
    const data = await getCommissionSummary({
      userId: req.query.userId,
      limit: req.query.limit,
      channel: req.query.channel,
      channelUserId: req.query.channelUserId,
      keyId: auth?.keyId ?? '',
      ip: req.ip ?? '',
    })
    sendSuccess(res, data, 'ok')
  })
)

router.post(
  '/sms/send',
  asyncHandler(async (req, res) => {
    const body = bodyOf<Record<string, unknown>>(req)
    const data = await sendInternalSmsCode({
      phone: body.phone,
      scene: body.scene,
      requestId: body.requestId,
      // growth 从回环地址调用，req.ip 恒为 127.0.0.1；由调用方传"渠道用户"维度，
      // 否则所有用户共用同一个来源额度（20/天），验证链路会被整体限死。
      sourceIp: body.sourceIp || req.ip,
    })
    sendSuccess(res, data, 'ok')
  })
)

router.post(
  '/sms/verify',
  asyncHandler(async (req, res) => {
    const body = bodyOf<Record<string, unknown>>(req)
    const data = await verifyInternalSmsCode({
      phone: body.phone,
      code: body.code,
      scene: body.scene,
    })
    sendSuccess(res, data, 'ok')
  })
)

export default router
