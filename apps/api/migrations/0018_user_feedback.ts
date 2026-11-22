import type { Knex } from 'knex'

/**
 * 用户意见反馈。
 *
 * 设计要点：
 * - 只新增表，不改任何旧表；提交时把昵称/手机号/团队名快照进来，后台列表无需联表；
 * - 身份可能缺失（游客），用 submitterRole = 'guest' 标记；
 * - 本期只有 unread / processed 两种状态，不做回复与导出；
 * - source 预留入口标识（当前为 banner），便于以后从个人中心等位置进入。
 *
 * 幂等：建表前检查 information_schema，重复执行不报错。
 */

const TABLE = 'user_feedback'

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
      table.string('id', 64).primary()
      // 建议正文：纯文本，后台插值渲染，不使用 v-html
      table.string('content', 1000).notNullable()
      // 选填联系方式；登录用户提交时前端默认预填手机号
      table.string('contact', 100).notNullable().defaultTo('')
      // 提交人快照：游客为空
      table.string('submitterId', 64).notNullable().defaultTo('')
      // user / employee / guest
      table.string('submitterRole', 20).notNullable().defaultTo('guest')
      table.string('submitterName', 100).notNullable().defaultTo('')
      table.string('submitterPhone', 32).notNullable().defaultTo('')
      // 员工取主账户团队名
      table.string('teamName', 100).notNullable().defaultTo('')
      // 入口标识：当前为 banner
      table.string('source', 50).notNullable().defaultTo('banner')
      // unread / processed
      table.string('status', 20).notNullable().defaultTo('unread')
      table.string('handledBy', 100).notNullable().defaultTo('')
      table.datetime('handledAt').nullable()
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

      table.index(['status', 'createdAt'], 'idx_uf_status_created')
      table.index(['submitterId'], 'idx_uf_submitter')
    })
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE)
}
