/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 拉新激励：记录邀请关系激活时间。
 *
 * 节点 2 的 90 天窗口按规划 D3 从「节点 1 审核通过」起算，而不是绑定时间。
 * 激活发生在实名审核通过、关系从 pending_verify 变为 active 的同一事务内；
 * 该时间独立于节点 1 奖励开关，避免灰度关闭奖励时窗口起点漂移。
 */

const COLUMN = 'activatedAt'
const INDEX = 'idx_invite_relation_node2_activated'

export async function up(knex: Knex): Promise<void> {
  const hasColumn = await knex.schema.hasColumn('invite_relation', COLUMN)
  if (!hasColumn) {
    await knex.schema.alterTable('invite_relation', (table) => {
      table.datetime(COLUMN).nullable()
      table.index(['node2Status', COLUMN], INDEX)
    })
    console.log('[migration 0044] invite_relation 新增 activatedAt')
  } else {
    console.log('[migration 0044] invite_relation.activatedAt 已存在，跳过加列')
  }

  // 存量关系回填：优先取实名审核通过时间，缺失时退回关系更新时间
  await knex.raw(
    `UPDATE invite_relation r
       JOIN user_verification v ON v.userId = r.inviteeId AND v.status = 'approved'
        SET r.activatedAt = COALESCE(v.reviewedAt, r.updatedAt)
      WHERE r.activatedAt IS NULL
        AND r.status IN ('active', 'frozen')`
  )
  await knex.raw(
    `UPDATE invite_relation
        SET activatedAt = updatedAt
      WHERE activatedAt IS NULL
        AND status IN ('active', 'frozen')`
  )
  console.log('[migration 0044] 已回填 active/frozen 关系的 activatedAt')
}

export async function down(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn('invite_relation', COLUMN))) {
    console.log('[migration 0044] activatedAt 不存在，跳过回滚')
    return
  }
  await knex.schema.alterTable('invite_relation', (table) => {
    table.dropIndex(['node2Status', COLUMN], INDEX)
    table.dropColumn(COLUMN)
  })
  console.log('[migration 0044] 已移除 invite_relation.activatedAt')
}