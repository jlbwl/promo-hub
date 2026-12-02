import { createRouter, createWebHistory, type NavigationGuardNext, type RouteLocationNormalized, type RouteRecordRaw } from 'vue-router'
import { showToast } from 'vant'

// 路由 meta 字段扩展
declare module 'vue-router' {
  interface RouteMeta {
    title?: string
    requiresAuth?: boolean
    requiresUser?: boolean
    requiresEmployee?: boolean
    allowGuest?: boolean
  }
}

// 获取当前登录类型
const getLoginType = (): 'user' | 'employee' | null => {
  const type = localStorage.getItem('login_type')
  if (type === 'employee') return 'employee'
  if (localStorage.getItem('user_token')) return 'user'
  return null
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
    path: '/employee/login',
    name: 'EmployeeLogin',
    component: () => import('../views/EmployeeLoginView.vue'),
    meta: { title: '员工登录', requiresAuth: false }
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
        meta: { title: '佣金', requiresAuth: true }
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
        path: 'profile/payment',
        name: 'PaymentInfo',
        component: () => import('../views/profile/PaymentInfoView.vue'),
        meta: { title: '收款信息', requiresAuth: true, requiresUser: true }
      },
      {
        path: 'employee-profile',
        name: 'EmployeeProfile',
        component: () => import('../views/EmployeeProfileView.vue'),
        meta: { title: '员工中心', requiresAuth: true, requiresEmployee: true }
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
  // 邀请落地页：免登录，记录点击后带邀请码进入登录页
  {
    path: '/r/:code',
    name: 'ReferralLanding',
    component: () => import('../views/ReferralLandingView.vue'),
    meta: { title: '好友邀请', requiresAuth: false }
  },
  // 拉新中心：邀请码、关系与奖励进度
  {
    path: '/referral',
    name: 'ReferralCenter',
    component: () => import('../views/referral/ReferralCenterView.vue'),
    meta: { title: '邀请中心', requiresAuth: true, requiresUser: true }
  },
  // 邀请奖励规则：节点奖励、分成、结算与风控完整说明
  {
    path: '/referral/rules',
    name: 'ReferralRules',
    component: () => import('../views/referral/ReferralRulesView.vue'),
    meta: { title: '奖励规则', requiresAuth: true, requiresUser: true }
  },
  // 我的收益：拉新钱包四余额与提现
  {
    path: '/referral/earnings',
    name: 'ReferralEarnings',
    component: () => import('../views/referral/ReferralEarningsView.vue'),
    meta: { title: '我的收益', requiresAuth: true, requiresUser: true }
  },
  // 实名认证：提现前置条件
  {
    path: '/referral/verification',
    name: 'ReferralVerification',
    component: () => import('../views/referral/ReferralVerificationView.vue'),
    meta: { title: '实名认证', requiresAuth: true, requiresUser: true }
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

  const loginType = getLoginType()

  // 检查是否需要登录
  if (to.meta.requiresAuth === true) {
    const token = localStorage.getItem('user_token') || localStorage.getItem('employee_token')
    if (!token) {
      // 「我的」允许访客停留：渲染访客版页面，不再跳登录
      if (to.meta.allowGuest === true) {
        next()
        return
      }
      // 访客访问收藏/佣金页：提示后跳登录页并带回跳路径。
      // 不能 next(false)：首次导航被中止会导致根路由组件从未渲染，整页白屏。
      if (to.path === '/cart' || to.path === '/commissions') {
        showToast('访客模式不支持该功能')
      }
      next({ name: 'Login', query: { redirect: to.fullPath } })
      return
    }
  }

  // 检查是否需要主账户权限
  if (to.meta.requiresUser === true) {
    if (loginType === 'employee') {
      showToast('员工账户无法访问此页面')
      next({ name: 'EmployeeProfile' })
      return
    }
  }

  // 检查是否需要员工账户权限
  if (to.meta.requiresEmployee === true) {
    if (loginType !== 'employee') {
      showToast('请使用员工账户登录')
      next({ name: 'Profile' })
      return
    }
  }

  next()
}

router.beforeEach(authGuard)

export default router
