import type { Knex } from 'knex'

/**
 * 结算批次号按日发号序列表。
 *
 * 背景：原实现用 `batchNo LIKE 'ST<日期>%' ORDER BY batchNo DESC FOR UPDATE` 取当天最大号。
 * LIKE 范围 + FOR UPDATE 会形成间隙锁，多个并发建批事务互相等待范围锁，MySQL 判定
 * 死锁（ER_LOCK_DEADLOCK）后冒泡为 500。
 *
 * 改为独立序表单行发号：PK 为日期（YYYYMMDD），建批事务只对这一行取记录锁并自增，
 * 不再对 settlement_batches 做范围加锁。batchNo 的唯一索引继续兜底。
 *
 * 回填：把存量批次按日期取最大序号写入序列表，避免上线当天继续发号时与存量编号冲突。
 * 幂等：建表与回填都可在重复执行时安全跳过。
 */

const TABLE = 'settlement_batch_seq'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, TABLE))) {
    await knex.schema.createTable(TABLE, (table) => {
      table.charset('utf8mb4')
      table.collate('utf8mb4_unicode_ci')
      // 发号日期 YYYYMMDD
      table.string('seqDate', 8).primary()
      table.bigInteger('lastSeq').notNullable().defaultTo(0)
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
    })
  }

  // 只回填尚不存在的日期行，重复执行不会回退已发出的序号
  await knex.raw(
    `INSERT INTO \`${TABLE}\` (seqDate, lastSeq)
     SELECT d.seqDate, d.maxSeq
       FROM (
         SELECT SUBSTRING(batchNo, 3, 8) AS seqDate,
                MAX(CAST(SUBSTRING(batchNo, 11) AS UNSIGNED)) AS maxSeq
           FROM settlement_batches
          WHERE batchNo REGEXP '^ST[0-9]{14}$'
          GROUP BY SUBSTRING(batchNo, 3, 8)
       ) d
       LEFT JOIN \`${TABLE}\` s ON s.seqDate = d.seqDate
      WHERE s.seqDate IS NULL`
  )
}

export async function down(knex: Knex): Promise<void> {
  if (await hasTable(knex, TABLE)) {
    await knex.schema.dropTable(TABLE)
  }
}
