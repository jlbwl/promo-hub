import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'

// 布局组件
import ManagerLayout from '@/layouts/ManagerLayout.vue'
import {
  PUBLISHER_LANDING_PATH,
  canPublisherVisit,
  isPublisherSession,
} from '@/composables/publisherSession'

// 路由 meta 字段扩展
declare module 'vue-router' {
  interface RouteMeta {
    title?: string
    requiresAuth?: boolean
  }
}

// 页面组件 - 懒加载
const LoginView = () => import('@/views/LoginView.vue')
const JoinApplyView = () => import('@/views/join/JoinApplyView.vue')
const JoinStatusView = () => import('@/views/join/JoinStatusView.vue')
const ManagerInviteView = () => import('@/views/join/ManagerInviteView.vue')
const DashboardView = () => import('@/views/DashboardView.vue')
const ProductListView = () => import('@/views/product/ProductListView.vue')
const ProductEditView = () => import('@/views/product/ProductEditView.vue')
const AiWorkbenchView = () => import('@/views/ai-workbench/AiWorkbenchView.vue')
const CommissionListView = () => import('@/views/commission/CommissionListView.vue')
const SettlementListView = () => import('@/views/settlement/SettlementListView.vue')
const SettlementDetailView = () => import('@/views/settlement/SettlementDetailView.vue')
const ProfileView = () => import('@/views/ProfileView.vue')
const NotificationsView = () => import('@/views/notifications/NotificationsView.vue')

// 路由配置
const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'Login',
    component: LoginView,
    meta: { title: '登录' }
  },
  {
    path: '/join',
    name: 'ManagerJoinApply',
    component: JoinApplyView,
    meta: { title: '渠道经理入驻申请' }
  },
  {
    // 入驻进度查询：公开页，申请人凭法人实名手机号查看审核状态
    path: '/join/status',
    name: 'ManagerJoinStatus',
    component: JoinStatusView,
    meta: { title: '入驻进度查询' }
  },
  {
    // 入驻邀请落地页：对外可打开，说明材料与流程并提供申请/登录双入口
    path: '/invite',
    name: 'ManagerInvite',
    component: ManagerInviteView,
    meta: { title: '渠道经理入驻邀请' }
  },
  {
    path: '/',
    component: ManagerLayout,
    redirect: '/dashboard',
    meta: { requiresAuth: true },
    children: [
      {
        path: 'dashboard',
        name: 'Dashboard',
        component: DashboardView,
        meta: { title: '仪表盘' }
      },
      {
        path: 'products',
        name: 'ProductList',
        component: ProductListView,
        meta: { title: '产品管理' }
      },
      {
        path: 'products/create',
        name: 'ProductCreate',
        component: ProductEditView,
        meta: { title: '新建产品' }
      },
      {
        path: 'products/:id/edit',
        name: 'ProductEdit',
        component: ProductEditView,
        meta: { title: '编辑产品' }
      },
      {
        path: 'ai-workbench',
        name: 'AiWorkbench',
        component: AiWorkbenchView,
        meta: { title: 'AI 工作台' }
      },
      {
        path: 'commissions',
        name: 'CommissionList',
        component: CommissionListView,
        meta: { title: '佣金管理' }
      },      {
        path: 'settlements',
        name: 'SettlementList',
        component: SettlementListView,
        meta: { title: '结算管理' }
      },
      {
        path: 'settlements/:id',
        name: 'SettlementDetail',
        component: SettlementDetailView,
        meta: { title: '结算批次详情' }
      },
      {
        path: 'notifications',
        name: 'Notifications',
        component: NotificationsView,
        meta: { title: '消息中心' }
      },
      {
        path: 'profile',
        name: 'Profile',
        component: ProfileView,
        meta: { title: '个人中心' }
      }
    ]
  },
  {
    // 未匹配路由重定向到仪表盘
    path: '/:pathMatch(.*)*',
    redirect: '/dashboard'
  }
]

const router = createRouter({
  history: createWebHistory('/manager/'),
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

// 全局前置守卫 - 检查渠道经理登录状态
router.beforeEach((to, _from, next) => {
  document.title = (to.meta.title as string) ? `${to.meta.title} - 渠道经理后台` : '渠道经理后台'

  if (to.matched.some(record => record.meta.requiresAuth)) {
    const token = localStorage.getItem('manager_token')
    if (!token) {
      next({ name: 'Login', query: { redirect: to.fullPath } })
      return
    }
    // 团队放单收口：只放产品管理 / 佣金 / 结算 / 消息，其余页面（仪表盘、AI 工作台、个人中心）不可达。
    // 菜单不渲染是主防线，这里兜底手输地址与旧书签；服务端 403 仍是最终约束。
    if (isPublisherSession() && !canPublisherVisit(to.path)) {
      next(PUBLISHER_LANDING_PATH)
      return
    }
  }

  if (to.name === 'Login') {
    const token = localStorage.getItem('manager_token')
    // 代维护 / 放单工作台入口携带一次性票据，即使本机已存在其它经理登录态也要先完成票据换取
    if (token && !to.query.impersonate && !to.query.publisherTicket) {
      next({ name: 'Dashboard' })
      return
    }
  }

  next()
})

export default router
