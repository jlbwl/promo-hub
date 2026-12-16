import { randomUUID } from 'node:crypto'
import type { PoolConnection } from 'mysql2/promise'
import { query } from '../db.js'
import logger from '../utils/logger.js'

/**
 * 事件发件箱（promo → growth，由 growth 主动拉取）。
 *
 * 为什么是 outbox + 拉取而不是推送：promo 是 PM2 fork 单实例，进程内没有可靠队列，
 * 重启即丢任务；把事实写进同库的 append-only 表，让 growth 用 seq 游标拉取，
 * 天然可重放、可补数、可对账。
 *
 * 三条硬约束：
 * 1. 与业务写入**同事务**，保证"业务成功 ⇒ 事件一定在"；
 * 2. 事件写入失败**绝不能让业务失败**：1062（重复键）吞掉，连接级错误重新抛出让事务回滚；
 * 3. payload **严禁任何金额字段**（金额是结算域的事实，不进增长域）。
 */

export type EventType = 'user.registered' | 'order.first_approved' | 'user.deleted'

export interface OutboxEvent {
  eventType: EventType
  aggregateId: string
  payload: Record<string, unknown>
  occurredAt?: Date
}

const FORBIDDEN_PAYLOAD_KEYS = /amount|price|commission|fee|cents|money|salary|payout/i

/** 防回归：任何金额语义字段都不允许进入 payload */
export function assertNoMoneyFields(payload: Record<string, unknown>): void {
  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_PAYLOAD_KEYS.test(key)) {
      throw new Error(`event payload 不允许金额字段：${key}`)
    }
  }
}

export interface RegisteredPayloadInput {
  userId: string
  registeredAt: string
  phoneHash?: string
  phoneHashKeyId?: string
}

/**
 * `user.registered` 的 payload。
 * phoneHash 是 growth 回填线索的唯一公共键（不含手机号明文）；
 * 无哈希时**不带该字段**（而不是 null），避免下游把 null 误判为"匹配失败"。
 */
export function buildRegisteredPayload(input: RegisteredPayloadInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    userId: input.userId,
    source: 'sms',
    registeredAt: input.registeredAt,
  }
  if (input.phoneHash) {
    payload.phoneHash = input.phoneHash
    payload.phoneHashKeyId = input.phoneHashKeyId ?? ''
  }
  return payload
}

export interface FirstApprovedPayloadInput {
  orderId: string
  userId?: string
  approvedAt: string
  productId?: string
}

/** `order.first_approved` 的 payload：userId 供 growth 回填"首单通过"，金额字段永不进入 */
export function buildFirstApprovedPayload(
  input: FirstApprovedPayloadInput
): Record<string, unknown> {
  return {
    orderId: input.orderId,
    userId: input.userId ?? '',
    approvedAt: input.approvedAt,
    productId: input.productId ?? '',
  }
}

const INSERT_SQL = `INSERT INTO event_outbox
  (eventId, eventType, aggregateId, payload, occurredAt, createdAt)
  VALUES (?,?,?,?,?,NOW(3))`

/**
 * 事务内写事件。
 * @param conn 必须传业务事务连接，否则失去"同事务"保证
 */
export async function writeEventTx(conn: PoolConnection, event: OutboxEvent): Promise<void> {
  assertNoMoneyFields(event.payload)
  try {
    // 用 query 而非 execute：与仓库其余事务写法一致，且占位符同样由驱动转义
    await conn.query(INSERT_SQL, [
      randomUUID(),
      event.eventType,
      event.aggregateId,
      JSON.stringify(event.payload),
      event.occurredAt ?? new Date(),
    ])
  } catch (err) {
    const code = (err as { code?: string }).code
    // 1062 = 唯一键冲突（同一 aggregateId 的同类事件已写过）→ 幂等，吞掉
    if (code === 'ER_DUP_ENTRY' || code === '1062') return
    // 其余（连接断开、表不存在等）必须抛出，让外层事务回滚，暴露真实故障
    throw err
  }
}

/**
 * 非事务场景的便捷写法：失败只告警，不影响调用方。
 * 仅用于"事件是附带产物"的路径；注册/审核这类关键事实必须用 writeEventTx。
 */
export async function writeEventSafe(event: OutboxEvent): Promise<void> {
  try {
    assertNoMoneyFields(event.payload)
    await query(INSERT_SQL, [
      randomUUID(),
      event.eventType,
      event.aggregateId,
      JSON.stringify(event.payload),
      event.occurredAt ?? new Date(),
    ])
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'ER_DUP_ENTRY' || code === '1062') return
    logger.error('[event_outbox] 写入失败（不影响主流程）', {
      eventType: event.eventType,
      code,
      message: (err as Error).message,
    })
  }
}
