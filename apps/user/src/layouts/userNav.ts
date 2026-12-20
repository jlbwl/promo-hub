/**
 * 用户端导航清单（唯一数据源）
 * 底部 Tabbar（< 769px）、顶部导航（769–1023px）、左侧常驻菜单（>= 1024px）
 * 三种形态共用这里的入口、图标、文案、可见条件与高亮规则，避免各写一套后漂移。
 */

// 底部 Tab / 顶部导航的一级入口：佣金与收藏已收进「我的」，不再占用一级位置
export type NavName = 'home' | 'submission' | 'notifications' | 'profile'

// 收藏 / 收款信息 / 佣金信息是「我的」的二级页：只出现在侧边菜单，不占底部 Tab / 顶部导航的位置
export type NavEntryName = NavName | 'cart' | 'payment' | 'commissions'

export type NavBadge = 'favorite' | 'submission' | 'notifications'

export interface NavItem {
  name: NavEntryName
  label: string
  icon: string
  path: string
  /** 角标数据源，实际数字由布局层注入（收藏数 / 待交单数） */
  badge?: NavBadge
  /** 二级项：渲染时缩进一级；其高亮时父项同步弱高亮 */
  parent?: NavName
}

export interface NavGroup {
  title: string
  items: NavItem[]
}

const HOME: NavItem = { name: 'home', label: '产品大厅', icon: 'home-o', path: '/home' }
const PROFILE: NavItem = { name: 'profile', label: '我的', icon: 'user-o', path: '/profile' }

/** 侧边菜单用：带分组标题的完整清单 */
export const buildNavGroups = (isLoggedIn: boolean): NavGroup[] => {
  const groups: NavGroup[] = [{ title: '选品', items: [HOME] }]

  if (isLoggedIn) {
    groups.push({
      title: '我的业务',
      items: [
        { name: 'submission', label: '交单', icon: 'todo-list-o', path: '/submission', badge: 'submission' },
        // 资金状态变更通知（预付款 / 结算款已打款），未读数由布局层注入
        { name: 'notifications', label: '结算', icon: 'bell', path: '/notifications', badge: 'notifications' }
      ]
    })
  }

  const account: NavItem[] = [PROFILE]
  if (isLoggedIn) {
    account.push(
      {
        name: 'cart',
        label: '我的收藏',
        icon: 'star-o',
        path: '/cart',
        badge: 'favorite',
        parent: 'profile'
      },
      {
        name: 'payment',
        label: '收款信息',
        icon: 'balance-o',
        path: '/profile/payment',
        parent: 'profile'
      },
      {
        name: 'commissions',
        label: '佣金信息',
        icon: 'gold-coin',
        path: '/commissions',
        parent: 'profile'
      }
    )
  }
  groups.push({ title: '账户', items: account })

  return groups
}

/** 底部 Tab / 顶部导航用：扁平且不含二级页 */
export const buildNavItems = (isLoggedIn: boolean): NavItem[] =>
  buildNavGroups(isLoggedIn)
    .flatMap(group => group.items)
    .filter(item => !item.parent)

/**
 * 路由 → 导航项高亮。产品详情并入「产品大厅」；我的收藏 / 收款信息 / 佣金信息是「我的」的二级入口，
 * 高亮二级项，父项「我的」由 resolveActiveParent 弱高亮。
 * 三种形态共用这一份规则（底部 Tab 的 route 模式也用它兜底同步）。
 */
export const resolveActiveNav = (path: string): NavEntryName | '' => {
  if (path.startsWith('/profile/payment')) return 'payment'
  if (path === '/profile' || path.startsWith('/profile/')) return 'profile'
  if (path.startsWith('/home') || path.startsWith('/product')) return 'home'
  if (path.startsWith('/cart')) return 'cart'
  if (path.startsWith('/submission')) return 'submission'
  if (path.startsWith('/notifications')) return 'notifications'
  if (path.startsWith('/commissions')) return 'commissions'
  return ''
}

/** 当前高亮项的父级（二级项高亮时父项弱高亮），无父级返回空串 */
export const resolveActiveParent = (groups: NavGroup[], active: NavEntryName | ''): NavName | '' => {
  if (!active) return ''
  return groups.flatMap(group => group.items).find(item => item.name === active)?.parent ?? ''
}
