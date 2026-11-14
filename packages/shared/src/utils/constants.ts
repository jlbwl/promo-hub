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

/**
 * 被合并记录来源：三端统一文案
 * - user：用户端下单（含分享链接访客单）
 * - manager：经理端代下单（当前由员工子账号代下单落库）
 */
export const MERGED_ORDER_SOURCE_LABELS: Record<'user' | 'manager', string> = {
  user: '用户端下单',
  manager: '经理端代下单',
}

/** 合并明细来源文案，未知值回退为用户端下单 */
export function formatMergedOrderSourceLabel(source?: string | null): string {
  return source === 'manager' ? MERGED_ORDER_SOURCE_LABELS.manager : MERGED_ORDER_SOURCE_LABELS.user
}

/** 合并明细空态文案 */
export const MERGED_ORDER_EMPTY_TEXT = '暂无合并记录'

/** 合并底账角色文案：主记录保留生效，其余为被去重的重复提交 */
export const MERGED_ORDER_ROLE_LABELS: Record<'master' | 'merged', string> = {
  master: '保留',
  merged: '已合并',
}

/** 合并底账角色文案，未知值按被合并记录处理 */
export function formatMergedOrderRoleLabel(role?: string | null): string {
  return role === 'master' ? MERGED_ORDER_ROLE_LABELS.master : MERGED_ORDER_ROLE_LABELS.merged
}

/** 合并底账角色说明：三端统一，避免用户误解「只合了 1 条」 */
export const MERGED_ORDER_ROLE_HINT = '「保留」为最终生效、参与审核的记录；「已合并」为被去重的重复提交'

/** 仅主记录、没有重复合并时的文案 */
export const MERGED_ORDER_ONLY_MASTER_TEXT = '该订单无重复合并记录，原始提交 1 条'

/**
 * 合并底账汇总文案：明确写出「原始提交 N 条 → 合并为 1 条」，
 * 避免出现「共合并 1 条」这种与原始条数对不上的读法
 */
export function formatMergedOrderSummary(totalCount: number, mergedCount: number): string {
  const merged = Number(mergedCount) || 0
  if (merged <= 0) return MERGED_ORDER_ONLY_MASTER_TEXT
  const total = Number(totalCount) > 0 ? Number(totalCount) : merged + 1
  return `原始提交 ${total} 条 → 合并为 1 条（保留 1 条，已合并 ${merged} 条）`
}

/**
 * ICP 备案号：环境变量 VITE_ICP_NUMBER 未配置时的兜底值
 * 三端共用同一备案号，避免各端各写一份
 */
export const DEFAULT_ICP_NUMBER = '豫ICP备2026039429号'

/** 工信部备案查询地址 */
export const ICP_FILING_URL = 'https://beian.miit.gov.cn/'
