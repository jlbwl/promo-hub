import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'

// 路由 meta 字段扩展
declare module 'vue-router' {
  interface RouteMeta {
    title?: string
    requiresAuth?: boolean
  }
}

// 路由配置
const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'Login',
    component: () => import('../views/LoginView.vue'),
    meta: { title: '登录', requiresAuth: false }
  },
  {
    path: '/',
    name: 'AdminLayout',
    component: () => import('../layouts/AdminLayout.vue'),
    redirect: '/dashboard',
    meta: { requiresAuth: true },
    children: [
      {
        path: 'dashboard',
        name: 'Dashboard',
        component: () => import('../views/DashboardView.vue'),
        meta: { title: '仪表盘' }
      },
      {
        path: 'daily-orders',
        name: 'DailyOrders',
        component: () => import('../views/dailyOrder/DailyOrdersView.vue'),
        meta: { title: '每日收单' }
      },
      {
        path: 'managers',
        name: 'ManagerList',
        component: () => import('../views/manager/ManagerListView.vue'),
        meta: { title: '渠道管理' }
      },
      {
        path: 'users',
        name: 'UserList',
        component: () => import('../views/user/UserListView.vue'),
        meta: { title: '团队管理' }
      },
      {
        path: 'customers',
        name: 'CustomerList',
        component: () => import('../views/customer/CustomerListView.vue'),
        meta: { title: '团队收款信息' }
      },
      {
        path: 'commissions',
        name: 'CommissionAdmin',
        component: () => import('../views/commission/CommissionAdminView.vue'),
        meta: { title: '佣金管理' }
      },
      {
        path: 'settlements',
        name: 'SettlementAdmin',
        component: () => import('../views/settlement/SettlementAdminView.vue'),
        meta: { title: '线下结算' }
      },
      {
        path: 'settlements/:id',
        name: 'SettlementAdminDetail',
        component: () => import('../views/settlement/SettlementAdminDetailView.vue'),
        meta: { title: '结算批次详情' }
      },
      {
        path: 'commission-settlements',
        name: 'CommissionSettlement',
        component: () => import('../views/commissionSettlement/CommissionSettlementView.vue'),
        meta: { title: '佣金核销' }
      },
      {
        path: 'referral/levels',
        name: 'ReferralLevels',
        component: () => import('../views/referral/ReferralLevelsView.vue'),
        meta: { title: '拉新等级与参数' }
      },
      {
        path: 'referral/relations',
        name: 'ReferralRelations',
        component: () => import('../views/referral/ReferralRelationsView.vue'),
        meta: { title: '拉新关系与风控' }
      },
      {
        path: 'referral/verifications',
        name: 'ReferralVerifications',
        component: () => import('../views/referral/ReferralVerificationsView.vue'),
        meta: { title: '拉新实名审核' }
      },
      {
        path: 'referral/withdrawals',
        name: 'ReferralWithdrawals',
        component: () => import('../views/referral/ReferralWithdrawalsView.vue'),
        meta: { title: '拉新提现与批次' }
      },
      {
        path: 'referral/wallets',
        name: 'ReferralWallets',
        component: () => import('../views/referral/ReferralWalletsView.vue'),
        meta: { title: '拉新钱包与流水' }
      },
      {
        path: 'referral/reconciliation',
        name: 'ReferralReconciliation',
        component: () => import('../views/referral/ReferralReconciliationView.vue'),
        meta: { title: '拉新对账与任务' }
      },
      {
        path: 'settings',
        name: 'Settings',
        component: () => import('../views/SettingsView.vue'),
        meta: { title: '系统设置' }
      },
      {
        path: 'categories',
        name: 'CategoryManage',
        component: () => import('../views/category/CategoryManageView.vue'),
        meta: { title: '派单管理' }
      },
      {
        path: 'promo-materials',
        name: 'PromoMaterials',
        component: () => import('../views/promo/PromoMaterialsView.vue'),
        meta: { title: '宣传资料' }
      },
      {
        path: 'product-listings',
        name: 'ProductListings',
        component: () => import('../views/productListing/ProductListingReviewView.vue'),
        meta: { title: '上架审核' }
      },
      {
        path: 'feedback',
        name: 'Feedback',
        component: () => import('../views/feedback/FeedbackListView.vue'),
        meta: { title: '意见反馈' }
      },
      {
        path: 'operation-logs',
        name: 'OperationLogs',
        component: () => import('../views/OperationLogView.vue'),
        meta: { title: '操作日志' }
      }
    ]
  },
  {
    // 兜底：历史错误链接（如 /admin/admin/dashboard）不再白屏，回到仪表盘
    path: '/:pathMatch(.*)*',
    redirect: '/dashboard'
  }
]

// 创建路由实例
const router = createRouter({
  history: createWebHistory('/admin/'),
  routes
})

// 处理动态导入失败（部署后缓存问题）：同一会话 10 秒内只自动刷新一次，避免死循环
const CHUNK_RETRY_KEY = 'chunk-retry-at'
router.onError((error: Error) => {
  const pattern = /Failed to fetch dynamically imported module/i
  if (!pattern.test(error.message)) return
  const lastRetryAt = Number(sessionStorage.getItem(CHUNK_RETRY_KEY) || 0)
  if (Date.now() - lastRetryAt < 10_000) return
  sessionStorage.setItem(CHUNK_RETRY_KEY, String(Date.now()))
  window.location.reload()
})

// 路由守卫：检查登录状态
router.beforeEach((to, _from, next) => {
  // 设置页面标题
  const title = to.meta.title
  if (title) {
    document.title = `${title} - 管理后台`
  }

  // 检查是否需要认证
  const token = localStorage.getItem('admin_token')

  if (to.meta.requiresAuth !== false && !token) {
    // 未登录且需要认证，跳转到登录页
    next({ name: 'Login', query: { redirect: to.fullPath } })
  } else if (to.name === 'Login' && token) {
    // 已登录访问登录页，跳转到仪表盘
    next({ name: 'Dashboard' })
  } else {
    next()
  }
})

export default router
