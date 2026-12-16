/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * AI 获客系统 P1：对外事件发件箱（append-only，growth 侧按游标拉取）。
 *
 * 业务背景：promo 拥有「注册 / 首次审核通过」这两个事实，growth 需要按渠道
 * 统计转化与质量，因此把事实以事件形式落表，由 growth 主动拉取（不反向推送，
 * 因为 promo 是 PM2 fork 单实例、无队列，重启会丢推送任务）。
 *
 * 设计要点：
 * - seq 做游标（BIGINT AUTO_INCREMENT），不用时间戳，避免同秒多条漏读；
 * - UNIQUE(eventType, aggregateId)：同一订单的 order.first_approved 天然只发一次，
 *   这替代了原本打算加在 orders 上的 firstApprovedKey 生成列（不建，避免热表 rebuild）；
 * - payload 为 JSON，且**严禁出现任何金额字段**（契约约束，避免被误当结算口径）；
 * - 无外键：事件是跨系统的公开事实，不应随业务表级联删除。
 *
 * 已知脆弱点：自增 seq 按分配顺序而非提交顺序，并发事务可能出现「先提交 101、
 * 后提交 100」。缓解由读取方负责（3 秒安全延迟 + eventId 幂等去重 + 每日对账），
 * 本表不做额外处理。
 *
 * 幂等：建表前检查 hasTable，重复执行不报错。
 */

const TABLE = 'event_outbox'
const TABLE_CHARSET = 'utf8mb4'
const TABLE_COLLATION = 'utf8mb4_unicode_ci'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  return knex.schema.hasTable(table)
}

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, TABLE)) {
    console.log('[migration 20261216120100] event_outbox 已存在，跳过建表')
    return
  }

  await knex.schema.createTable(TABLE, (table) => {
    table.charset(TABLE_CHARSET)
    table.collate(TABLE_COLLATION)

    // 单调游标：growth 按 seq > lastSeq 拉取
    table.specificType('seq', 'BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY')
    // 事件 ID，读取方幂等去重键
    table.string('eventId', 64).notNullable()
    // user.registered / order.first_approved
    table.string('eventType', 48).notNullable()
    // 聚合根 ID：userId / orderId
    table.string('aggregateId', 100).notNullable()
    // 事件载荷：禁止出现任何金额字段
    table.json('payload').notNullable()

    // 业务发生时间（事件时间），与写入时间 createdAt 区分开
    table.specificType('occurredAt', 'DATETIME(3) NOT NULL')
    table.specificType('createdAt', 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)')

    table.unique(['eventId'], 'uniq_event_outbox_event_id')
    // 同一聚合根的同一类事件只发一次（order.first_approved 的幂等来源）
    table.unique(['eventType', 'aggregateId'], 'uniq_event_outbox_type_agg')
    table.index(['eventType', 'seq'], 'idx_event_outbox_type_seq')
    table.index(['occurredAt'], 'idx_event_outbox_occurred')
  })

  console.log('[migration 20261216120100] 新建 event_outbox')
}

export async function down(knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），此处仅保留可读性
  console.log('[migration 20261216120100] down 不执行任何操作（禁止 migrate:down，必要时从 pre-migrate 快照恢复）')
}
