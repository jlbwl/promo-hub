import type { Knex } from 'knex'

/**
 * 待审核重复单自动合并去重。
 *
 * 判定口径：产品标题 + 产品选项 + 用户姓名 + 用户手机号（规范化后 SHA-256）。
 * 只处理 pending（待审核）数据；已通过/已驳回/待打款/已结算/软删数据不参与合并。
 *
 * 执行顺序（重要）：先加列（此时不加唯一约束）→ 回填历史重复单 → 最后加唯一索引。
 * 唯一索引建立在 dedupeKey 上，仅 pending 主记录持有该键（合并记录与其它状态为 NULL），
 * MySQL 唯一索引允许多个 NULL，因此同键待审核主记录在并发下也只会有一条。
 *
 * 幂等：列/索引存在性查 information_schema；回填只选取 status='pending' 且尚未合并的行，
 * 重复执行不会二次合并（第二次临时表为空，mergedCount 不再累加）。
 */

const COLUMNS: { name: string; ddl: string }[] = [
  { name: 'dedupeKey', ddl: 'ADD COLUMN `dedupeKey` VARCHAR(64) NULL' },
  { name: 'mergedIntoId', ddl: 'ADD COLUMN `mergedIntoId` VARCHAR(100) NULL' },
  { name: 'mergedAt', ddl: 'ADD COLUMN `mergedAt` DATETIME NULL' },
  { name: 'mergedCount', ddl: 'ADD COLUMN `mergedCount` INT NOT NULL DEFAULT 0' },
]

const INDEX_NAME = 'uniq_orders_dedupe_key'
const TMP_TABLE = 'tmp_order_dedupe_0006'

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  // 1. 加列（不加唯一约束，避免历史重复数据导致建索引失败）
  for (const column of COLUMNS) {
    if (!(await hasColumn(knex, 'orders', column.name))) {
      await knex.raw(`ALTER TABLE \`orders\` ${column.ddl}`)
    }
  }

  // 2. 回填历史：只给「未删除 + 待审核」的行写去重键；其它状态与软删保持 NULL
  await knex.raw(`
    UPDATE \`orders\` SET \`dedupeKey\` = NULL
    WHERE \`dedupeKey\` IS NOT NULL AND (\`deleted\` = 1 OR \`status\` <> 'pending')
  `)
  await knex.raw(`
    UPDATE \`orders\`
    SET \`dedupeKey\` = SHA2(CONCAT(
      TRIM(\`productName\`), CHAR(1),
      TRIM(\`optionLabel\`), CHAR(1),
      TRIM(\`userName\`), CHAR(1),
      REPLACE(REPLACE(\`userPhone\`, ' ', ''), '-', '')
    ), 256)
    WHERE \`deleted\` = 0 AND \`status\` = 'pending' AND \`dedupeKey\` IS NULL
  `)

  // 3. 找出每个去重键下除最早一条以外的重复单，并记录其主记录
  await knex.raw(`DROP TEMPORARY TABLE IF EXISTS ${TMP_TABLE}`)
  await knex.raw(`
    CREATE TEMPORARY TABLE ${TMP_TABLE} AS
    SELECT o.\`id\` AS duplicateId, m.\`id\` AS masterId
    FROM \`orders\` o
    JOIN \`orders\` m ON m.\`dedupeKey\` = o.\`dedupeKey\`
      AND m.\`status\` = 'pending' AND m.\`deleted\` = 0
    WHERE o.\`status\` = 'pending' AND o.\`deleted\` = 0 AND o.\`dedupeKey\` IS NOT NULL
      AND (m.\`createdAt\` < o.\`createdAt\` OR (m.\`createdAt\` = o.\`createdAt\` AND m.\`id\` < o.\`id\`))
      AND NOT EXISTS (
        SELECT 1 FROM \`orders\` m2
        WHERE m2.\`dedupeKey\` = o.\`dedupeKey\` AND m2.\`status\` = 'pending' AND m2.\`deleted\` = 0
          AND (m2.\`createdAt\` < m.\`createdAt\` OR (m2.\`createdAt\` = m.\`createdAt\` AND m2.\`id\` < m.\`id\`))
      )
  `)

  const stats = (await knex.raw(`
    SELECT COUNT(*) AS mergedCount, COUNT(DISTINCT masterId) AS groupCount FROM ${TMP_TABLE}
  `)) as [Array<{ mergedCount: number | string; groupCount: number | string }>, unknown]
  const merged = Number(stats[0]?.[0]?.mergedCount || 0)
  const groups = Number(stats[0]?.[0]?.groupCount || 0)

  if (merged > 0) {
    // 4. 重复单置为 merged 并指向主记录，清空其去重键（保留原行，可追溯，不物理删除）
    await knex.raw(`
      UPDATE \`orders\` o
      JOIN ${TMP_TABLE} t ON o.\`id\` = t.duplicateId
      SET o.\`status\` = 'merged',
          o.\`mergedIntoId\` = t.masterId,
          o.\`mergedAt\` = NOW(),
          o.\`dedupeKey\` = NULL
    `)
    // 5. 主记录累计合并条数
    await knex.raw(`
      UPDATE \`orders\` o
      JOIN (
        SELECT masterId, COUNT(*) AS cnt FROM ${TMP_TABLE} GROUP BY masterId
      ) g ON g.masterId = o.\`id\`
      SET o.\`mergedCount\` = COALESCE(o.\`mergedCount\`, 0) + g.cnt
    `)
  }

  await knex.raw(`DROP TEMPORARY TABLE IF EXISTS ${TMP_TABLE}`)

  // 6. 回填完成后再加唯一索引（并发下单兜底）
  if (!(await hasIndex(knex, 'orders', INDEX_NAME))) {
    await knex.schema.alterTable('orders', (table) => {
      table.unique(['dedupeKey'], { indexName: INDEX_NAME })
    })
  }

  // 迁移日志：便于上线后核对待审核条数变化
  console.log(`[migration 0006] 待审核重复单历史回填完成：合并 ${groups} 组 / ${merged} 条`)
}

export async function down(knex: Knex): Promise<void> {
  if (await hasIndex(knex, 'orders', INDEX_NAME)) {
    await knex.schema.alterTable('orders', (table) => {
      table.dropUnique(['dedupeKey'], INDEX_NAME)
    })
  }
  // 尽量还原：把被合并行恢复为待审核，清空合并标记与计数
  await knex.raw(`
    UPDATE \`orders\` SET \`status\` = 'pending', \`mergedIntoId\` = NULL, \`mergedAt\` = NULL, \`dedupeKey\` = NULL
    WHERE \`status\` = 'merged'
  `)
  await knex.raw('UPDATE `orders` SET `mergedCount` = 0')
  for (const column of COLUMNS.slice().reverse()) {
    if (await hasColumn(knex, 'orders', column.name)) {
      await knex.raw(`ALTER TABLE \`orders\` DROP COLUMN \`${column.name}\``)
    }
  }
}
