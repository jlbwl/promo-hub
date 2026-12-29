import type { Request, Response } from 'express'
import { getErrorMessage } from '@promo/shared'
import { readAdminById } from '../data/index.js'
import {
  insertDispatchSnapshot,
  readLatestDispatchSnapshot,
  type DispatchSnapshotItem,
  type DispatchSnapshotOption,
} from '../data/dispatchSnapshot.js'
import { sendError, sendSuccess } from '../utils/response.js'
import logger from '../utils/logger.js'

/** 单次快照条数上限：防止异常请求写入超大 JSON */
const MAX_ITEMS = 5000
/** 单个产品的单选框组条数上限 */
const MAX_OPTIONS = 200
/** 单字段长度上限（描述为剥离标签后的纯文本，正常远小于此值） */
const MAX_TEXT_LENGTH = 20000

function asText(value: unknown, max = MAX_TEXT_LENGTH): string {
  if (typeof value !== 'string') return ''
  return value.slice(0, max)
}

/** 归一化单选框组：只保留可编辑字段，统一转字符串，保持原顺序 */
function normalizeOptions(raw: unknown): DispatchSnapshotOption[] | null {
  if (raw == null) return []
  if (!Array.isArray(raw) || raw.length > MAX_OPTIONS) return null
  return raw.map((opt) => {
    const item = (opt || {}) as Record<string, unknown>
    return {
      label: asText(item.label, 1000),
      limit: asText(item.limit, 1000),
      redirectUrl: asText(item.redirectUrl, 2000),
      scanImageUrl: asText(item.scanImageUrl, 2000),
    }
  })
}

function normalizeItem(raw: unknown): DispatchSnapshotItem | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const id = asText(item.id, 200)
  if (!id) return null

  const price = Number(item.price)
  if (!Number.isFinite(price)) return null

  const options = normalizeOptions(item.options)
  if (!options) return null

  return {
    id,
    categoryName: asText(item.categoryName, 500),
    title: asText(item.title, 1000),
    price,
    description: asText(item.description),
    options,
  }
}

/**
 * GET /admin/dispatch-export/baseline
 * 返回最新一份导出快照；从未导出过时返回空 items，由前端将「更新状态」列留空。
 */
export const getDispatchExportBaseline = async (_req: Request, res: Response): Promise<void> => {
  try {
    const snapshot = await readLatestDispatchSnapshot()
    sendSuccess(res, snapshot || { id: 0, exportedAt: '', exportedBy: '', exportedByName: '', itemCount: 0, items: [] })
  } catch (error) {
    logger.error('[派单导出] 读取基线失败:', { error: getErrorMessage(error) })
    sendError(res, '读取上次导出基线失败', 500)
  }
}

/**
 * POST /admin/dispatch-export/snapshots
 * 导出发起下载成功后写入本次快照，作为下一次导出的基线。
 */
export const saveDispatchExportSnapshot = async (req: Request, res: Response): Promise<void> => {
  const rawItems = (req.body || {}).items
  if (!Array.isArray(rawItems)) {
    sendError(res, 'items 必须为数组', 400)
    return
  }
  if (rawItems.length > MAX_ITEMS) {
    sendError(res, `items 数量超过上限（${MAX_ITEMS}）`, 400)
    return
  }

  const items: DispatchSnapshotItem[] = []
  for (const raw of rawItems) {
    const item = normalizeItem(raw)
    if (item) items.push(item)
  }
  if (items.length !== rawItems.length) {
    sendError(res, 'items 存在非法条目（缺少 id 或 price 非数字）', 400)
    return
  }

  try {
    const admin = req.user?.id ? await readAdminById(req.user.id) : null
    const exportedByName = admin?.name || req.user?.nickname || req.user?.phone || req.user?.id || ''
    const saved = await insertDispatchSnapshot(items, req.user?.id || '', exportedByName)
    sendSuccess(res, saved, '快照已保存')
  } catch (error) {
    logger.error('[派单导出] 保存快照失败:', { error: getErrorMessage(error) })
    sendError(res, '保存导出快照失败', 500)
  }
}
