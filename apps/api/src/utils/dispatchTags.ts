import type { DispatchChangeTag } from '@promo/shared/types'

/**
 * 派单变更标签判定（服务端）
 *
 * 与「一键派单 → 导出表格」的「更新状态」列同口径：
 * 对比最近两次成功导出的快照，得出每个产品相对上一次派单的净变化。
 * 判定规则与 apps/admin/src/views/category/utils.ts 的 computeDispatchDiff 保持一致：
 * - 最新快照有、上一份没有 → 上新
 * - 价格（精确到分）升高 / 降低 → 涨价 / 降价
 * - 单选框组（label / limit / redirectUrl，含顺序）变化 → 换文件
 * - 无变化不产出标签
 */

import { toCents as toCentsFromYuan } from './moneyDualWrite.js'

/** 单个产品只展示一个水印；同时命中多个时按此优先级取最需要注意的一个 */
const TAG_PRIORITY: readonly DispatchChangeTag[] = ['file', 'price_up', 'price_down', 'new']

export interface DispatchTagSnapshotOption {
  label?: string
  limit?: string
  redirectUrl?: string
  scanImageUrl?: string
}

export interface DispatchTagSnapshotItem {
  id: string
  price: number | string
  options?: DispatchTagSnapshotOption[]
}

/** 归一化单选框组：只保留可编辑字段，统一转字符串，保持原顺序 */
const normalizeOptions = (options?: DispatchTagSnapshotOption[]) =>
  (options || []).map(option => ({
    label: String(option.label ?? '').trim(),
    limit: String(option.limit ?? '').trim(),
    redirectUrl: String(option.redirectUrl ?? '').trim(),
    scanImageUrl: String(option.scanImageUrl ?? '').trim(),
  }))

/** 单选框组逐项比对：新增/删除/修改任一可编辑字段或顺序变化均视为「换文件」 */
const isOptionsChanged = (current: DispatchTagSnapshotOption[], previous: DispatchTagSnapshotOption[]): boolean => {
  if (current.length !== previous.length) return true
  return current.some((option, index) => {
    const prev = previous[index]
    return option.label !== prev.label
      || option.limit !== prev.limit
      || option.redirectUrl !== prev.redirectUrl
      || option.scanImageUrl !== prev.scanImageUrl
  })
}

/**
 * 计算产品 → 变更标签。
 * @param currentItems 最新一次派单快照
 * @param previousItems 上一次派单快照
 * @returns 仅有变化的产品才会出现在 Map 中；无基线（不足两份快照）时返回空 Map
 */
export function computeDispatchTagMap(
  currentItems: DispatchTagSnapshotItem[] | null | undefined,
  previousItems: DispatchTagSnapshotItem[] | null | undefined
): Map<string, DispatchChangeTag> {
  const tagByProductId = new Map<string, DispatchChangeTag>()
  if (!currentItems?.length || !previousItems?.length) return tagByProductId

  const previousMap = new Map(previousItems.map(item => [item.id, item]))

  currentItems.forEach((item) => {
    const previous = previousMap.get(item.id)
    const hits: DispatchChangeTag[] = []

    if (!previous) {
      hits.push('new')
    } else {
      // 价格折算为「分」：与派单表同口径，精确到分（统一走 moneyDualWrite 换算）
      const currentCents = toCentsFromYuan(item.price) ?? 0
      const previousCents = toCentsFromYuan(previous.price) ?? 0
      if (currentCents > previousCents) hits.push('price_up')
      if (currentCents < previousCents) hits.push('price_down')
      if (isOptionsChanged(normalizeOptions(item.options), normalizeOptions(previous.options))) hits.push('file')
    }

    if (hits.length === 0) return
    const tag = TAG_PRIORITY.find(candidate => hits.includes(candidate))
    if (tag) tagByProductId.set(item.id, tag)
  })

  return tagByProductId
}
