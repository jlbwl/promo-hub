/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * AI 获客系统 P1：batch_job_run.cursor 改名为 cursorId。
 *
 * 背景：`cursor` 是 MySQL 保留字，建表时由 knex 自动加反引号所以能创建，
 * 但后续任何**手写 SQL**（回填/巡检/对账脚本）裸写该列名都会直接报 ER_PARSE_ERROR。
 * 回填脚本实际已踩到一次，改成 cursorId 从根上消除这个坑。
 *
 * 设计要点：
 * - 仅列改名，不改类型/默认值/注释，语义不变（仍为主键游标，断点续跑唯一依据）；
 * - 走 ALGORITHM=INSTANT（MySQL 8.0.12+ 支持 RENAME COLUMN 的 INSTANT），不重建表；
 * - 生成列 activeKey 的表达式只依赖 job/status/keyId，不引用 cursor，因此改名后
 *   存储值与唯一索引都不受影响（自检会显式验证）。
 *
 * 幂等：先查 information_schema 判断 cursor 存在且 cursorId 不存在才改名，
 * 重复执行不报错；已改名则跳过并打日志。
 */

const TABLE = 'batch_job_run'

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  const hasCursor = await hasColumn(knex, TABLE, 'cursor')
  const hasCursorId = await hasColumn(knex, TABLE, 'cursorId')

  if (hasCursorId && !hasCursor) {
    console.log(`[migration 20261216130000] ${TABLE}.cursorId 已存在，跳过改名`)
    return
  }

  if (!hasCursor && !hasCursorId) {
    console.log(`[migration 20261216130000] ${TABLE} 既无 cursor 也无 cursorId，跳过改名`)
    return
  }

  if (hasCursor && hasCursorId) {
    throw new Error(
      `[migration 20261216130000] ${TABLE} 同时存在 cursor 与 cursorId，` +
        '无法判断保留哪个，请人工确认后重试（迁移不会自动删除列）。'
    )
  }

  await knex.raw(
    `ALTER TABLE \`${TABLE}\` RENAME COLUMN \`cursor\` TO \`cursorId\`, ALGORITHM=INSTANT`
  )
  console.log(`[migration 20261216130000] ${TABLE}.cursor 已改名为 cursorId`)
}

export async function down(knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），此处仅保留可读性
  console.log('[migration 20261216130000] down 不执行任何操作（禁止 migrate:down，必要时从 pre-migrate 快照恢复）')
}
