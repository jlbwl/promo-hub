/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 关键身份字段唯一性（2.3）：managers.phone / admins.phone。
 *
 * 现状：两列无唯一约束，登录/改密按「取第一条」定位，重复号码会串号。
 * 方案：用生成列 phoneUnique = NULLIF(phone, '') 上唯一索引：
 * - 空号码统一视为 NULL，不占用唯一位置（历史空串账号不受影响）；
 * - 不改写现有 phone 列，避免把空串改成 NULL 影响既有读取逻辑；
 * - 唯一索引建立前先检查重复号码，存在重复时直接失败并列出冲突账号，
 *   由运维确认保留哪个账号后手工处理后重跑，绝不自动删除/改写账号。
 *
 * 幂等：生成列/索引存在性先查 information_schema，重复执行不报错。
 */

const TARGETS = [
  { table: 'managers', index: 'uniq_managers_phone' },
  { table: 'admins', index: 'uniq_admins_phone' },
] as const

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

const maskPhone = (phone: string): string =>
  phone.length >= 7 ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : '***'

async function assertNoDuplicatePhones(knex: Knex, table: string): Promise<void> {
  const rows = (await knex.raw(`
    SELECT phone, COUNT(*) AS count, GROUP_CONCAT(id ORDER BY createdAt, id) AS ids
    FROM \`${table}\`
    WHERE phone IS NOT NULL AND phone <> ''
    GROUP BY phone
    HAVING count > 1
  `)) as [Array<{ phone: string; count: number | string; ids: string }>, unknown]

  const duplicates = rows[0] || []
  if (duplicates.length === 0) return

  const detail = duplicates
    .map((row) => `${maskPhone(row.phone)} -> ${row.ids}`)
    .join('; ')
  throw new Error(
    `[migration 0049] ${table}.phone 存在重复号码，无法建立唯一索引：${detail}。` +
      '请先确认保留哪个账号并使重复号码唯一后重试（迁移不会自动删除或改写账号）。'
  )
}

export async function up(knex: Knex): Promise<void> {
  for (const target of TARGETS) {
    await assertNoDuplicatePhones(knex, target.table)

    if (!(await knex.schema.hasColumn(target.table, 'phoneUnique'))) {
      await knex.raw(
        `ALTER TABLE \`${target.table}\` ADD COLUMN \`phoneUnique\` VARCHAR(50) ` +
          "GENERATED ALWAYS AS (NULLIF(`phone`, '')) STORED COMMENT '唯一手机号生成列：空串视为 NULL'"
      )
      console.log(`[migration 0049] ${target.table} 新增 phoneUnique 生成列`)
    } else {
      console.log(`[migration 0049] ${target.table}.phoneUnique 已存在，跳过`)
    }

    if (!(await hasIndex(knex, target.table, target.index))) {
      await knex.raw(`CREATE UNIQUE INDEX \`${target.index}\` ON \`${target.table}\` (\`phoneUnique\`)`)
      console.log(`[migration 0049] ${target.table} 新增 ${target.index}`)
    } else {
      console.log(`[migration 0049] ${target.index} 已存在，跳过`)
    }
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const target of TARGETS.slice().reverse()) {
    if (await hasIndex(knex, target.table, target.index)) {
      await knex.raw(`DROP INDEX \`${target.index}\` ON \`${target.table}\``)
      console.log(`[migration 0049] 已移除 ${target.index}`)
    }
    if (await knex.schema.hasColumn(target.table, 'phoneUnique')) {
      await knex.raw(`ALTER TABLE \`${target.table}\` DROP COLUMN \`phoneUnique\``)
      console.log(`[migration 0049] 已移除 ${target.table}.phoneUnique`)
    }
  }
}
