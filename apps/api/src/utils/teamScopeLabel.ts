import type { ProductTeamScopeMode } from '@promo/shared'

/**
 * 订单资源分配的可读文案（操作日志与后台提示共用）。
 * 统一口径：全部团队可见 / 指定团队可见（N 个）：A、B
 */
export function formatTeamScopeLabel(scope: {
  mode?: ProductTeamScopeMode | string | null
  teamNames?: string[] | null
}): string {
  const mode = String(scope.mode || 'all').trim().toLowerCase()
  if (mode !== 'specified') return '全部团队可见'
  const names = (scope.teamNames || []).map((name) => String(name).trim()).filter(Boolean)
  if (names.length === 0) return '指定团队可见（0 个）'
  return `指定团队可见（${names.length} 个）：${names.join('、')}`
}
