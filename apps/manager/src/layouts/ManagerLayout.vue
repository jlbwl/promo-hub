<template>
  <!-- 移动端骨架：顶部栏 + 内容区 + 底部 Tabbar + 抽屉菜单 -->
  <div
    v-if="isMobile"
    class="manager-mobile"
  >
    <header class="mobile-header">
      <button
        type="button"
        class="mobile-icon-btn"
        aria-label="打开菜单"
        @click="drawerVisible = true"
      >
        <el-icon :size="22">
          <Expand />
        </el-icon>
      </button>
      <span class="mobile-page-title">{{ currentTitle }}</span>
      <router-link
        to="/notifications"
        class="mobile-icon-btn notification-entry"
        aria-label="消息中心"
      >
        <el-badge
          :value="unreadBadgeText"
          :hidden="managerUnreadCount === 0"
          :max="99"
        >
          <el-icon :size="20">
            <Bell />
          </el-icon>
        </el-badge>
      </router-link>
      <span class="mobile-manager-name">{{ managerName }}</span>
    </header>

    <!-- 页面贴底操作栏挂载点（MobileActionBar 的 teleport 目标）：
         必须早于 router-view 创建，视觉顺序由 flex order 控制，
         渲染在滚动区 .mobile-main 之外，避免 iOS fixed 包含块问题 -->
    <div
      id="mobile-action-host"
      class="mobile-action-host"
    />

    <main class="mobile-main">
      <div class="mobile-main-content">
        <router-view />
      </div>
      <IcpFooter
        :icp-number="icpNumber"
        class="mobile-icp"
      />
    </main>

    <nav class="mobile-tabbar">
      <router-link
        v-for="item in menuItems"
        :key="item.path"
        :to="item.path"
        class="mobile-tab"
        :class="{ 'is-active': isActiveMenu(item.path) }"
      >
        <el-icon :size="20">
          <component :is="item.icon" />
        </el-icon>
        <span class="mobile-tab-label">{{ item.shortLabel || item.label }}</span>
      </router-link>
    </nav>

    <!-- 抽屉导航：顶栏菜单按钮与底部导航之外的入口 -->
    <el-drawer
      v-model="drawerVisible"
      direction="ltr"
      size="72%"
      :with-header="false"
      body-class="mobile-drawer-body"
      class="mobile-drawer"
    >
      <div class="drawer-brand">
        <h2>渠道经理后台</h2>
      </div>
      <el-menu
        :default-active="activeMenu"
        router
        class="drawer-menu"
        @select="drawerVisible = false"
      >
        <el-menu-item
          v-for="item in menuItems"
          :key="item.path"
          :index="item.path"
        >
          <el-icon><component :is="item.icon" /></el-icon>
          <template #title>
            {{ item.label }}
          </template>
        </el-menu-item>
      </el-menu>
      <div class="drawer-footer">
        <span class="drawer-manager">{{ managerName }}</span>
        <div class="drawer-footer-actions">
          <el-button
            v-if="isPublisher"
            type="primary"
            plain
            class="back-to-user-btn"
            @click="handleBackToUser"
          >
            返回用户端
          </el-button>
          <el-button
            v-if="!isPublisher"
            type="danger"
            plain
            @click="handleLogout"
          >
            退出登录
          </el-button>
        </div>
      </div>
    </el-drawer>
  </div>

  <!-- 桌面端骨架：保持原有左侧栏 + 顶栏 + 主内容区 -->
  <el-container
    v-else
    class="manager-layout"
  >
    <el-aside
      :width="isCollapse ? '64px' : '220px'"
      class="layout-aside"
    >
      <div class="logo-container">
        <h2 v-if="!isCollapse">
          渠道经理后台
        </h2>
        <h2 v-if="isCollapse">
          渠道
        </h2>
      </div>
      <el-menu
        :default-active="activeMenu"
        :collapse="isCollapse"
        :collapse-transition="false"
        router
        background-color="#304156"
        text-color="#bfcbd9"
        active-text-color="#409eff"
      >
        <el-menu-item
          v-for="item in menuItems"
          :key="item.path"
          :index="item.path"
        >
          <el-icon><component :is="item.icon" /></el-icon>
          <template #title>
            {{ item.label }}
          </template>
        </el-menu-item>
      </el-menu>
    </el-aside>

    <el-container class="layout-main-container">
      <el-header class="layout-header">
        <div class="header-left">
          <el-icon
            class="collapse-btn"
            role="button"
            tabindex="0"
            aria-label="折叠或展开侧边栏"
            @click="isCollapse = !isCollapse"
            @keydown.enter="isCollapse = !isCollapse"
            @keydown.space.prevent="isCollapse = !isCollapse"
          >
            <Fold v-if="!isCollapse" />
            <Expand v-else />
          </el-icon>
          <span class="page-title">{{ currentTitle }}</span>
        </div>
        <div class="header-right">
          <router-link
            to="/notifications"
            class="notification-entry"
            aria-label="消息中心"
          >
            <el-badge
              :value="unreadBadgeText"
              :hidden="managerUnreadCount === 0"
              :max="99"
            >
              <el-icon :size="18">
                <Bell />
              </el-icon>
            </el-badge>
          </router-link>
          <span class="manager-name">{{ managerName }}</span>
          <el-button
            v-if="isPublisher"
            type="primary"
            text
            class="back-to-user-btn"
            @click="handleBackToUser"
          >
            返回用户端
          </el-button>
          <el-button
            v-if="!isPublisher"
            type="danger"
            text
            @click="handleLogout"
          >
            <el-icon><SwitchButton /></el-icon>
            退出登录
          </el-button>
        </div>
      </el-header>

      <el-main class="layout-main">
        <router-view />
      </el-main>

      <IcpFooter :icp-number="icpNumber" />
    </el-container>
  </el-container>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { get } from '@promo/shared/utils/request'
import { DEFAULT_ICP_NUMBER } from '@promo/shared/utils/constants'
import type { Manager } from '@promo/shared/types'
import { applyManagerProfile, managerProfile } from '../composables/useManagerProfile'
import {
  Odometer,
  Goods,
  MagicStick,
  Money,
  Wallet,
  User,
  Fold,
  Expand,
  SwitchButton,
  Bell
} from '@element-plus/icons-vue'
import IcpFooter from '@promo/shared/components/IcpFooter.vue'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { useSwipeBack } from '../composables/useSwipeBack'
import { useManagerLogout } from '../composables/useManagerLogout'
import { PUBLISHER_MENU_PATHS, isPublisherSession } from '../composables/publisherSession'
import {
  managerUnreadCount,
  refreshManagerUnread,
  startManagerUnreadPolling,
} from '../composables/useManagerUnread'

const route = useRoute()
const { isMobile } = useIsMobile()
const { confirmAndLogout, leaveToUserApp } = useManagerLogout()

// 从环境变量读取 ICP 备案号，未配置时使用三端统一兜底值
const icpNumber = import.meta.env.VITE_ICP_NUMBER || DEFAULT_ICP_NUMBER

// 侧边栏折叠状态（仅桌面端）
const isCollapse = ref(false)
// 移动端抽屉菜单
const drawerVisible = ref(false)

// 移动端左缘右滑返回上一页；抽屉打开时让位给抽屉手势
useSwipeBack(() => !drawerVisible.value)

// 菜单配置：桌面侧栏、移动端抽屉与 Tabbar 共用
// shortLabel 仅用于移动端底部 Tab（5 项并排，避免 4 字文案挤压换行）
const ALL_MENU_ITEMS = [
  { path: '/dashboard', label: '仪表盘', shortLabel: '仪表', icon: Odometer },
  { path: '/products', label: '产品管理', shortLabel: '产品', icon: Goods },
  { path: '/ai-workbench', label: 'AI 工作台', shortLabel: 'AI', icon: MagicStick },
  { path: '/commissions', label: '佣金管理', shortLabel: '佣金', icon: Money },
  { path: '/settlements', label: '结算管理', shortLabel: '结算', icon: Wallet },
  { path: '/profile', label: '个人中心', shortLabel: '我的', icon: User },
]

// 团队放单收口：只渲染产品管理 / 佣金 / 结算（应缴平台在结算页内），消息走顶栏入口；
// 仪表盘、AI 工作台、个人中心不渲染（路由守卫同样兜底，服务端 403 是最终约束）
const menuItems = computed(() =>
  isPublisherSession()
    ? ALL_MENU_ITEMS.filter(item => PUBLISHER_MENU_PATHS.includes(item.path as typeof PUBLISHER_MENU_PATHS[number]))
    : ALL_MENU_ITEMS
)

// 顶栏渠道名称：桌面/移动共用 managerProfile，管理端改名后由轮询在 5s 内同步
const managerName = computed(() => managerProfile.teamName || managerProfile.name || '经理')

// 消息角标：>99 显示 99+，未读为 0 时不渲染角标
const unreadBadgeText = computed(() =>
  managerUnreadCount.value > 99 ? '99+' : String(managerUnreadCount.value)
)

const readManagerSnapshot = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem('manager_info') || '{}')
  } catch {
    return {}
  }
}

// 轮询间隔：部署为 PM2 单实例 + Nginx 静态站，单条详情查询开销极小；
// 30s 内即可感知管理端改名，已打开的经理端页面无需刷新
// 失败退避：30s → 60s → 120s，成功后恢复 30s，避免服务端故障时形成请求风暴
const PROFILE_POLL_BACKOFF = [30000, 60000, 120000]

let pollTimer: ReturnType<typeof setTimeout> | undefined
let syncStopped = false
let pollFailureCount = 0

const stopProfileSync = () => {
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = undefined
  }
}

const nextPollDelay = () => PROFILE_POLL_BACKOFF[Math.min(pollFailureCount, PROFILE_POLL_BACKOFF.length - 1)]

/**
 * 走统一请求层轮询：silentAuth 让 401/续期失败只拒绝本次请求，
 * 不清理登录态、不跳转；轮询自身在 401 时停止，交由正常请求链路处理登录。
 */
const requestLatestManager = async (managerId: string): Promise<{ status: number; data?: Manager }> => {
  try {
    const res = await get<Manager>(
      `/managers/${managerId}`,
      { _t: Date.now() },
      { silentAuth: true }
    )
    return { status: 200, data: res.data }
  } catch (error) {
    // HTTP 401 在 AxiosError 中位于 response.status（请求层也会补 code=401）
    const e = error as { response?: { status?: number }; status?: number; code?: number }
    const status = e?.response?.status ?? e?.status ?? e?.code
    return { status: status === 401 ? 401 : 0 }
  }
}

const applyLatestProfile = (latest: Manager, snapshot: Record<string, string>) => {
  applyManagerProfile({
    id: latest.id || snapshot.id,
    name: latest.name || snapshot.name,
    phone: latest.phone || snapshot.phone,
    teamName: latest.teamName ?? '',
  })
  // 回写登录快照：刷新页面或其它读取 manager_info 的地方不会回到旧名称
  localStorage.setItem('manager_info', JSON.stringify({
    ...snapshot,
    id: managerProfile.id,
    name: managerProfile.name,
    phone: managerProfile.phone,
    teamName: managerProfile.teamName,
  }))
}

const fetchLatestProfile = async (): Promise<boolean> => {
  if (syncStopped) return false
  const snapshot = readManagerSnapshot()
  const managerId = snapshot.id
  if (!managerId) return true

  try {
    const { status, data } = await requestLatestManager(managerId)
    if (status === 401) {
      pollFailureCount = 0
      stopProfileSync()
      return false
    }
    if (status !== 200 || !data) {
      pollFailureCount += 1
      return true
    }
    pollFailureCount = 0
    if (syncStopped) return false
    // 已登出或切换账号后，丢弃上一个经理的迟到响应
    if (readManagerSnapshot().id !== managerId) return true
    applyLatestProfile(data, snapshot)
    return true
  } catch {
    // 网络异常：保留当前名称，不打断页面
    pollFailureCount += 1
    return true
  }
}

const startProfileSync = () => {
  stopProfileSync()
  if (syncStopped || document.hidden) return
  pollTimer = setTimeout(async () => {
    pollTimer = undefined
    if (await fetchLatestProfile()) startProfileSync()
  }, nextPollDelay())
}

// 页面切到后台不轮询；恢复可见立即拉一次并重新计时
const handleVisibilityChange = () => {
  if (document.hidden) {
    stopProfileSync()
    return
  }
  void fetchLatestProfile()
  startProfileSync()
}

const seedProfileFromSnapshot = () => {
  const snapshot = readManagerSnapshot()
  applyManagerProfile({
    id: snapshot.id,
    name: snapshot.name,
    teamName: snapshot.teamName,
    phone: snapshot.phone,
  })
}

seedProfileFromSnapshot()

onMounted(() => {
  void fetchLatestProfile()
  startProfileSync()
  document.addEventListener('visibilitychange', handleVisibilityChange)
  // 消息未读角标：进入后台即拉一次并开始分钟级轮询
  startManagerUnreadPolling()
})

onUnmounted(() => {
  syncStopped = true
  stopProfileSync()
  document.removeEventListener('visibilitychange', handleVisibilityChange)
})

// 每次切换页面重新同步，进入新页面时立即拿到最新名称
watch(() => route.path, fetchLatestProfile)

// 离开消息页时刷新一次角标，保证已读后顶栏立刻同步
watch(() => route.path, (path) => {
  if (path !== '/notifications') void refreshManagerUnread()
})

// 当前激活菜单
const activeMenu = computed(() => route.path)

// 移动端高亮：子路由（如 /products/create）归属父级菜单
const isActiveMenu = (path: string) => route.path === path || route.path.startsWith(`${path}/`)

// 当前页面标题
const currentTitle = computed(() => {
  return (route.meta.title as string) || '渠道经理后台'
})

// 退出登录：清理逻辑与个人中心共用，避免两处漂移
const handleLogout = async () => {
  await confirmAndLogout(() => {
    // 停止资料轮询并清空共享资料，避免退出后继续请求或把旧名称带入下次登录
    syncStopped = true
    stopProfileSync()
  })
}

// 团队放单会话固定为「经理端子类型」，布局挂载后不会在同一页面切换身份
const isPublisher = isPublisherSession()

// 返回用户端：只退经理端会话，用户端登录态不动（语义见 useManagerLogout）
const handleBackToUser = async () => {
  await leaveToUserApp()
}
</script>

<style lang="scss" scoped>
.manager-layout {
  height: 100vh;
  overflow: hidden;
}

.layout-aside {
  background-color: #304156;
  transition: width 0.3s;
  overflow: hidden;

  .logo-container {
    height: 60px;
    display: flex;
    align-items: center;
    justify-content: center;
    background-color: #263445;

    h2 {
      color: #fff;
      font-size: 16px;
      white-space: nowrap;
      overflow: hidden;
    }
  }

  .el-menu {
    border-right: none;
    height: calc(100vh - 60px);
    overflow-y: auto;
  }
}

.layout-main-container {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.layout-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background-color: #fff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
  padding: 0 20px;
  height: 60px;
  z-index: 1;

  .header-left {
    display: flex;
    align-items: center;
    gap: 12px;

    .collapse-btn {
      font-size: 20px;
      cursor: pointer;
      color: #606266;

      &:hover {
        color: #409eff;
      }
    }

    .page-title {
      font-size: 16px;
      font-weight: 500;
      color: #303133;
    }
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 16px;

    .manager-name {
      font-size: 14px;
      color: #606266;
    }
  }
}

.layout-main {
  background-color: #f5f7fa;
  overflow-y: auto;
  padding: 20px;
}

/* ===== 移动端骨架（≤768px，由 isMobile 分支控制渲染） ===== */
.manager-mobile {
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  background-color: #f5f7fa;
}

.mobile-header {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 52px;
  padding: env(safe-area-inset-top) 12px 0 4px;
  background-color: #ffffff;
  border-bottom: 1px solid #e4e7ed;
  position: relative;
  z-index: 10;
}

.mobile-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: #606266;
  -webkit-tap-highlight-color: transparent;

  &:active {
    background-color: #f0f2f5;
  }
}

/* 消息入口：移动端复用 icon 按钮样式，桌面端顶栏右侧图标 */
.notification-entry {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #606266;
  text-decoration: none;

  &:hover,
  &:focus {
    color: #409eff;
    text-decoration: none;
  }
}

.mobile-page-title {
  flex: 1;
  min-width: 0;
  font-size: 16px;
  font-weight: 600;
  color: #303133;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-manager-name {
  flex: none;
  max-width: 96px;
  font-size: 12px;
  color: #909399;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-main {
  order: 1;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}

/* 页面贴底操作栏容器：位于滚动区之外，空时不占高度 */
.mobile-action-host {
  order: 2;
  flex: none;

  &:empty {
    display: none;
  }
}

/* 内容区撑满剩余高度：内容不满一页时把备案号推到底部，超过一页时随内容滚动 */
.mobile-main-content {
  flex: 1 0 auto;
  min-width: 0;
  padding: 12px 12px 16px;
}

.mobile-icp {
  flex: none;
  margin-top: auto;
}

.mobile-tabbar {
  order: 3;
  flex: none;
  display: flex;
  background-color: #ffffff;
  border-top: 1px solid #e4e7ed;
  padding-bottom: env(safe-area-inset-bottom);
}

.mobile-tab {
  flex: 1;
  min-height: 56px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  color: #909399;
  text-decoration: none;
  -webkit-tap-highlight-color: transparent;

  &:hover,
  &:focus {
    color: #909399;
    text-decoration: none;
  }

  &.is-active {
    color: #409eff;
  }
}

.mobile-tab-label {
  font-size: 11px;
  line-height: 1.2;
}

.drawer-brand {
  display: flex;
  align-items: center;
  height: 60px;
  padding: 0 16px;
  background-color: #263445;

  h2 {
    color: #ffffff;
    font-size: 16px;
    font-weight: 600;
  }
}

.drawer-menu {
  flex: 1;
  border-right: none;
  overflow-y: auto;
}

.drawer-footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
  border-top: 1px solid #e4e7ed;

  .drawer-manager {
    font-size: 13px;
    color: #606266;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* 团队放单会同时出现「返回用户端 / 退出登录」两个按钮，统一分组避免挤压 */
  .drawer-footer-actions {
    display: flex;
    flex: none;
    gap: 8px;
    align-items: center;
  }
}
</style>

<style lang="scss">
/* 抽屉内部为 teleport 渲染，改用全局样式保证生效 */
.mobile-drawer {
  .mobile-drawer-body {
    display: flex;
    flex-direction: column;
    padding: 0;
  }
}
</style>
