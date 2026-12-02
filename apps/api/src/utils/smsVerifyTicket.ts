/**
 * 短信验证通过后签发的一次性凭证
 *
 * 场景：用户端收款信息「验证提交」——先校验 6 位短信验证码，再凭凭证提交字段与收款码。
 * - 与验证码一样有 5 分钟有效期；
 * - 最终提交时消费（消费后立即失效），避免同一凭证重放；
 * - 上传收款码只做只读校验、不消费，保证同一次提交里多张图片共用同一凭证；
 * - 2.1：凭证改存 Redis（TTL 自动过期），多进程 / 滚动发布共享；Redis 不可用时降级进程内。
 */
import crypto from 'crypto'
import { getCacheService } from '../services/cache/index.js'

interface TicketRecord {
  userId: string
}

const TICKET_KEY_PREFIX = 'sms:verify-ticket:'
const TICKET_TTL_SECONDS = 5 * 60

const cache = () => getCacheService()

export const issueSmsVerifyTicket = async (
  userId: string
): Promise<{ verifyToken: string; expiresIn: number }> => {
  const verifyToken = crypto.randomBytes(24).toString('hex')
  await cache().set(`${TICKET_KEY_PREFIX}${verifyToken}`, { userId } satisfies TicketRecord, TICKET_TTL_SECONDS)
  return { verifyToken, expiresIn: TICKET_TTL_SECONDS }
}

/** 只读校验：上传图片等中间步骤使用，不消耗凭证 */
export const isSmsVerifyTicketValid = async (token: unknown, userId: string): Promise<boolean> => {
  if (typeof token !== 'string' || !token) return false
  const record = await cache().get<TicketRecord>(`${TICKET_KEY_PREFIX}${token}`)
  return record?.userId === userId
}

/** 消费凭证：最终提交成功后立即失效，防重放 */
export const consumeSmsVerifyTicket = async (token: unknown, userId: string): Promise<boolean> => {
  if (!(await isSmsVerifyTicketValid(token, userId))) return false
  await cache().delete(`${TICKET_KEY_PREFIX}${String(token)}`)
  return true
}

/** 仅供测试重置 */
export const clearSmsVerifyTickets = async (): Promise<void> => {
  await cache().deletePattern(`${TICKET_KEY_PREFIX}*`)
}
