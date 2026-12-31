/* eslint-disable no-console -- 迁移脚本需要输出逐项校验结果 */
import type { Knex } from 'knex'

/**
 * 放单者（「我要放单」）账号子类型与产品配额地基（P0）。
 *
 * 口径（见 docs/用户端我要放单_实现方案与分析.md §3.3 / §4.2）：
 * - 放单者不是第四种 JWT 角色，而是「经理账号子类型」：managers.accountType = 'publisher'，
 *   签发仍是 role=manager，从而复用经理端全部页面与接口；
 * - publisher_profiles 记录 userId ↔ managerId 一对一映射（一个用户只有一个放单身份，
 *   一个 manager 行只能被一个用户认领），quota 先落列固定 1，避免后续放开名额再改表；
 * - products.ownerType 固化产品归属类型；publisherSlot 生成列仅在 ownerType='publisher' 时
 *   取 managerId，普通经理恒为 NULL —— MySQL 唯一索引允许多个 NULL，因此现有经理多品完全不受影响，
 *   而放单者插入第二行会直接被 ER_DUP_ENTRY 拒绝，作为「仅 1 个产品」的库层兜底。
 *
 * 只新增可空列/带默认值列与新表，不改写任何存量业务数据：
 * - 存量 managers.accountType 按默认值 'manager' 读，不需要回填；
 * - 存量 products.ownerType 同理；publisherSlot 是生成列，存量行自动为 NULL。
 *
 * 幂等：每步先查 information_schema，重复执行不报错。
 */

const PUBLISHER_TABLE = 'publisher_profiles'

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

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

async function createPublisherProfiles(knex: Knex): Promise<void> {
  if (await hasTable(knex, PUBLISHER_TABLE)) {
    console.log(`[migration 20261231120000] ${PUBLISHER_TABLE} 已存在，跳过建表`)
    return
  }

  await knex.schema.createTable(PUBLISHER_TABLE, (table) => {
    table.charset('utf8mb4')
    table.collate('utf8mb4_unicode_ci')
    // 一个用户只能有一个放单身份
    table.string('userId', 100).primary()
    // 一个 manager 行只能被一个用户认领
    table.string('managerId', 100).notNullable()
    // active / disabled
    table.string('status', 20).notNullable().defaultTo('active')
    // 预留：后续可做「1~N 品」分层，P0 固定 1，不写死在代码里
    table.integer('quota').notNullable().defaultTo(1)
    // manual / apply / invite
    table.string('source', 32).notNullable().defaultTo('manual')
    table.datetime('enabledAt').nullable()
    table.datetime('disabledAt').nullable()
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
    table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())

    table.unique(['managerId'], { indexName: 'uniq_publisher_manager' })
    table.index(['status'], 'idx_publisher_status')
  })

  console.log(`[migration 20261231120000] ${PUBLISHER_TABLE} 已建立（userId 主键 + managerId 唯一 + status 索引）`)
}

async function addManagerAccountType(knex: Knex): Promise<void> {
  if (await hasColumn(knex, 'managers', 'accountType')) {
    console.log('[migration 20261231120000] managers.accountType 已存在，跳过')
  } else {
    await knex.raw(
      "ALTER TABLE `managers` ADD COLUMN `accountType` VARCHAR(20) NOT NULL DEFAULT 'manager' " +
        "COMMENT '账号子类型：manager=渠道经理 / publisher=放单者'"
    )
    console.log("[migration 20261231120000] managers.accountType 已新增（存量默认 'manager'，无需回填）")
  }

  if (await hasIndex(knex, 'managers', 'idx_managers_accountType')) {
    console.log('[migration 20261231120000] idx_managers_accountType 已存在，跳过')
  } else {
    await knex.raw('CREATE INDEX `idx_managers_accountType` ON `managers` (`accountType`)')
    console.log('[migration 20261231120000] idx_managers_accountType 已新增')
  }
}

/**
 * managers.role 是历史动态列：部分环境有、部分没有（代码用 columnExists 兼容）。
 * 补列只消除环境差异，写入默认值 'manager'，与鉴权里「非 user 一律按经理处理」的现状一致。
 */
async function addManagerRole(knex: Knex): Promise<void> {
  if (await hasColumn(knex, 'managers', 'role')) {
    console.log('[migration 20261231120000] managers.role 已存在，跳过')
    return
  }
  await knex.raw(
    "ALTER TABLE `managers` ADD COLUMN `role` VARCHAR(20) NOT NULL DEFAULT 'manager' " +
      "COMMENT '历史鉴权列：仅 user 表示降级，其它值按渠道经理处理'"
  )
  console.log("[migration 20261231120000] managers.role 已补列（默认 'manager'）")
}

async function addProductOwnerType(knex: Knex): Promise<void> {
  if (await hasColumn(knex, 'products', 'ownerType')) {
    console.log('[migration 20261231120000] products.ownerType 已存在，跳过')
  } else {
    await knex.raw(
      "ALTER TABLE `products` ADD COLUMN `ownerType` VARCHAR(20) NOT NULL DEFAULT 'manager' " +
        "COMMENT '产品所有者类型快照：manager=渠道经理 / publisher=放单者'"
    )
    console.log("[migration 20261231120000] products.ownerType 已新增（存量默认 'manager'，无需回填）")
  }

  if (await hasColumn(knex, 'products', 'publisherSlot')) {
    console.log('[migration 20261231120000] products.publisherSlot 已存在，跳过')
  } else {
    // 生成列：只有放单者行取值，普通经理恒为 NULL（唯一索引允许多个 NULL，互不影响）
    await knex.raw(
      'ALTER TABLE `products` ADD COLUMN `publisherSlot` VARCHAR(100) ' +
        "GENERATED ALWAYS AS (CASE WHEN `ownerType` = 'publisher' THEN `managerId` ELSE NULL END) STORED " +
        "COMMENT '放单者产品占用槽：仅放单者行有值，普通经理恒为 NULL'"
    )
    console.log('[migration 20261231120000] products.publisherSlot 生成列已新增')
  }

  if (await hasIndex(knex, 'products', 'uniq_products_publisher_slot')) {
    console.log('[migration 20261231120000] uniq_products_publisher_slot 已存在，跳过')
  } else {
    await knex.raw(
      'CREATE UNIQUE INDEX `uniq_products_publisher_slot` ON `products` (`publisherSlot`)'
    )
    console.log('[migration 20261231120000] uniq_products_publisher_slot 唯一索引已新增')
  }
}

export async function up(knex: Knex): Promise<void> {
  await createPublisherProfiles(knex)
  await addManagerAccountType(knex)
  await addManagerRole(knex)
  await addProductOwnerType(knex)
  console.log(
    '[migration 20261231120000] 放单者地基已就绪：publisher_profiles / managers.accountType / ' +
      'products.ownerType + publisherSlot（仅新增结构，未回填业务数据）'
  )
}

export async function down(knex: Knex): Promise<void> {
  // 与仓库约定一致：migrate:down 已禁用。这里只保留结构回滚能力，供演练脚本使用。
  if (await hasIndex(knex, 'products', 'uniq_products_publisher_slot')) {
    await knex.raw('DROP INDEX `uniq_products_publisher_slot` ON `products`')
    console.log('[migration 20261231120000] 已移除 uniq_products_publisher_slot')
  }
  if (await hasColumn(knex, 'products', 'publisherSlot')) {
    await knex.raw('ALTER TABLE `products` DROP COLUMN `publisherSlot`')
    console.log('[migration 20261231120000] 已移除 products.publisherSlot')
  }
  if (await hasColumn(knex, 'products', 'ownerType')) {
    await knex.raw('ALTER TABLE `products` DROP COLUMN `ownerType`')
    console.log('[migration 20261231120000] 已移除 products.ownerType')
  }
  if (await hasIndex(knex, 'managers', 'idx_managers_accountType')) {
    await knex.raw('DROP INDEX `idx_managers_accountType` ON `managers`')
    console.log('[migration 20261231120000] 已移除 idx_managers_accountType')
  }
  if (await hasColumn(knex, 'managers', 'accountType')) {
    await knex.raw('ALTER TABLE `managers` DROP COLUMN `accountType`')
    console.log('[migration 20261231120000] 已移除 managers.accountType')
  }
  if (await hasTable(knex, PUBLISHER_TABLE)) {
    await knex.schema.dropTable(PUBLISHER_TABLE)
    console.log(`[migration 20261231120000] 已移除 ${PUBLISHER_TABLE}`)
  }
  console.log('[migration 20261231120000] managers.role 为补列，回滚时保留（鉴权代码按列存在兼容）')
}
