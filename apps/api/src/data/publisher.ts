import type { PoolConnection } from 'mysql2/promise'
import { query, queryOne } from '../db.js'
import { columnExists } from './utils.js'

/**
 * 放单者（经理账号子类型）读取口径。
 *
 * 背景：放单者复用 managers 行 + JWT role=manager，仅用 managers.accountType 区分；
 * 详细方案见 docs/用户端我要放单_实现方案与分析.md §3.3。
 */

export type ManagerAccountType = 'manager' | 'publisher'

/** 放单者默认名额：与 publisher_profiles.quota 默认值保持一致 */
const DEFAULT_PUBLISHER_QUOTA = 1

/**
 * 读取经理账号子类型。
 *
 * accountType 列由迁移 20261231120000 新增；列不存在（未迁移环境）时一律按普通经理处理，
 * 保证上线顺序无关、也不会因为缺列让建品链路报 SQL 错误。
 */
export async function readManagerAccountType(managerId: string): Promise<ManagerAccountType> {
  if (!managerId) return 'manager'
  if (!(await columnExists('managers', 'accountType'))) return 'manager'

  const row = await queryOne<{ accountType?: string | null }>(
    'SELECT accountType FROM managers WHERE id = ?',
    [managerId]
  )
  return row?.accountType === 'publisher' ? 'publisher' : 'manager'
}

/**
 * 读取放单者名额（publisher_profiles.quota）。
 * 档案行缺失时按默认值 1 处理：P0 阶段放单档案由运营开通，代码不依赖档案存在性。
 */
export async function readPublisherQuota(managerId: string): Promise<number> {
  const row = await queryOne<{ quota?: number | string | null }>(
    'SELECT quota FROM publisher_profiles WHERE managerId = ?',
    [managerId]
  )
  const quota = Number(row?.quota ?? DEFAULT_PUBLISHER_QUOTA)
  return Number.isFinite(quota) && quota > 0 ? Math.floor(quota) : DEFAULT_PUBLISHER_QUOTA
}

/**
 * 统计经理名下产品数（占额口径：行存在即占额，删除才释放）。
 * 产品删除是物理删除，因此这里不需要过滤软删标记。
 */
export async function countManagerProducts(managerId: string): Promise<number> {
  const row = await queryOne<{ total?: number | string | null }>(
    'SELECT COUNT(*) AS total FROM products WHERE managerId = ?',
    [managerId]
  )
  return Number(row?.total ?? 0)
}

/** 放单身份档案（publisher_profiles）读取口径 */
export interface PublisherProfileRow {
  userId: string
  managerId: string
  status: string
  quota: number
  source: string
  enabledAt: string | null
  disabledAt: string | null
}

const PROFILE_COLUMNS = 'userId, managerId, status, quota, source, enabledAt, disabledAt'

/** 按用户查放单档案：一个用户最多一条（userId 主键） */
export async function readPublisherProfileByUserId(userId: string): Promise<PublisherProfileRow | null> {
  if (!userId) return null
  return queryOne<PublisherProfileRow>(
    `SELECT ${PROFILE_COLUMNS} FROM publisher_profiles WHERE userId = ? LIMIT 1`,
    [userId]
  )
}

/** 按经理主体查放单档案：一个 manager 行最多被一个用户认领（managerId 唯一） */
export async function readPublisherProfileByManagerId(
  managerId: string
): Promise<PublisherProfileRow | null> {
  if (!managerId) return null
  return queryOne<PublisherProfileRow>(
    `SELECT ${PROFILE_COLUMNS} FROM publisher_profiles WHERE managerId = ? LIMIT 1`,
    [managerId]
  )
}

/** 开通放单身份：档案行与 managers 行必须在同一事务内落库，避免「有账号无档案」 */
export async function insertPublisherProfile(
  input: { userId: string; managerId: string; source?: string; quota?: number },
  conn?: PoolConnection
): Promise<void> {
  const sql = `INSERT INTO publisher_profiles
      (userId, managerId, status, quota, source, enabledAt, createdAt, updatedAt)
    VALUES (?, ?, 'active', ?, ?, NOW(), NOW(), NOW())`
  const values = [
    input.userId,
    input.managerId,
    input.quota ?? DEFAULT_PUBLISHER_QUOTA,
    input.source || 'manual',
  ]
  if (conn) {
    await conn.query(sql, values)
    return
  }
  await query(sql, values)
}

/** 启停放单身份：启停时间按状态成对更新，另一侧置空 */
export async function updatePublisherProfileStatus(
  managerId: string,
  status: 'active' | 'disabled',
  conn?: PoolConnection
): Promise<void> {
  const sql =
    status === 'active'
      ? `UPDATE publisher_profiles
            SET status = 'active', enabledAt = NOW(), disabledAt = NULL, updatedAt = NOW()
          WHERE managerId = ?`
      : `UPDATE publisher_profiles
            SET status = 'disabled', disabledAt = NOW(), updatedAt = NOW()
          WHERE managerId = ?`
  if (conn) {
    await conn.query(sql, [managerId])
    return
  }
  await query(sql, [managerId])
}

/**
 * 未结清应缴（平台应收）统计。
 *
 * 口径：周期单据未确认即视为未结清，`dueAmountCents > 0` 才算欠款；
 * 仅用于放单者的「新建/上架」前置校验，不作为尾款打款条件（方案 §12.7 明确区分）。
 */
export async function readManagerUnsettledDue(
  managerId: string
): Promise<{ receiptCount: number; dueAmountCents: number }> {
  const row = await queryOne<{ total?: number | string | null; due?: number | string | null }>(
    `SELECT COUNT(*) AS total, COALESCE(SUM(dueAmountCents), 0) AS due
       FROM platform_receipts
      WHERE managerId = ? AND status <> 'confirmed' AND dueAmountCents > 0`,
    [managerId]
  )
  return {
    receiptCount: Number(row?.total ?? 0),
    dueAmountCents: Number(row?.due ?? 0),
  }
}

/**
 * 统计近 N 天产品建/删次数（放单者换品冷却只记数与告警，不直接拒绝）。
 * 数据来自 operation_logs：放单者建品/删品由产品接口写入审计（方案 §7.2 R4）。
 */
export async function countRecentProductOps(managerId: string, days = 7): Promise<number> {
  const row = await queryOne<{ total?: number | string | null }>(
    `SELECT COUNT(*) AS total FROM operation_logs
      WHERE adminId = ? AND targetType = 'product'
        AND operationType IN ('create', 'delete')
        AND createdAt >= DATE_SUB(NOW(), INTERVAL ? DAY)`,
    [managerId, days]
  )
  return Number(row?.total ?? 0)
}
