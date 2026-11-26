/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 拉新激励：定时任务幂等记录。
 *
 * 字段命名以《拉新激励体系适配实施规划》3.2 节 DDL 为准。
 * PM2 fork 单实例，但任务可能因重试/手工补跑重复触发，
 * 以 (jobName, runKey) 唯一约束保证同一业务键只执行一次；
 * runKey 通常为 YYYY-MM-DD 或批次号。
 */

const TABLE_CHARSET = 'utf8mb4'
const TABLE_COLLATION = 'utf8mb4_unicode_ci'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  return knex.schema.hasTable(table)
}

function createUtf8Table(
  knex: Knex,
  tableName: string,
  callback: (table: Knex.CreateTableBuilder) => void
): Knex.SchemaBuilder {
  return knex.schema.createTable(tableName, (table) => {
    table.charset(TABLE_CHARSET)
    table.collate(TABLE_COLLATION)
    callback(table)
  })
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, 'job_runs'))) {
    await createUtf8Table(knex, 'job_runs', (table) => {
      table.string('id', 100).primary()
      table.string('jobName', 64).notNullable()
      table.string('runKey', 64).notNullable()
      table.string('status', 16).notNullable().defaultTo('running')
      table.datetime('startedAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('finishedAt').nullable()
      table.json('stats').nullable()
      table.text('error').nullable()
      table.unique(['jobName', 'runKey'], { indexName: 'uniq_job_runs_name_key' })
      table.index(['status', 'startedAt'], 'idx_job_runs_status')
    })
    console.log('[migration 0040] 新建 job_runs')
  } else {
    console.log('[migration 0040] job_runs 已存在，跳过建表')
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('job_runs')
  console.log('[migration 0040] 已回滚 job_runs')
}