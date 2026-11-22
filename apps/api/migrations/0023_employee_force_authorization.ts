import type { Knex } from 'knex'

/**
 * 强制切换存量员工为「必须授权登录」。
 *
 * 0022 已在部分环境执行过（当时回填为 0），本迁移负责数据修正：
 * 将所有员工的 requiresAuthorization 统一置为 1。
 *
 * 幂等：仅更新仍为 0 的行。
 */
export async function up(knex: Knex): Promise<void> {
  const updated = await knex('employees')
    .where({ requiresAuthorization: false })
    .update({ requiresAuthorization: true })

  if (updated > 0) {
    console.log(`[migration 0023] 已将 ${updated} 名存量员工切换为必须授权登录`)
  }
}

export async function down(knex: Knex): Promise<void> {
  // 不回退：强制切换属于不可逆的账号安全策略
}
