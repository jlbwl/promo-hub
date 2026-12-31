/**
 * 用户端导航清单（唯一数据源）
 * 底部 Tabbar（< 769px）、顶部导航（769–1023px）、左侧常驻菜单（>= 1024px）
 * 三种形态共用这里的入口、图标、文案、可见条件与高亮规则，避免各写一套后漂移。
 */

// 底部 Tab / 顶部导航的一级入口：佣金与收藏都不再占用一级位置
export type NavName = 'home' | 'submission' | 'notifications' | 'profile'

// 收藏入口已下线（与产品大厅「只看收藏」重复），佣金信息入口已下线（能力整合进「交单中心 - 已收单」），
// 两者都只保留路由映射，旧链接仍可打开。
// 收款信息已改为「我的」页内弹层，不再是独立入口与二级页。
export type NavEntryName = NavName | 'cart' | 'commissions' | 'publisher'

export type NavBadge = 'submission' | 'notifications'

export interface NavItem {
  name: NavEntryName
  label: string
  icon: string
  /** 选中态实心图标：底部 Tab 选中时把线框图标换成同一造型的实心版（未配置则沿用 icon） */
  activeIcon?: string
  path: string
  /** 角标数据源，实际数字由布局层注入（收藏数 / 待交单数） */
  badge?: NavBadge
  /**
   * 只在桌面侧边菜单出现：底部 Tabbar 与顶部导航不渲染。
   * 用于「我要放单」这类低频、身份属性强、不能挤占一级 Tab 的入口。
   */
  desktopOnly?: boolean
}

export interface NavGroup {
  title: string
  items: NavItem[]
}

const HOME: NavItem = {
  name: 'home',
  label: '产品大厅',
  icon: 'wap-home-o',
  activeIcon: 'wap-home',
  path: '/home',
}
const PROFILE: NavItem = { name: 'profile', label: '我的', icon: 'user-o', activeIcon: 'user', path: '/profile' }

/** 侧边菜单用：带分组标题的完整清单 */
export const buildNavGroups = (isLoggedIn: boolean): NavGroup[] => {
  const groups: NavGroup[] = [{ title: '选品', items: [HOME] }]

  if (isLoggedIn) {
    groups.push({
      title: '我的业务',
      items: [
        {
          name: 'submission',
          label: '交单',
          icon: 'todo-list-o',
          activeIcon: 'todo-list',
          path: '/submission',
          badge: 'submission',
        },
        // 资金状态变更通知（预付款 / 结算款已打款），未读数由布局层注入
        {
          name: 'notifications',
          label: '结算',
          icon: 'bill-o',
          activeIcon: 'bill',
          path: '/notifications',
          badge: 'notifications',
        },
        // 「我要放单」：身份属性强、低频，只进桌面侧边菜单，不占底部 Tab、不上首页
        {
          name: 'publisher',
          label: '我要放单',
          icon: 'shop-o',
          activeIcon: 'shop',
          path: '/publisher',
          desktopOnly: true,
        }
      ]
    })
  }

  groups.push({ title: '账户', items: [PROFILE] })

  return groups
}

/** 底部 Tab / 顶部导航用：扁平清单（桌面专属入口不参与） */
export const buildNavItems = (isLoggedIn: boolean): NavItem[] =>
  buildNavGroups(isLoggedIn)
    .flatMap(group => group.items)
    .filter(item => !item.desktopOnly)

/**
 * 路由 → 导航项高亮。产品详情并入「产品大厅」。
 * 「我的收藏」「佣金信息」入口已下线但路由保留：仍映射为 cart / commissions（侧边菜单无对应项，
 * 因此不点亮任何入口），底部 Tab 也不用为它改选中态。三种形态共用这一份规则（底部 Tab 的 route 模式也用它兜底同步）。
 */
export const resolveActiveNav = (path: string): NavEntryName | '' => {
  if (path === '/profile' || path.startsWith('/profile/')) return 'profile'
  if (path.startsWith('/home') || path.startsWith('/product')) return 'home'
  if (path.startsWith('/cart')) return 'cart'
  if (path.startsWith('/submission')) return 'submission'
  if (path.startsWith('/notifications')) return 'notifications'
  if (path.startsWith('/publisher')) return 'publisher'
  if (path.startsWith('/commissions')) return 'commissions'
  return ''
}
