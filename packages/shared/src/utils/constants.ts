/**
 * 通用常量
 */

/** 分页默认值 */
export const DEFAULT_PAGE_SIZE = 10
export const PAGE_SIZE_OPTIONS = [10, 20, 50, 100]

/** 文件上传大小限制 (MB) */
export const MAX_UPLOAD_SIZE = 5

/** 支持的图片格式 */
export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

/**
 * 订单自动合并去重：三端（用户端 / 经理端 / 管理端）统一标记
 * - 判定：主记录 mergedCount > 0 即表示该订单合并过重复单
 * - 文案：统一为「已合并去重」/「已合并去重 · N 条」
 * - 颜色语义：三端均使用成功色（绿色）标签
 */
export const MERGED_ORDER_TAG_TEXT = '已合并去重'

/** 是否为合并过重复单的主记录 */
export function isMergedOrder(order?: { mergedCount?: number | null } | null): boolean {
  return Number(order?.mergedCount || 0) > 0
}

/** 统一合并标记文案：有合并条数时追加「 · N 条」 */
export function formatMergedOrderTag(mergedCount?: number | null): string {
  const count = Number(mergedCount || 0)
  return count > 0 ? `${MERGED_ORDER_TAG_TEXT} · ${count} 条` : MERGED_ORDER_TAG_TEXT
}
