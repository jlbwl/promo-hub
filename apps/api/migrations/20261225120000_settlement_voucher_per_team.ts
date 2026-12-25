import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Knex } from 'knex'

/**
 * 结算凭证按团队独立（一团队一文件）。
 *
 * 背景：历史「批量打款共用同一凭证」把同一份物理文件写成多团队凭证
 * （settlement_vouchers 多行共享同一个 storageKey），后提交的截图会覆盖
 * 团队当前的 voucherId 关联，导致三个团队看起来共用一份凭证。
 *
 * 本迁移：
 * 1. 给 settlement_vouchers 补 uploadMode / legacySourceId（幂等加列）；
 * 2. 唯一索引加入 storageKey，允许「同团队同文件哈希、不同物理文件」的
 *    按团队复制行与历史行并存（索引名保持不变，应用层去重逻辑不受影响）；
 * 3. 对 scope=team_tail_payout 且同一 storageKey 被多个团队共用的行，
 *    按团队复制物理文件、生成新 storageKey 并新增一行，把团队当前
 *    voucherId 指向新行；原行保留为历史（uploadMode='shared'）。
 *
 * 只增不删：不删除任何凭证行，不删除任何物理文件。
 */

const VOUCHERS = 'settlement_vouchers'
const TEAM_HEADERS = 'team_tail_settlements'
const TEAM_VOUCHER_SCOPE = 'team_tail_payout'
const UNIQUE_INDEX = 'uniq_settlement_vouchers_dedupe'

const __dirname = dirname(fileURLToPath(import.meta.url))

function voucherDir(): string {
  const configured = (process.env.SETTLEMENT_VOUCHER_DIR || '').trim()
  const dir = configured || join(__dirname, '..', 'data', 'settlement-vouchers')
  mkdirSync(dir, { recursive: true })
  return dir
}

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

async function indexColumns(knex: Knex, table: string, indexName: string): Promise<string[]> {
  const rows = (await knex('information_schema.statistics')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .orderBy('SEQ_IN_INDEX', 'asc')) as Array<{ COLUMN_NAME: string }>
  return rows.map((row) => row.COLUMN_NAME)
}

async function ensureColumns(knex: Knex): Promise<void> {
  if (!(await hasColumn(knex, VOUCHERS, 'uploadMode'))) {
    await knex.raw(
      "ALTER TABLE ?? ADD COLUMN `uploadMode` VARCHAR(20) NOT NULL DEFAULT '' COMMENT '上传方式：single/shared/空(历史)'",
      [VOUCHERS]
    )
  }
  if (!(await hasColumn(knex, VOUCHERS, 'legacySourceId'))) {
    await knex.raw(
      "ALTER TABLE ?? ADD COLUMN `legacySourceId` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '按团队复制时的来源凭证 ID'",
      [VOUCHERS]
    )
  }
}

/** 唯一索引加入 storageKey：允许按团队复制后与原共用行并存 */
async function ensureUniqueIndex(knex: Knex): Promise<void> {
  const columns = await indexColumns(knex, VOUCHERS, UNIQUE_INDEX)
  if (columns.length === 0) {
    await knex.raw(
      'ALTER TABLE ?? ADD UNIQUE KEY ?? (scope, batchId, itemId, fileHash, storageKey)',
      [VOUCHERS, UNIQUE_INDEX]
    )
    return
  }
  if (columns.includes('storageKey')) return
  await knex.raw('ALTER TABLE ?? DROP INDEX ??', [VOUCHERS, UNIQUE_INDEX])
  await knex.raw(
    'ALTER TABLE ?? ADD UNIQUE KEY ?? (scope, batchId, itemId, fileHash, storageKey)',
    [VOUCHERS, UNIQUE_INDEX]
  )
}

interface VoucherRow {
  id: string
  scope: string
  batchId: string
  itemId: string
  storageKey: string
  fileHash: string
  fileName: string
  mime: string
  size: number | string
  uploadedBy: string
  uploadedAt: Date | string
  reviewStatus: string
  reviewedBy: string
  reviewedAt: Date | string | null
  rejectReason: string
}

async function copySharedVouchersPerTeam(knex: Knex): Promise<{ copied: number; skipped: number }> {
  const dir = voucherDir()
  const groups = (await knex.raw(
    `SELECT scope, storageKey
       FROM ${VOUCHERS}
      WHERE scope = ?
   GROUP BY scope, storageKey
     HAVING COUNT(DISTINCT itemId) > 1`,
    [TEAM_VOUCHER_SCOPE]
  )) as [Array<{ scope: string; storageKey: string }>, unknown]
  const groupRows = groups[0] || []

  let copied = 0
  let skipped = 0

  for (const group of groupRows) {
    const rowsResult = (await knex.raw(
      `SELECT * FROM ${VOUCHERS} WHERE scope = ? AND storageKey = ? ORDER BY uploadedAt ASC, id ASC`,
      [group.scope, group.storageKey]
    )) as [VoucherRow[], unknown]
    const rows = rowsResult[0] || []

    for (const row of rows) {
      const existingCopy = (await knex.raw(
        `SELECT id FROM ${VOUCHERS} WHERE legacySourceId = ? LIMIT 1`,
        [row.id]
      )) as [Array<{ id: string }>, unknown]
      if ((existingCopy[0] || []).length > 0) continue

      const sourcePath = join(dir, row.storageKey)
      if (!existsSync(sourcePath)) {
        skipped += 1
        console.warn(
          `[migration settlement-voucher-per-team] 源文件缺失，跳过复制：${row.storageKey}（凭证 ${row.id}）`
        )
        continue
      }

      const newId = randomUUID()
      const newStorageKey = `${Date.now()}_${randomUUID()}${extname(row.storageKey) || '.bin'}`
      copyFileSync(sourcePath, join(dir, newStorageKey))

      await knex(VOUCHERS).insert({
        id: newId,
        scope: row.scope,
        batchId: row.batchId,
        itemId: row.itemId,
        fileUrl: `/settlement/vouchers/${encodeURIComponent(newId)}/download`,
        storageKey: newStorageKey,
        fileHash: row.fileHash,
        fileName: row.fileName,
        mime: row.mime,
        size: Number(row.size) || 0,
        uploadedBy: row.uploadedBy,
        uploadedAt: row.uploadedAt,
        reviewStatus: row.reviewStatus,
        reviewedBy: row.reviewedBy,
        reviewedAt: row.reviewedAt,
        rejectReason: row.rejectReason,
        uploadMode: 'single',
        legacySourceId: row.id,
      })

      // 原共用行标记为历史；团队当前生效凭证指向自己的文件
      await knex(VOUCHERS).where({ id: row.id }).update({ uploadMode: 'shared' })
      await knex(TEAM_HEADERS)
        .where({ id: row.itemId, voucherId: row.id })
        .update({ voucherId: newId })

      copied += 1
    }
  }

  return { copied, skipped }
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, VOUCHERS))) return

  await ensureColumns(knex)

  // 历史团队凭证默认单团队；共用行会在复制时改成 shared
  await knex(VOUCHERS)
    .where({ scope: TEAM_VOUCHER_SCOPE, uploadMode: '' })
    .update({ uploadMode: 'single' })

  await ensureUniqueIndex(knex)

  const result = await copySharedVouchersPerTeam(knex)
  console.log(
    `[migration settlement-voucher-per-team] 按团队复制共用凭证：新增 ${result.copied} 行，跳过 ${result.skipped} 行（源文件缺失）`
  )
}

export async function down(knex: Knex): Promise<void> {
  // 数据保留型迁移：不删除任何凭证行与物理文件。
  // 仅当不存在「同团队同哈希多文件」时，才把唯一索引缩回四列。
  if (!(await hasTable(knex, VOUCHERS))) return
  const columns = await indexColumns(knex, VOUCHERS, UNIQUE_INDEX)
  if (columns.includes('storageKey')) {
    const duplicates = (await knex.raw(
      `SELECT 1 FROM ${VOUCHERS}
        GROUP BY scope, batchId, itemId, fileHash
       HAVING COUNT(*) > 1
        LIMIT 1`
    )) as [unknown[], unknown]
    if ((duplicates[0] || []).length === 0) {
      await knex.raw('ALTER TABLE ?? DROP INDEX ??', [VOUCHERS, UNIQUE_INDEX])
      await knex.raw(
        'ALTER TABLE ?? ADD UNIQUE KEY ?? (scope, batchId, itemId, fileHash)',
        [VOUCHERS, UNIQUE_INDEX]
      )
    } else {
      console.warn(
        '[migration settlement-voucher-per-team] 存在按团队复制的重复哈希行，保留五列唯一索引，跳过索引回退'
      )
    }
  }
  if (await hasColumn(knex, VOUCHERS, 'legacySourceId')) {
    await knex.raw('ALTER TABLE ?? DROP COLUMN `legacySourceId`', [VOUCHERS])
  }
  if (await hasColumn(knex, VOUCHERS, 'uploadMode')) {
    await knex.raw('ALTER TABLE ?? DROP COLUMN `uploadMode`', [VOUCHERS])
  }
}
