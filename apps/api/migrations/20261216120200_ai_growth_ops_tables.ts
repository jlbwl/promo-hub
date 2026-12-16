/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * AI 获客系统 P1：运维辅助三表。
 *
 * - lead_pii_access_log：手机号明文访问审计（解密 / 删除 / 撤回），
 *   同时供解密限流计数使用（20 次/时、100 次/天），不再引入 Redis 计数，
 *   避免两处状态不一致；
 * - lead_pii_cleanup_run：180 天 PII 清理任务的运行记录，按 runDate 日级幂等；
 * - batch_job_run：批处理（如 phoneHash 回填）的断点、进度与心跳，
 *   断点续跑只依赖本表的 cursor 字段。
 *
 * 设计要点：
 * - batch_job_run.activeKey 为 STORED 生成列：仅当 status='running' 时取
 *   CONCAT(job, ':', keyId)，其余为 NULL。配合唯一索引实现「同一 job+keyId
 *   同时只能有一个实例」，而历史 run 记录可无限新增（不用 UNIQUE(job, keyId)，
 *   否则同一口径一辈子只能跑一次，修完数据想重跑会被挡住）。
 * - MySQL 唯一索引允许多行 NULL，因此 done/failed 记录不会互相冲突。
 *
 * 幂等：每张表建表前检查 hasTable，生成列/索引存在性先查 information_schema。
 */

const ACCESS_LOG = 'lead_pii_access_log'
const CLEANUP_RUN = 'lead_pii_cleanup_run'
const BATCH_JOB_RUN = 'batch_job_run'

const TABLE_CHARSET = 'utf8mb4'
const TABLE_COLLATION = 'utf8mb4_unicode_ci'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  return knex.schema.hasTable(table)
}

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

async function createAccessLog(knex: Knex): Promise<void> {
  if (await hasTable(knex, ACCESS_LOG)) {
    console.log(`[migration 20261216120200] ${ACCESS_LOG} 已存在，跳过建表`)
    return
  }

  await knex.schema.createTable(ACCESS_LOG, (table) => {
    table.charset(TABLE_CHARSET)
    table.collate(TABLE_COLLATION)

    table.specificType('id', 'BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY')
    table.string('leadId', 64).notNullable()
    // 操作人（promo admins.id）与角色
    table.string('actorId', 100).notNullable()
    table.string('actorRole', 32).notNullable()
    // reveal_phone / delete_lead / revoke_consent
    table.string('action', 24).notNullable()
    // 回访 / 客诉 / 对账 / other
    table.string('reason', 32).notNullable().defaultTo('')
    // reason=other 时必填的补充说明
    table.string('reasonNote', 255).notNullable().defaultTo('')
    table.string('ip', 64).notNullable().defaultTo('')
    table.string('userAgent', 512).notNullable().defaultTo('')

    table.specificType('createdAt', 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)')

    table.index(['leadId', 'createdAt'], 'idx_pii_log_lead')
    // 供限流计数：按操作人 + 时间窗口统计
    table.index(['actorId', 'createdAt'], 'idx_pii_log_actor')
  })

  console.log(`[migration 20261216120200] 新建 ${ACCESS_LOG}`)
}

async function createCleanupRun(knex: Knex): Promise<void> {
  if (await hasTable(knex, CLEANUP_RUN)) {
    console.log(`[migration 20261216120200] ${CLEANUP_RUN} 已存在，跳过建表`)
    return
  }

  await knex.schema.createTable(CLEANUP_RUN, (table) => {
    table.charset(TABLE_CHARSET)
    table.collate(TABLE_COLLATION)

    table.specificType('id', 'BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY')
    // 日级幂等：同一天只允许一条运行记录
    table.date('runDate').notNullable()
    table.integer('scanned').notNullable().defaultTo(0)
    // 清空 phoneEnc 的行数（已注册或已撤回）
    table.integer('encryptedCleared').notNullable().defaultTo(0)
    // 整行删除的未注册超期线索数
    table.integer('rowsDeleted').notNullable().defaultTo(0)
    // running / done / failed
    table.string('status', 16).notNullable().defaultTo('running')
    // 错误摘要：禁止写入手机号或密文
    table.string('errorSample', 255).notNullable().defaultTo('')

    table.specificType('startedAt', 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)')
    table.specificType('finishedAt', 'DATETIME(3) NULL DEFAULT NULL')

    table.unique(['runDate'], 'uniq_cleanup_run_date')
  })

  console.log(`[migration 20261216120200] 新建 ${CLEANUP_RUN}`)
}

async function createBatchJobRun(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, BATCH_JOB_RUN))) {
    await knex.schema.createTable(BATCH_JOB_RUN, (table) => {
      table.charset(TABLE_CHARSET)
      table.collate(TABLE_COLLATION)

      table.specificType('id', 'BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY')
      // 任务名，如 phone-hash-backfill
      table.string('job', 64).notNullable()
      // 哈希口径版本（算法 + 规范化规则 + 密钥）
      table.string('keyId', 16).notNullable().defaultTo('')
      // running / done / failed / aborted
      table.string('status', 16).notNullable().defaultTo('running')
      // 主键游标，断点续跑的唯一依据
      table.string('cursor', 128).notNullable().defaultTo('')

      table.integer('batches').notNullable().defaultTo(0)
      table.integer('scanned').notNullable().defaultTo(0)
      table.integer('updated').notNullable().defaultTo(0)
      table.integer('skipped').notNullable().defaultTo(0)
      table.integer('failed').notNullable().defaultTo(0)

      // 错误摘要：只写错误类型 + id，禁止写手机号
      table.string('errorSample', 255).notNullable().defaultTo('')
      table.string('hostName', 64).notNullable().defaultTo('')

      table.specificType('startedAt', 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)')
      // 心跳列：超过 10 分钟未更新视为僵尸 run
      table.specificType('updatedAt', 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)')
      table.specificType('finishedAt', 'DATETIME(3) NULL DEFAULT NULL')

      table.index(['job', 'status', 'finishedAt'], 'idx_batch_job_job_status')
    })

    console.log(`[migration 20261216120200] 新建 ${BATCH_JOB_RUN}`)
  } else {
    console.log(`[migration 20261216120200] ${BATCH_JOB_RUN} 已存在，跳过建表`)
  }

  // knex 不支持生成列，用 raw 追加（与 0049 的 phoneUnique 写法一致）
  const hasActiveKey = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: BATCH_JOB_RUN, COLUMN_NAME: 'activeKey' })
    .limit(1)

  if (hasActiveKey.length === 0) {
    await knex.raw(
      `ALTER TABLE \`${BATCH_JOB_RUN}\` ADD COLUMN \`activeKey\` VARCHAR(96) ` +
        "GENERATED ALWAYS AS (IF(`status` = 'running', CONCAT(`job`, ':', `keyId`), NULL)) STORED " +
        "COMMENT '运行中唯一，防并发实例'"
    )
    console.log(`[migration 20261216120200] ${BATCH_JOB_RUN} 新增 activeKey 生成列`)
  } else {
    console.log(`[migration 20261216120200] ${BATCH_JOB_RUN}.activeKey 已存在，跳过`)
  }

  if (!(await hasIndex(knex, BATCH_JOB_RUN, 'uniq_batch_job_active'))) {
    await knex.raw(
      `CREATE UNIQUE INDEX \`uniq_batch_job_active\` ON \`${BATCH_JOB_RUN}\` (\`activeKey\`)`
    )
    console.log('[migration 20261216120200] 新增 uniq_batch_job_active')
  } else {
    console.log('[migration 20261216120200] uniq_batch_job_active 已存在，跳过')
  }

  // 心跳列补 ON UPDATE：knex 的 createTable 不支持该子句
  await knex.raw(
    `ALTER TABLE \`${BATCH_JOB_RUN}\` MODIFY COLUMN \`updatedAt\` ` +
      'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'
  )
}

export async function up(knex: Knex): Promise<void> {
  await createAccessLog(knex)
  await createCleanupRun(knex)
  await createBatchJobRun(knex)
}

export async function down(knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），此处仅保留可读性
  console.log('[migration 20261216120200] down 不执行任何操作（禁止 migrate:down，必要时从 pre-migrate 快照恢复）')
}
