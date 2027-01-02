import type { PoolConnection } from 'mysql2/promise'

const PUBLISHER_CHANNEL_PREFIX = '团队渠道_'
const MANAGER_NAME_MAX_LENGTH = 200
const WHITESPACE = /[\s\u3000]+/g

/** 保存团队放单渠道展示名的业务表；金额、状态与归属字段均不在同步范围内 */
const CHANNEL_NAME_TARGETS = [
  { table: 'product_listing_requests', column: 'managerName' },
  { table: 'settlement_batches', column: 'managerNameSnapshot' },
  { table: 'platform_receipts', column: 'managerNameSnapshot' },
  { table: 'team_tail_settlements', column: 'managerNameSnapshot' },
] as const

/**
 * 团队放单在经理端展示的渠道名称。
 *
 * managers.teamName 仍按既有口径留空，团队标识只写入 username/name 展示字段；
 * 用户尚未填写团队名时使用用户 ID 尾号，避免空名称。按 Unicode 字符截断，
 * 与 managers.username/name 的 VARCHAR(200) 及 MySQL LEFT(..., 200) 口径一致。
 */
export function publisherChannelNameOf(teamName?: string | null, userId = ''): string {
  const normalizedTeamName = String(teamName ?? '').replace(WHITESPACE, ' ').trim()
  const suffix = normalizedTeamName || String(userId).trim().slice(-6) || '未命名'
  return Array.from(`${PUBLISHER_CHANNEL_PREFIX}${suffix}`)
    .slice(0, MANAGER_NAME_MAX_LENGTH)
    .join('')
}

/** 用户团队改名时，在同一事务内同步其团队放单渠道展示名。 */
export async function syncPublisherChannelNameTx(
  conn: PoolConnection,
  userId: string,
  teamName: string
): Promise<void> {
  const channelName = publisherChannelNameOf(teamName, userId)
  await conn.query(
    `UPDATE managers AS m
     JOIN publisher_profiles AS p ON p.managerId = m.id
        SET m.username = ?, m.name = ?, m.updatedAt = NOW()
      WHERE p.userId = ?`,
    [channelName, channelName, userId]
  )

  // 上架审核与结算保存了展示名快照；只同步该用户的团队放单记录，普通经理快照不变
  for (const target of CHANNEL_NAME_TARGETS) {
    await conn.query(
      `UPDATE ${target.table} AS r
       JOIN publisher_profiles AS p ON p.managerId = r.managerId
          SET r.${target.column} = ?, r.updatedAt = NOW()
        WHERE p.userId = ? AND r.${target.column} <> ?`,
      [channelName, userId, channelName]
    )
  }
}
