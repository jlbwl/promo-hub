/**
 * TeamNameService - 团队名称唯一性
 *
 * 团队名称与渠道名称（managers.teamName）共用同一命名空间。
 * 统一口径：
 * - 展示名 = 去首尾空白（含全角空格）+ 连续空白折叠为单个半角空格，保留大小写；
 * - 比较键 teamNameKey = 展示名 toLowerCase()。
 *
 * 数据库兜底：team_name_registry(nameKey 主键) 与写入同事务，跨 users/managers 兜住并发。
 * 注册表尚未迁移时自动降级为「只查 users/managers」，避免代码先于迁移上线时注册整体失败。
 */
import type { PoolConnection } from 'mysql2/promise'
import { getErrorMessage, throwBadRequest, throwConflict } from '@promo/shared'
import { query, queryOne, withTransaction } from '../data/index.js'
import { renameProductTeamScope } from '../data/productTeamScope.js'
import logger from '../utils/logger.js'
import { syncPublisherChannelNameTx } from './PublisherChannelService.js'

export const TEAM_NAME_MAX_LENGTH = 200

export const TEAM_NAME_TAKEN_MESSAGE = '该团队名称已被使用，请更换后重试'
export const TEAM_NAME_RACE_MESSAGE = '该团队名称刚刚被占用，请刷新后重试'
export const TEAM_NAME_CARD_TAKEN_MESSAGE = '该团队名称已被其他收款信息占用，请更换名称'

export type TeamNameOwnerType = 'user' | 'manager'

const REGISTRY_TABLE = 'team_name_registry'
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
const WHITESPACE = /[\s\u3000]+/g

/** 展示名归一化：保留大小写，仅收敛空白 */
export function normalizeTeamName(raw?: string | null): string {
  if (!raw) return ''
  return String(raw).replace(WHITESPACE, ' ').trim()
}

/** 比较键：归一化 + 小写，必须与注册表 nameKey 口径一致 */
export function teamNameKeyOf(raw?: string | null): string {
  return normalizeTeamName(raw).toLowerCase()
}

/** 校验并返回展示名；空名/超长/控制字符直接 400 */
export function ensureValidTeamName(raw?: string | null): string {
  const name = normalizeTeamName(raw)
  if (!name) throwBadRequest('请输入团队名称')
  if (CONTROL_CHARS.test(name)) throwBadRequest('团队名称包含不可用字符')
  if (name.length > TEAM_NAME_MAX_LENGTH) {
    throwBadRequest(`团队名称最多 ${TEAM_NAME_MAX_LENGTH} 个字符`)
  }
  return name
}

// 注册表可用性只探测一次：迁移上线会伴随进程重启，缓存结果足够
let registryReadyState: boolean | undefined

async function isRegistryReady(): Promise<boolean> {
  if (registryReadyState !== undefined) return registryReadyState
  try {
    const row = await queryOne(
      'SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1',
      [REGISTRY_TABLE]
    )
    registryReadyState = !!row
  } catch (error) {
    registryReadyState = false
    logger.warn('[TeamName] 检查 team_name_registry 失败', { error: getErrorMessage(error) })
  }
  if (!registryReadyState) {
    logger.warn('[TeamName] team_name_registry 未迁移，暂只做应用层唯一性校验')
  }
  return registryReadyState
}

/** 事务内外统一的行查询：有连接走连接，否则走连接池 */
async function runRows<T>(
  conn: PoolConnection | undefined,
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  if (conn) {
    const [rows] = await conn.query(sql, params)
    return rows as T[]
  }
  return (await query(sql, params)) as T[]
}

/** 单行查询：无事务连接时复用 data 层 queryOne，保持与其余 service 一致 */
async function runOne<T>(
  conn: PoolConnection | undefined,
  sql: string,
  params: unknown[] = []
): Promise<T | null> {
  if (conn) {
    const [rows] = await conn.query(sql, params)
    return ((rows as T[])[0] as T) || null
  }
  return queryOne<T>(sql, params)
}

function isDuplicateKeyError(error: unknown): boolean {
  const e = error as { code?: string; errno?: number }
  return e?.code === 'ER_DUP_ENTRY' || e?.errno === 1062
}

/**
 * 校验名称可用（排除自身）：users → managers → 注册表。
 * 先查业务表是为了覆盖注册表还没写入的历史名称。
 */
export async function assertTeamNameAvailable(
  rawName: string,
  options: { excludeOwnerId?: string; conn?: PoolConnection } = {}
): Promise<string> {
  const name = ensureValidTeamName(rawName)
  const key = teamNameKeyOf(name)
  const excludeOwnerId = options.excludeOwnerId || ''

  const userHit = await runOne<{ id: string }>(
    options.conn,
    'SELECT id FROM users WHERE LOWER(TRIM(teamName)) = ? AND id <> ? LIMIT 1',
    [key, excludeOwnerId]
  )
  if (userHit) throwConflict(TEAM_NAME_TAKEN_MESSAGE)

  const managerHit = await runOne<{ id: string }>(
    options.conn,
    'SELECT id FROM managers WHERE LOWER(TRIM(teamName)) = ? AND id <> ? LIMIT 1',
    [key, excludeOwnerId]
  )
  if (managerHit) throwConflict(TEAM_NAME_TAKEN_MESSAGE)

  if (await isRegistryReady()) {
    const registryHit = await runOne<{ ownerId: string }>(
      options.conn,
      `SELECT ownerId FROM ${REGISTRY_TABLE} WHERE nameKey = ? LIMIT 1`,
      [key]
    )
    if (registryHit && registryHit.ownerId !== excludeOwnerId) {
      throwConflict(TEAM_NAME_TAKEN_MESSAGE)
    }
  }

  return name
}

/** 在事务内占用名称；主键冲突即并发撞名（同一 owner 重复提交视为幂等） */
export async function reserveTeamName(
  conn: PoolConnection | undefined,
  name: string,
  ownerType: TeamNameOwnerType,
  ownerId: string
): Promise<void> {
  if (!(await isRegistryReady())) return
  const key = teamNameKeyOf(name)
  try {
    await runRows(
      conn,
      `INSERT INTO ${REGISTRY_TABLE} (nameKey, name, ownerType, ownerId, updatedAt) VALUES (?, ?, ?, ?, NOW())`,
      [key, name, ownerType, ownerId]
    )
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error
    const existing = await runOne<{ ownerId: string }>(
      conn,
      `SELECT ownerId FROM ${REGISTRY_TABLE} WHERE nameKey = ? LIMIT 1`,
      [key]
    )
    if (existing?.ownerId === ownerId) return
    throwConflict(TEAM_NAME_RACE_MESSAGE)
  }
}

/** 释放名称（只删自己那一行） */
export async function releaseTeamName(
  conn: PoolConnection,
  nameKey: string,
  ownerId: string
): Promise<void> {
  if (!nameKey) return
  if (!(await isRegistryReady())) return
  await runRows(
    conn,
    `DELETE FROM ${REGISTRY_TABLE} WHERE nameKey = ? AND ownerId = ?`,
    [nameKey, ownerId]
  )
}

/**
 * 创建实体时占用团队名称：名称为空直接执行；非空则与写入同事务。
 * 事务内 reserve 失败会连带回滚 fn 中的插入。
 */
export async function withTeamNameReservation<T>(
  rawName: string | undefined,
  ownerType: TeamNameOwnerType,
  ownerId: string,
  fn: (conn?: PoolConnection) => Promise<T>
): Promise<T> {
  const name = normalizeTeamName(rawName)
  if (!name) return fn()

  const validName = await assertTeamNameAvailable(name)
  return withTransaction(async (conn) => {
    await reserveTeamName(conn, validName, ownerType, ownerId)
    return fn(conn)
  })
}

export interface RenameTeamNameParams {
  ownerId: string
  ownerType: TeamNameOwnerType
  oldName?: string | null
  newName: string
}

/**
 * 后台改名：同一事务内更新团队名、历史订单、收款信息卡与注册表。
 * 撞名（含目标名已有卡片）直接拒绝，不做合并。
 * @param afterUpdate 同一事务内跟进更新实体自身的其它字段（如 managers.name/username）
 */
export async function renameTeamName(
  params: RenameTeamNameParams,
  afterUpdate?: (conn: PoolConnection, name: string) => Promise<void>
): Promise<string> {
  const { ownerId, ownerType } = params
  const newName = ensureValidTeamName(params.newName)
  const oldName = normalizeTeamName(params.oldName)
  const newKey = teamNameKeyOf(newName)
  const oldKey = teamNameKeyOf(oldName)

  await withTransaction(async (conn) => {
    await assertTeamNameAvailable(newName, { excludeOwnerId: ownerId, conn })

    // 目标名已有卡片且不是本团队旧名：直接拒绝，避免覆盖别人的收款信息
    if (newKey !== oldKey) {
      const conflictCard = await runOne<{ id: string }>(
        conn,
        'SELECT id FROM customers WHERE LOWER(TRIM(groupName)) = ? LIMIT 1',
        [newKey]
      )
      if (conflictCard) throwConflict(TEAM_NAME_CARD_TAKEN_MESSAGE)
    }

    if (ownerType === 'user') {
      await runRows(conn, 'UPDATE users SET teamName = ?, updatedAt = NOW() WHERE id = ?', [
        newName,
        ownerId,
      ])
      // 团队放单的 managers.teamName 为空，需单独同步 username/name 展示字段
      await syncPublisherChannelNameTx(conn, ownerId, newName)
    } else {
      await runRows(conn, 'UPDATE managers SET teamName = ?, updatedAt = NOW() WHERE id = ?', [
        newName,
        ownerId,
      ])
    }

    // 历史订单的团队名快照跟随改名，账单/列表口径保持一致
    await runRows(conn, 'UPDATE orders SET teamName = ?, updatedAt = NOW() WHERE userId = ?', [
      newName,
      ownerId,
    ])

    // 收款信息卡按名称关联：不同步就会产生孤儿卡片
    if (oldKey) {
      await runRows(
        conn,
        'UPDATE customers SET groupName = ?, updatedAt = NOW() WHERE LOWER(TRIM(groupName)) = ?',
        [newName, oldKey]
      )
    }

    // 订单资源分配按团队比较键关联：不同步会让已分配给该团队的产品在改名后突然不可见
    await renameProductTeamScope(conn, oldKey, newKey, newName)

    if (afterUpdate) await afterUpdate(conn, newName)

    if (newKey !== oldKey) {
      await reserveTeamName(conn, newName, ownerType, ownerId)
      if (oldKey) await releaseTeamName(conn, oldKey, ownerId)
    }
  })

  return newName
}
