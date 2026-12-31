import { createRouter, createWebHistory, type NavigationGuardNext, type RouteLocationNormalized, type RouteRecordRaw } from 'vue-router'
import { showToast } from 'vant'

// 路由 meta 字段扩展
declare module 'vue-router' {
  interface RouteMeta {
    title?: string
    requiresAuth?: boolean
    requiresUser?: boolean
    allowGuest?: boolean
  }
}

// 路由配置（导出供单测构造独立 router）
export const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'Login',
    component: () => import('../views/LoginView.vue'),
    meta: { title: '登录', requiresAuth: false }
  },
  {
    path: '/',
    name: 'TabbarLayout',
    component: () => import('../layouts/TabbarLayout.vue'),
    redirect: '/home',
    children: [
      {
        path: 'home',
        name: 'Home',
        component: () => import('../views/HomeView.vue'),
        meta: { title: '产品大厅', requiresAuth: false }
      },
      {
        path: 'product/:id',
        name: 'ProductDetail',
        component: () => import('../views/ProductDetailView.vue'),
        meta: { title: '产品详情', requiresAuth: false }
      },
      {
        path: 'commissions',
        name: 'Commissions',
        component: () => import('../views/CommissionView.vue'),
        // 「我的 - 佣金信息」二级页：不再占底部 Tab，路由沿用原路径以兼容旧链接/书签
        meta: { title: '佣金信息', requiresAuth: true }
      },
      {
        path: 'submission',
        name: 'Submission',
        component: () => import('../views/SubmissionView.vue'),
        meta: { title: '交单', requiresAuth: true }
      },
      {
        path: 'notifications',
        name: 'Notifications',
        component: () => import('../views/NotificationsView.vue'),
        // 资金状态变更通知（预付款 / 结算款已打款），仅登录用户可查看本人结算通知
        meta: { title: '结算中心', requiresAuth: true }
      },
      {
        path: 'cart',
        name: 'Cart',
        component: () => import('../views/CartView.vue'),
        meta: { title: '收藏', requiresAuth: true }
      },
      {
        path: 'profile',
        name: 'Profile',
        component: () => import('../views/profile/ProfileEntry.vue'),
        meta: { title: '个人中心', requiresAuth: true, requiresUser: true, allowGuest: true }
      },
      {
        // 「我要放单」入口页：三态（未开通 / 已开通 / 已停用）+ 票据进入放单工作台。
        // 只从「我的」页与桌面侧边菜单进入，不占底部 Tab、不上首页。
        path: 'publisher',
        name: 'Publisher',
        component: () => import('../views/publisher/PublisherEntryView.vue'),
        meta: { title: '我要放单', requiresAuth: true }
      },
      {
        // 收款信息已改为「我的」页内弹层：旧的二级页链接/书签统一回到「我的」
        path: 'profile/payment',
        redirect: '/profile'
      }
    ]
  },
  // 攻略详情：从首页轮播进入，免登录，独立页（不带底部 tab）
  {
    path: '/guide/:id',
    name: 'GuideDetail',
    component: () => import('../views/GuideDetailView.vue'),
    meta: { title: '攻略', requiresAuth: false }
  },
  // 意见反馈：从首页轮播进入，免登录，独立页
  {
    path: '/feedback',
    name: 'Feedback',
    component: () => import('../views/FeedbackView.vue'),
    meta: { title: '意见反馈', requiresAuth: false }
  },
  // 404 兜底路由
  {
    path: '/:pathMatch(.*)*',
    redirect: '/home'
  }
]

// 创建路由实例
const router = createRouter({
  history: createWebHistory('/user/'),
  routes
})

// 处理动态导入失败（部署后缓存问题）：同一会话 10 秒内只自动刷新一次，避免死循环
const CHUNK_RETRY_KEY = 'chunk-retry-at'
router.onError((error: unknown) => {
  const pattern = /Failed to fetch dynamically imported module/i
  if (!(error instanceof Error) || !pattern.test(error.message)) return
  const lastRetryAt = Number(sessionStorage.getItem(CHUNK_RETRY_KEY) || 0)
  if (Date.now() - lastRetryAt < 10_000) return
  sessionStorage.setItem(CHUNK_RETRY_KEY, String(Date.now()))
  window.location.reload()
})

// 全局前置守卫（导出供单测直接验证）
export const authGuard = (to: RouteLocationNormalized, _from: RouteLocationNormalized, next: NavigationGuardNext) => {
  // 设置页面标题（追加产品名后缀，与后台两端口径一致）
  if (to.meta.title) {
    document.title = `${to.meta.title} - 产品展示平台`
  }

  // 检查是否需要登录
  if (to.meta.requiresAuth === true) {
    const token = localStorage.getItem('user_token')
    if (!token) {
      // 「我的」允许访客停留：渲染访客版页面，不再跳登录
      if (to.meta.allowGuest === true) {
        next()
        return
      }
      // 访客访问收藏/佣金/交单页：提示后跳登录页并带回跳路径。
      // 不能 next(false)：首次导航被中止会导致根路由组件从未渲染，整页白屏。
      if (to.path === '/cart' || to.path === '/commissions' || to.path === '/submission' || to.path === '/notifications') {
        showToast('访客模式不支持该功能')
      }
      next({ name: 'Login', query: { redirect: to.fullPath } })
      return
    }
  }

  next()
}

router.beforeEach(authGuard)

export default router
