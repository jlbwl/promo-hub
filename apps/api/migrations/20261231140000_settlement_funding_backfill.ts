/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 尾款双重前置上线前的存量回填（方案 §11.1 第 6 条 / §12.7）。
 *
 * 背景：尾款打款新增「源批次复核通过 + 交款确认」双重前置，判定字段是
 * `settlement_batches.fundingConfirmedAt`。历史上已 `completed/funded` 的批次
 * 若缺该时间，上线当天这些批次的历史待打尾款会被 409 拦住。
 *
 * 口径（先统计 → 后回填 → 再复核）：
 * - 只补空值，不改已有值；回填值取 `COALESCE(completedAt, updatedAt)`；
 * - `fundingConfirmedBy` 为空时补 `system-backfill`，保证「确认人非空」口径成立；
 * - 只处理 `status IN ('completed','funded')`，其它状态（待复核/已撤销）不补，
 *   否则等于用回填伪造复核结果。
 *
 * 幂等：WHERE 恒带 `fundingConfirmedAt IS NULL`，重复执行只会更新 0 行。
 */

const BACKFILL_BY = 'system-backfill'

async function countFundingMissing(knex: Knex): Promise<number> {
  const rows = await knex('settlement_batches')
    .count({ total: '*' })
    .whereIn('status', ['completed', 'funded'])
    .whereNull('fundingConfirmedAt')
  return Number((rows[0] as { total?: number | string } | undefined)?.total || 0)
}

/**
 * 待打款尾款单中「源批次缺 A 或 B」的笔数（上线门禁统计，用于前后对照）。
 * A=批次复核通过（status completed/funded），B=交款确认（fundingConfirmedAt 非空）。
 */
async function countTailPendingBlocked(knex: Knex): Promise<number> {
  const rows = await knex.raw(
    `SELECT COUNT(*) AS total
       FROM commission_settlements cs
       JOIN orders o ON o.id = cs.orderId AND o.deleted = 0
       LEFT JOIN settlement_batches b ON b.id = o.payoutBatchId
      WHERE cs.settleStage = 'tail'
        AND COALESCE(cs.reversalOfId, '') = ''
        AND NOT EXISTS (
          SELECT 1 FROM commission_settlement_operations op
           WHERE op.settlementId = cs.id AND op.action = 'mark_paid'
        )
        AND (
          b.id IS NULL
          OR b.status NOT IN ('completed', 'funded')
          OR b.fundingConfirmedAt IS NULL
        )`
  )
  const first = Array.isArray(rows) ? rows[0] : rows
  const row = (Array.isArray(first) ? first[0] : first) as { total?: number | string } | undefined
  return Number(row?.total || 0)
}

export async function up(knex: Knex): Promise<void> {
  const beforeMissing = await countFundingMissing(knex)
  const beforeBlocked = await countTailPendingBlocked(knex)
  console.log(
    `[migration 20261231140000] 回填前统计：已复核但缺交款确认的批次 ${beforeMissing} 行；` +
      `待打款尾款单中源批次未就绪 ${beforeBlocked} 笔`
  )

  const result = await knex.raw(
    `UPDATE settlement_batches
        SET fundingConfirmedAt = COALESCE(completedAt, updatedAt),
            fundingConfirmedBy = COALESCE(NULLIF(fundingConfirmedBy, ''), '${BACKFILL_BY}'),
            updatedAt = NOW()
      WHERE status IN ('completed', 'funded')
        AND fundingConfirmedAt IS NULL`
  )
  const affected = Number((result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows || 0)
  console.log(`[migration 20261231140000] 已回填 ${affected} 行（只补空值，未改已有值）`)

  const afterMissing = await countFundingMissing(knex)
  const afterBlocked = await countTailPendingBlocked(knex)
  console.log(
    `[migration 20261231140000] 回填后复核：已复核但缺交款确认的批次 ${afterMissing} 行` +
      `（必须为 0）；待打款尾款单中源批次未就绪 ${afterBlocked} 笔` +
      `（含订单未加入批次等业务原因，需人工核对）`
  )

  if (afterMissing !== 0) {
    throw new Error(
      `[migration 20261231140000] 回填后仍有 ${afterMissing} 行 completed/funded 批次缺 fundingConfirmedAt，请人工核查`
    )
  }
}

export async function down(): Promise<void> {
  // 回填属不可逆的业务数据修正：仓库约定 migrate:down 已禁用，这里不做回滚。
  console.log('[migration 20261231140000] 数据回填不回滚（保留批次交款确认时间）')
}
