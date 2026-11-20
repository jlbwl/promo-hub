import { query, queryOne } from '../db.js'

/**
 * 「一键派单 → 导出表格」快照持久化。
 * 每次成功导出写一份，读取时取最新一份作为「上次导出」基线。
 */
export interface DispatchSnapshotItem {
  /** 产品主键：唯一识别同一产品 */
  id: string
  /** 导出时的分类展示名（分类后续改名不影响历史下架行） */
  categoryName: string
  title: string
  /** 数据库原始金额（decimal(10,2)） */
  price: number
  /** 导出时表格展示的纯文本描述，用于还原「下架」行 */
  description: string
  /** 单选框组完整内容（label/limit/redirectUrl，按原顺序）：新增/删除/修改任一变化即视为「换文件」 */
  options: DispatchSnapshotOption[]
}

/** 单选框组内的可编辑字段（与 ProductOption 对齐，统一归一为字符串） */
export interface DispatchSnapshotOption {
  label: string
  limit: string
  redirectUrl: string
}

export interface DispatchSnapshot {
  id: number
  exportedAt: string
  exportedBy: string
  exportedByName: string
  itemCount: number
  items: DispatchSnapshotItem[]
}

interface DispatchSnapshotRow {
  id: number | string
  exportedAt: string
  exportedBy: string
  exportedByName: string
  itemCount: number | string
  items: string
}

/** 保留份数：只保留最近 N 份，足够对比且不让快照表无限增长 */
const KEEP_SNAPSHOTS = 20

function parseItems(raw: string): DispatchSnapshotItem[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/** 读取最新一份快照（无快照返回 null） */
export async function readLatestDispatchSnapshot(): Promise<DispatchSnapshot | null> {
  const row = (await queryOne(
    `SELECT id, exportedAt, exportedBy, exportedByName, itemCount, items
     FROM dispatch_export_snapshots
     ORDER BY id DESC
     LIMIT 1`
  )) as DispatchSnapshotRow | null

  if (!row) return null
  return {
    id: Number(row.id),
    exportedAt: row.exportedAt,
    exportedBy: row.exportedBy,
    exportedByName: row.exportedByName,
    itemCount: Number(row.itemCount) || 0,
    items: parseItems(row.items),
  }
}

/** 写入一份快照，并按保留策略截断历史 */
export async function insertDispatchSnapshot(
  items: DispatchSnapshotItem[],
  exportedBy: string,
  exportedByName: string
): Promise<{ id: number; exportedAt: string; itemCount: number }> {
  const result = (await query(
    `INSERT INTO dispatch_export_snapshots (exportedAt, exportedBy, exportedByName, itemCount, items)
     VALUES (NOW(), ?, ?, ?, ?)`,
    [exportedBy, exportedByName, items.length, JSON.stringify(items)]
  )) as unknown as { insertId?: number | string }

  await trimSnapshots()

  return {
    id: Number(result?.insertId) || 0,
    exportedAt: new Date().toISOString(),
    itemCount: items.length,
  }
}

/** 只保留最近 KEEP_SNAPSHOTS 份；清理失败不影响本次写入结果 */
async function trimSnapshots(): Promise<void> {
  try {
    const cutoff = (await queryOne(
      `SELECT id FROM dispatch_export_snapshots ORDER BY id DESC LIMIT 1 OFFSET ${KEEP_SNAPSHOTS - 1}`
    )) as { id: number | string } | null

    if (!cutoff) return
    await query('DELETE FROM dispatch_export_snapshots WHERE id < ?', [Number(cutoff.id)])
  } catch {
    // 清理属于后台维护动作，失败时保留历史数据即可，不能让导出方看到「保存失败」
  }
}
