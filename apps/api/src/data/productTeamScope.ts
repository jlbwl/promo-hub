import type { PoolConnection } from 'mysql2/promise'
import { query, queryOne, withTransaction } from '../db.js'

/**
 * 订单资源分配（产品 → 可见团队）持久化。
 *
 * 数据模型：
 * - products.teamScope：'all' | 'specified'，默认 'all'，存量产品即全部团队可见；
 * - product_team_scopes：指定团队明细，团队标识沿用 users.teamName 口径。
 *
 * 本模块只做 SQL 与结构映射，入参归一化与可见性判定在 ProductTeamScopeService 中完成。
 */

export type ProductTeamScopeMode = 'all' | 'specified'

export interface ProductTeamScopeEntry {
  /** 比较键：归一化 + 小写 */
  teamKey: string
  /** 展示名：后台回显用 */
  teamName: string
}

export interface ProductTeamScope {
  mode: ProductTeamScopeMode
  teams: ProductTeamScopeEntry[]
}

const PRODUCTS = 'products'
const SCOPE_COLUMN = 'teamScope'
const SCOPES_TABLE = 'product_team_scopes'

/** 列是否存在只探测一次：迁移上线伴随进程重启，缓存结果足够（与 TeamNameService 同策略） */
let columnReadyState: boolean | undefined

export async function hasProductTeamScopeColumn(): Promise<boolean> {
  if (columnReadyState !== undefined) return columnReadyState
  try {
    const row = await queryOne(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
      [PRODUCTS, SCOPE_COLUMN]
    )
    columnReadyState = !!row
  } catch {
    columnReadyState = false
  }
  return columnReadyState
}

/** 仅测试使用：重置列探测缓存 */
export function resetProductTeamScopeColumnCache(): void {
  columnReadyState = undefined
}

function toMode(value: unknown): ProductTeamScopeMode {
  return String(value || '').trim().toLowerCase() === 'specified' ? 'specified' : 'all'
}

/**
 * 批量读取产品的可见范围模式。
 * 列未迁移时一律按 'all' 处理，保证代码先于迁移上线也不会报错。
 */
export async function readProductScopeModes(
  productIds: string[]
): Promise<Map<string, ProductTeamScopeMode>> {
  const result = new Map<string, ProductTeamScopeMode>()
  const ids = productIds.filter(Boolean)
  if (ids.length === 0) return result
  if (!(await hasProductTeamScopeColumn())) {
    ids.forEach((id) => result.set(id, 'all'))
    return result
  }

  const placeholders = ids.map(() => '?').join(',')
  const rows = (await query(
    `SELECT id, ${SCOPE_COLUMN} AS teamScope FROM ${PRODUCTS} WHERE id IN (${placeholders})`,
    ids
  )) as Array<{ id: string; teamScope?: string | null }>
  rows.forEach((row) => result.set(row.id, toMode(row.teamScope)))
  ids.forEach((id) => {
    if (!result.has(id)) result.set(id, 'all')
  })
  return result
}

/** MySQL 表不存在：迁移未执行时的唯一可容忍错误（其余错误必须抛出，不能掩盖故障） */
function isMissingTableError(error: unknown): boolean {
  const e = error as { code?: string; errno?: number }
  return e?.code === 'ER_NO_SUCH_TABLE' || e?.errno === 1146
}

/**
 * 批量读取指定团队明细。
 * 关联表未迁移时（代码先于迁移上线）按「无指定团队」处理，让产品维持全部团队可见，
 * 避免详情/下单直接 5xx；其它数据库错误照常抛出，不静默吞掉。
 */
export async function readProductScopeEntries(
  productIds: string[]
): Promise<Map<string, ProductTeamScopeEntry[]>> {
  const result = new Map<string, ProductTeamScopeEntry[]>()
  const ids = Array.from(new Set(productIds.filter(Boolean)))
  if (ids.length === 0) return result

  const placeholders = ids.map(() => '?').join(',')
  let rows: Array<{ productId: string; teamKey: string; teamName: string }>
  try {
    rows = (await query(
      `SELECT productId, teamKey, teamName FROM ${SCOPES_TABLE} WHERE productId IN (${placeholders}) ORDER BY teamName`,
      ids
    )) as Array<{ productId: string; teamKey: string; teamName: string }>
  } catch (error) {
    if (!isMissingTableError(error)) throw error
    return result
  }
  rows.forEach((row) => {
    const list = result.get(row.productId) || []
    list.push({ teamKey: row.teamKey, teamName: row.teamName })
    result.set(row.productId, list)
  })
  return result
}

/** 批量读取完整可见范围（模式 + 指定团队） */
export async function readProductTeamScopes(
  productIds: string[]
): Promise<Map<string, ProductTeamScope>> {
  const ids = Array.from(new Set(productIds.filter(Boolean)))
  const result = new Map<string, ProductTeamScope>()
  if (ids.length === 0) return result

  const modes = await readProductScopeModes(ids)
  const entries = await readProductScopeEntries(ids)
  ids.forEach((id) => {
    result.set(id, {
      mode: modes.get(id) || 'all',
      teams: entries.get(id) || [],
    })
  })
  return result
}

/**
 * 覆盖写入产品可见范围：
 * 模式与明细放在同一事务，避免出现「specified 但明细为空」的中间态。
 */
export async function replaceProductTeamScope(
  productId: string,
  mode: ProductTeamScopeMode,
  teams: ProductTeamScopeEntry[]
): Promise<void> {
  await withTransaction(async (conn) => {
    if (await hasProductTeamScopeColumn()) {
      await conn.query(`UPDATE ${PRODUCTS} SET ${SCOPE_COLUMN} = ?, updatedAt = NOW() WHERE id = ?`, [
        mode,
        productId,
      ])
    }
    await conn.query(`DELETE FROM ${SCOPES_TABLE} WHERE productId = ?`, [productId])
    if (mode === 'specified' && teams.length > 0) {
      await conn.query(
        `INSERT INTO ${SCOPES_TABLE} (productId, teamKey, teamName, createdAt) VALUES ?`,
        [teams.map((team) => [productId, team.teamKey, team.teamName])]
      )
    }
  })
}

/**
 * 团队改名同步：把关联表里的旧比较键改成新比较键。
 * 与 TeamNameService.renameTeamName 同一事务调用，避免改完名字分配结果失效。
 */
export async function renameProductTeamScope(
  conn: PoolConnection,
  oldKey: string,
  newKey: string,
  newName: string
): Promise<void> {
  if (!oldKey || oldKey === newKey) return
  // 目标键已存在（并发改到同名团队）时先删旧行，避免主键冲突
  await conn.query(`DELETE FROM ${SCOPES_TABLE} WHERE teamKey = ?`, [newKey])
  await conn.query(`UPDATE ${SCOPES_TABLE} SET teamKey = ?, teamName = ? WHERE teamKey = ?`, [
    newKey,
    newName,
    oldKey,
  ])
}

/** 团队下拉选项：用户端团队 = users.teamName 去重，保持展示名口径 */
export async function readDistinctUserTeamNames(): Promise<string[]> {
  const rows = (await query(
    `SELECT DISTINCT TRIM(teamName) AS teamName FROM users
      WHERE teamName IS NOT NULL AND TRIM(teamName) <> ''
      ORDER BY teamName`
  )) as Array<{ teamName: string }>
  return rows.map((row) => row.teamName).filter(Boolean)
}
