/* eslint-disable no-console -- 迁移脚本需要输出回填结果 */
import type { Knex } from 'knex'

/**
 * 将存量团队放单的随机账号名回填为「团队渠道_用户团队名」。
 *
 * 只更新 managers.username/name 展示字段；managers.teamName、订单、结算与
 * publisher_profiles 归属关系均不变。无团队名时沿用用户 ID 尾号兜底。
 * 重复执行仅处理名称不一致的行，普通渠道经理不在 publisher_profiles 中，不会被更新。
 */
export async function up(knex: Knex): Promise<void> {
  const channelName = `LEFT(CONCAT('团队渠道_', COALESCE(NULLIF(TRIM(u.teamName), ''), RIGHT(p.userId, 6), '未命名')), 200)`
  const result = await knex.raw(
    `UPDATE managers AS m
     JOIN publisher_profiles AS p ON p.managerId = m.id
     JOIN users AS u ON u.id = p.userId
        SET m.username = ${channelName},
            m.name = ${channelName},
            m.updatedAt = NOW()
      WHERE COALESCE(m.username, '') <> ${channelName}
         OR COALESCE(m.name, '') <> ${channelName}`
  )
  const affected = Number((result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows || 0)
  console.log(`[migration 20270102093000] 已回填 ${affected} 个团队放单渠道名称`)
}

export async function down(): Promise<void> {
  // 业务展示数据回填不可逆；仓库约定 migrate:down 已禁用。
  console.log('[migration 20270102093000] 团队放单渠道名称回填不回滚')
}
