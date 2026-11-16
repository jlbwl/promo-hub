/**
 * 短信验证通过后签发的一次性凭证
 *
 * 场景：用户端收款信息「验证提交」——先校验 6 位短信验证码，再凭凭证提交字段与收款码。
 * - 与验证码一样有 5 分钟有效期；
 * - 最终提交时消费（消费后立即失效），避免同一凭证重放；
 * - 上传收款码只做只读校验、不消费，保证同一次提交里多张图片共用同一凭证；
 * - 进程内存储，与现有验证码 / 频控实现保持一致；多实例部署前需换成 Redis。
 */
import crypto from 'crypto'

interface TicketRecord {
  userId: string
  expiresAt: number
}

const tickets = new Map<string, TicketRecord>()
const TICKET_TTL_MS = 5 * 60 * 1000
const MAX_TICKETS = 5000

const prune = (now: number): void => {
  for (const [token, record] of tickets) {
    if (record.expiresAt <= now) tickets.delete(token)
  }
  if (tickets.size <= MAX_TICKETS) return
  const overflow = tickets.size - MAX_TICKETS
  let removed = 0
  for (const token of tickets.keys()) {
    if (removed >= overflow) break
    tickets.delete(token)
    removed += 1
  }
}

export const issueSmsVerifyTicket = (
  userId: string
): { verifyToken: string; expiresIn: number } => {
  prune(Date.now())
  const verifyToken = crypto.randomBytes(24).toString('hex')
  tickets.set(verifyToken, { userId, expiresAt: Date.now() + TICKET_TTL_MS })
  return { verifyToken, expiresIn: Math.floor(TICKET_TTL_MS / 1000) }
}

/** 只读校验：上传图片等中间步骤使用，不消耗凭证 */
export const isSmsVerifyTicketValid = (token: unknown, userId: string): boolean => {
  if (typeof token !== 'string' || !token) return false
  const record = tickets.get(token)
  if (!record) return false
  if (record.expiresAt <= Date.now()) {
    tickets.delete(token)
    return false
  }
  return record.userId === userId
}

/** 消费凭证：最终提交成功后立即失效，防重放 */
export const consumeSmsVerifyTicket = (token: unknown, userId: string): boolean => {
  if (!isSmsVerifyTicketValid(token, userId)) return false
  tickets.delete(token as string)
  return true
}

/** 仅供测试重置 */
export const clearSmsVerifyTickets = (): void => {
  tickets.clear()
}
