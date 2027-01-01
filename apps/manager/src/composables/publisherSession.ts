/**
 * 团队放单会话（managers.accountType = 'publisher'）在经理端的识别与收口口径。
 *
 * 口径（docs/用户端我要放单_实现方案与分析.md §6.2 / §8 P2）：
 * - 团队放单复用经理端页面，仅用账号子类型区分，不另建一套 UI；
 * - 菜单与路由只放产品管理 / 佣金管理 / 结算管理（含应缴平台）与消息中心，
 *   其余页面（仪表盘、AI 工作台、个人中心）不渲染也不可达；
 * - 这里只是前端收口，接口层的越权拦截以服务端 403 为准（P1 已就位），
 *   前端收口不得反向放宽任何接口。
 */
import type { Manager } from '@promo/shared/types'

/** 团队放单可见的菜单路径（顺序即经理端菜单顺序） */
export const PUBLISHER_MENU_PATHS = ['/products', '/commissions', '/settlements'] as const

/** 团队放单登录 / 票据换取后的默认落地页 */
export const PUBLISHER_LANDING_PATH = '/products'

/** 团队放单可达的页面前缀：三个菜单 + 其子路由 + 消息中心 */
const PUBLISHER_ALLOWED_PREFIXES = [...PUBLISHER_MENU_PATHS, '/notifications']

/** 读取当前经理端会话的账号子类型（快照来自登录 / 票据换取写入的 manager_info） */
export function readManagerAccountType(): 'manager' | 'publisher' {
  try {
    const snapshot = JSON.parse(localStorage.getItem('manager_info') || '{}') as Partial<Manager>
    return snapshot.accountType === 'publisher' ? 'publisher' : 'manager'
  } catch {
    return 'manager'
  }
}

export const isPublisherSession = (): boolean => readManagerAccountType() === 'publisher'

/** 团队放单是否可访问该路径（其余页面一律回落到产品管理） */
export function canPublisherVisit(path: string): boolean {
  return PUBLISHER_ALLOWED_PREFIXES.some(base => path === base || path.startsWith(`${base}/`))
}

/**
 * 团队放单不可用的产品管理按钮（按钮级收口清单）。
 *
 * - batch-offline-all：一键下架（批量危险操作）
 * - poster-batch-add：海报批量添加（AI 批量识别二维码与券商名称）
 *
 * 只做视觉收口：不渲染入口，服务端权限与 403 校验一律不放宽。
 */
export type PublisherHiddenProductAction = 'batch-offline-all' | 'poster-batch-add'

export const PUBLISHER_HIDDEN_PRODUCT_ACTIONS: readonly PublisherHiddenProductAction[] = [
  'batch-offline-all',
  'poster-batch-add',
]

export function isPublisherProductActionHidden(action: PublisherHiddenProductAction): boolean {
  return isPublisherSession() && PUBLISHER_HIDDEN_PRODUCT_ACTIONS.includes(action)
}
