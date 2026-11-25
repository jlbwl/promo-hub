import type { DeletionBlocker } from '../types/index.js'

/**
 * 删除守卫阻断清单文案：状态类阻断（count = 0）只输出名称，关联类阻断带上条数。
 * 服务端拒绝消息与前端置灰提示同源，避免两端各拼一份格式。
 */
export const formatDeletionBlockers = (blockers: DeletionBlocker[]): string =>
  blockers
    .map((blocker) => (blocker.count > 0 ? `${blocker.label} ${blocker.count} 条` : blocker.label))
    .join('、')
