import type { Knex } from 'knex'

/**
 * 渠道价 / 放单价 双价口径（只加列，不回填）。
 *
 * 口径：
 * - 渠道价：渠道经理与平台结算的单价（价格表原始单价）；
 * - 放单价：用户端展示价，同时是佣金基数（commission_snapshots.productPriceCents）。
 * - 差价 = 渠道价 − 放单价，归平台；差价由配置 CHANNEL_PRICE_DIFF 在「写入产品」时参与推导，
 *   订单与佣金快照把两个价都固化，后续改配置不会影响历史单据。
 *
 * 为什么只加列、不回填：
 * - 业务约定「历史产品不补价，只对新写入生效」；
 * - AI 工作台历史上把价格表单价减 2 后直接入库，原价未留存，任何回填都是猜测；
 * - 读取端统一兜底：渠道价缺失时按放单价结算（差价 0），见 utils/channelPrice.ts。
 *
 * 双写约定：新增金额同时写「分」主列与「元」镜像列；
 * 结算域（commission_snapshots）以分主，元镜像仅便于人工查询。
 *
 * 幂等：加列前检查 information_schema，可重复执行。
 */

interface ColumnSpec {
  table: string
  column: string
  ddl: string
}

const COLUMNS: ColumnSpec[] = [
  // 老表（元为主）：渠道价元 + 分镜像
  { table: 'products', column: 'channelPrice', ddl: "DECIMAL(10,2) NULL COMMENT '渠道价（元）：渠道经理与平台结算单价；NULL=历史产品未落渠道价，按放单价结算'" },
  { table: 'products', column: 'channelPriceCents', ddl: "BIGINT NULL COMMENT '渠道价（分）镜像；读取以分为准'" },
  { table: 'orders', column: 'channelPrice', ddl: "DECIMAL(10,2) NULL COMMENT '下单时固化的渠道价（元）；NULL=历史订单，按 order.productPrice 结算'" },
  { table: 'orders', column: 'channelPriceCents', ddl: "BIGINT NULL COMMENT '下单时固化的渠道价（分）镜像；读取以分为准'" },
  // 结算域（分主）：渠道价分 + 元镜像
  { table: 'commission_snapshots', column: 'channelPriceCents', ddl: "BIGINT NULL COMMENT '下单时固化的渠道价（分）：仅作结算依据，不参与佣金计算'" },
  { table: 'commission_snapshots', column: 'channelPrice', ddl: "DECIMAL(12,2) NULL COMMENT '渠道价（元）镜像；读取仍以分为准'" },
]

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

async function addColumn(knex: Knex, spec: ColumnSpec): Promise<void> {
  if (await hasColumn(knex, spec.table, spec.column)) {
    console.log(`[migration 20261229120000] ${spec.table}.${spec.column} 已存在，跳过`)
    return
  }
  await knex.raw(`ALTER TABLE \`${spec.table}\` ADD COLUMN \`${spec.column}\` ${spec.ddl}`)
  console.log(`[migration 20261229120000] ${spec.table}.${spec.column} 已新增`)
}

export async function up(knex: Knex): Promise<void> {
  for (const spec of COLUMNS) {
    await addColumn(knex, spec)
  }
  console.log(
    '[migration 20261229120000] 渠道价列已就绪：products / orders / commission_snapshots（不回填历史数据）'
  )
}

export async function down(knex: Knex): Promise<void> {
  // 回滚只删列：渠道价是派生事实，删列不会破坏放单价与佣金快照的可重算性
  for (const spec of [...COLUMNS].reverse()) {
    if (await hasColumn(knex, spec.table, spec.column)) {
      await knex.raw(`ALTER TABLE \`${spec.table}\` DROP COLUMN \`${spec.column}\``)
      console.log(`[migration 20261229120000] ${spec.table}.${spec.column} 已移除`)
    }
  }
}
