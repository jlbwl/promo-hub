<template>
  <div class="tabbar-layout">
    <!-- 桌面端左侧常驻菜单（>=1024px 显示；与底部 Tab 共用 userNav.ts 的入口/角标/高亮） -->
    <AppSidebar
      :groups="navGroups"
      :active-name="activeNav"
      :badges="{
        submission: submissionSummary.unsubmitted,
        notifications: notificationState.unreconciled,
      }"
      @select="onNavClick"
    />

    <!-- 桌面端顶部导航（>=769px 显示，替代底部 Tabbar；与底部 Tab 使用同一套路由/图标/文案） -->
    <header
      v-show="!isProductDetail"
      class="desktop-nav"
    >
      <nav class="desktop-nav__inner">
        <button
          v-for="item in navItems"
          :key="item.name"
          type="button"
          class="desktop-nav__item"
          :class="{ 'desktop-nav__item--active': activeNav === item.name }"
          @click="onNavClick(item)"
        >
          <van-icon :name="item.icon" />
          <span>{{ item.label }}</span>
          <van-badge
            v-if="desktopBadgeCount(item) > 0"
            :content="navBadgeText(item)"
            class="desktop-nav__badge"
          />
        </button>
      </nav>
    </header>

    <!-- 主内容区域 -->
    <div class="tabbar-content">
      <router-view />
      <!-- ICP 备案信息（产品详情页也显示） -->
      <IcpFooter
        :icp-number="icpNumber"
        plain
      />
    </div>

    <!-- 底部悬浮导航（产品详情页隐藏）：白色大圆角容器 + 柔和投影，与屏幕底边脱开；
         安全区与浏览器工具栏的位置由 --tabbar-dock-* 统一换算（见 theme.scss） -->
    <van-tabbar
      v-show="!isProductDetail"
      v-model="activeTab"
      route
      fixed
      placeholder
      :before-change="onBeforeTabChange"
    >
      <!-- 白色底形：胶囊 + 中间随搜索键拱起的凸台，两块同色由同一个 drop-shadow 投出一体投影，
           不会叠出接缝；放在最底层，不参与点击与 Tab 语义 -->
      <div
        class="tabbar-dock-shape"
        aria-hidden="true"
      >
        <span class="tabbar-dock-shape__bar" />
        <!-- 凸台轮廓：凸拱顶(r36) + 两侧凹拱肩(r14)，三段圆弧彼此相切、
             再与容器平沿相切，整条边上切线连续，没有折角与尖顶 -->
        <svg
          class="tabbar-dock-shape__bump"
          viewBox="0 0 120 44"
          width="120"
          height="44"
          aria-hidden="true"
        >
          <path d="M0 24H13A22 22 0 0 0 30.8 14.9A36 36 0 0 1 89.2 14.9A22 22 0 0 0 107 24H120V44H0Z" />
        </svg>
      </div>

      <van-tabbar-item
        to="/home"
        name="home"
      >
        <template #icon="{ active }">
          <van-icon :name="tabIcon('home', active)" />
        </template>
        产品大厅
      </van-tabbar-item>
      <!-- 收藏 / 佣金入口已下线（收藏见产品大厅「只看收藏」），底部栏只保留产品大厅 / 交单 / 结算 / 我的 -->
      <!-- 交单（仅登录用户可见；角标 = 待交单数量，提醒 3 天保质期） -->
      <van-tabbar-item
        v-if="isLoggedIn"
        to="/submission"
        name="submission"
        :badge="submissionSummary.unsubmitted > 0 ? submissionSummary.unsubmitted : ''"
      >
        <template #icon="{ active }">
          <van-icon :name="tabIcon('submission', active)" />
        </template>
        交单
      </van-tabbar-item>
      <!-- 中间预留位：与两侧 Tab 等宽，让凸起的搜索 FAB 落在容器正中，不遮挡任何 Tab 文案 -->
      <div
        class="tabbar-search-slot"
        aria-hidden="true"
      />
      <!-- 结算（仅登录用户可见；角标 = 未对账结算批次数，打款后未对账时才出现） -->
      <van-tabbar-item
        v-if="isLoggedIn"
        to="/notifications"
        name="notifications"
        :badge="notificationBadge"
      >
        <template #icon="{ active }">
          <van-icon :name="tabIcon('notifications', active)" />
        </template>
        结算
      </van-tabbar-item>
      <!-- 我的（收款信息等设置项都在这里） -->
      <van-tabbar-item
        to="/profile"
        name="profile"
      >
        <template #icon="{ active }">
          <van-icon :name="tabIcon('profile', active)" />
        </template>
        我的
      </van-tabbar-item>
    </van-tabbar>

    <!-- 底栏中间凸起的搜索键：唤起产品大厅的聚焦搜索面板；面板打开时让位，避免透过毛玻璃露出。
         圆形 FAB（暖棕底 + 金色浮雕放大镜）圆心落在容器上沿，一半在容器外；文案「搜索」与两侧 Tab 同一字位 -->
    <button
      v-show="showSearchDock"
      type="button"
      class="tabbar-search-fab"
      aria-label="搜索产品"
      @click="handleSearchEntry"
    >
      <svg
        class="tabbar-search-fab__glyph"
        viewBox="0 0 28 28"
        fill="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient
            id="tabbar-fab-gold"
            x1="5"
            y1="4"
            x2="23"
            y2="24"
            gradientUnits="userSpaceOnUse"
          >
            <stop stop-color="#fff3d3" />
            <stop
              offset="0.46"
              stop-color="#f0c982"
            />
            <stop
              offset="1"
              stop-color="#b57f2f"
            />
          </linearGradient>
          <linearGradient
            id="tabbar-fab-gold-shadow"
            x1="5"
            y1="4"
            x2="23"
            y2="24"
            gradientUnits="userSpaceOnUse"
          >
            <stop stop-color="#7a4d14" />
            <stop
              offset="1"
              stop-color="#4a2c0b"
            />
          </linearGradient>
        </defs>
        <!-- 先铺深金做厚度，再叠金色描边，形成浮雕的立体边 -->
        <circle
          cx="11.6"
          cy="11.6"
          r="7.1"
          stroke="url(#tabbar-fab-gold-shadow)"
          stroke-width="4.1"
        />
        <circle
          cx="11.6"
          cy="11.6"
          r="7.1"
          stroke="url(#tabbar-fab-gold)"
          stroke-width="2.5"
        />
        <path
          d="M6.7 8.4a7 7 0 0 1 5.6-3.2"
          stroke="rgba(255, 247, 224, 0.92)"
          stroke-width="1.1"
          stroke-linecap="round"
        />
        <path
          d="m16.9 16.9 5.5 5.5"
          stroke="url(#tabbar-fab-gold-shadow)"
          stroke-width="4.1"
          stroke-linecap="round"
        />
        <path
          d="m16.4 16.4 5.2 5.2"
          stroke="url(#tabbar-fab-gold)"
          stroke-width="2.7"
          stroke-linecap="round"
        />
      </svg>
    </button>
    <span
      v-show="showSearchDock"
      class="tabbar-search-label"
      aria-hidden="true"
    >搜索</span>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showConfirmDialog } from 'vant'
import { DEFAULT_ICP_NUMBER } from '@promo/shared/utils/constants'
import IcpFooter from '@promo/shared/components/IcpFooter.vue'
import { useSubmissionSummary } from '../composables/useSubmissionSummary'
import { useNotifications } from '../composables/useNotifications'
import { useHallSearch } from '../composables/useHallSearch'
import AppSidebar from './AppSidebar.vue'
import { buildNavGroups, buildNavItems, resolveActiveNav, type NavEntryName, type NavItem, type NavName } from './userNav'

// 从环境变量读取 ICP 备案号（未配置时使用三端统一兜底值）
const icpNumber = import.meta.env.VITE_ICP_NUMBER || DEFAULT_ICP_NUMBER

// 当前激活的 Tab
const activeTab = ref('home')

// 待交单数量（交单菜单角标）：与交单中心页签共用同一份模块级状态，数字恒等
const { summary: submissionSummary, loadSummary: loadSubmissionSummary } = useSubmissionSummary()

// 未对账结算批次数（结算菜单角标）：与结算中心页共用同一份模块级状态
const { notificationState, loadUnreadCount: loadUnreadNotifications } = useNotifications()

// 角标超过 99 收敛为 99+，与侧边菜单口径一致
const notificationBadge = computed(() => {
  const count = notificationState.unreconciled
  if (count <= 0) return ''
  return count > 99 ? '99+' : String(count)
})

// 刷新待交单数量（交单菜单角标；失败保持旧值，不清零闪烁）
const refreshUnsubmittedCount = (): void => {
  if (!localStorage.getItem('user_token')) return
  void loadSubmissionSummary()
}

// 未读通知轮询间隔：后台打款后用户端无需手动刷新也能在一分钟内看到角标
const NOTIFICATION_POLL_INTERVAL = 60_000
let notificationTimer: ReturnType<typeof setInterval> | null = null

// 刷新未读通知数（失败保留旧值；未登录不发请求）
const refreshNotificationBadge = (): void => {
  if (!localStorage.getItem('user_token')) return
  void loadUnreadNotifications()
}

// 页面重新可见时立即补拉一次，避免后台挂起期间轮询暂停导致角标滞后
const onVisibilityChange = (): void => {
  if (document.visibilityState === 'visible') refreshNotificationBadge()
}

onMounted(() => {
  refreshNotificationBadge()
  window.addEventListener('submission-changed', refreshUnsubmittedCount)
  window.addEventListener('notifications-changed', refreshNotificationBadge)
  document.addEventListener('visibilitychange', onVisibilityChange)
  notificationTimer = setInterval(refreshNotificationBadge, NOTIFICATION_POLL_INTERVAL)
})

onBeforeUnmount(() => {
  window.removeEventListener('submission-changed', refreshUnsubmittedCount)
  window.removeEventListener('notifications-changed', refreshNotificationBadge)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (notificationTimer) {
    clearInterval(notificationTimer)
    notificationTimer = null
  }
})

// 获取当前路由
const route = useRoute()
const router = useRouter()

// 是否为产品详情页
const isProductDetail = computed(() => route.path.startsWith('/product'))

// 是否已登录
// 依赖 route.path：localStorage 非响应式，登录/登出发生页面跳转时随路由重新求值
const isLoggedIn = computed(() => {
  void route.path
  return !!localStorage.getItem('user_token')
})

// Tab 切换前拦截：访客不允许进入交单页（收藏 / 佣金已收进「我的」，由路由守卫兜底）
const onBeforeTabChange = (name: string | number) => {
  const isGuest = !localStorage.getItem('user_token')
  if (isGuest && name === 'submission') {
    const guestDialogOptions = {
      title: '提示',
      message: '访客模式不支持此功能，请登录后使用',
      confirmButtonText: '我知道了',
      teleport: 'body',
      safeAreaInsetBottom: true,
    }
    showConfirmDialog(guestDialogOptions)
    return false
  }
  return true
}

// 桌面顶部导航项与侧边菜单共用同一份清单（底部 Tab 的 to/icon/name 也与此一致）
const navItems = computed(() => buildNavItems(isLoggedIn.value))
const navGroups = computed(() => buildNavGroups(isLoggedIn.value))

// 底部 Tab 图标：选中时换实心版（线框 → 实心），与 userNav 的图标清单保持同一数据源
const tabIcon = (name: NavName, active: boolean): string => {
  const item = navItems.value.find(entry => entry.name === name)
  if (!item) return ''
  return active && item.activeIcon ? item.activeIcon : item.icon
}

// 桌面顶部导航角标：结算未读批次；交单角标仍在底栏/侧边菜单
const desktopBadgeCount = (item: NavItem): number => {
  if (item.name === 'notifications') return notificationState.unreconciled
  return 0
}

const navBadgeText = (item: NavItem): string => {
  const count = desktopBadgeCount(item)
  return count > 99 ? '99+' : String(count)
}

// 三种形态共用的高亮规则：按路由推导（与 van-tabbar 的 route 模式同一口径）
const activeNav = computed(() => resolveActiveNav(route.path))

// 已下线入口的页面（收藏 / 佣金信息）仍保留路由，但不占底部 Tab
const SECONDARY_NAV: NavEntryName[] = ['cart', 'commissions']

// 导航点击：沿用底部 Tab 的访客拦截逻辑与跳转行为
const onNavClick = (item: NavItem) => {
  if (!onBeforeTabChange(item.name)) return
  if (route.path === item.path) return
  if (!SECONDARY_NAV.includes(item.name)) activeTab.value = item.name
  router.push(item.path)
}

// 凸起的搜索键：唤起大厅的聚焦搜索面板；在其他 Tab 页点击时先回到产品大厅
const { visible: hallSearchVisible, open: openSearchPopup } = useHallSearch()

// FAB 与「搜索」文案同进同退：产品详情页底栏整体隐藏，面板打开时让位
const showSearchDock = computed(() => !isProductDetail.value && !hallSearchVisible.value)

const handleSearchEntry = () => {
  if (!route.path.startsWith('/home')) {
    router.push('/home')
  }
  openSearchPopup()
}

// 监听路由变化，同步更新 Tab 激活状态
watch(
  () => route.path,
  (newPath) => {
    const name = resolveActiveNav(newPath)
    // 已下线入口的页面（收藏 / 佣金信息）底部 Tab 不参与高亮，保持在上一个 Tab 上
    if (name && !SECONDARY_NAV.includes(name)) activeTab.value = name
    // 路由切换时刷新待交单：从产品详情做单后返回列表页，角标与页面需拿到同一份最新计数
    refreshUnsubmittedCount()
  },
  { immediate: true }
)
</script>

<style scoped lang="scss">
.tabbar-layout {
  display: flex;
  flex-direction: column;
  height: 100%;
  // iOS Safari / 微信地址栏展开时 100% 仍按布局视口计算，比可视高度大，
  // 会让内容底部（分页条）沉到固定 Tabbar 之下并产生整页回弹；用 dvh 锁定可视视口
  height: 100dvh;
  // 不支持 dvh 的旧内核（低版本 Android 微信 X5 等）：回退到 main.ts 实测写入的真实可视高度，
  // 否则滚动区域比可视区高，页面顶部内容会被顶出屏幕
  @supports not (height: 100dvh) {
    height: calc(var(--vh, 1vh) * 100);
  }
  overflow: hidden;
  background: var(--paper);
}

.tabbar-content {
  flex: 1;
  overflow-y: auto;
  // 回退为 auto：iOS 下 -webkit-overflow-scrolling: touch 会生成独立惯性滚动容器，
  // 内部图层的裁剪/光栅化交给滚动层异步处理，反而放大「首帧少画一层」的问题；
  // overscroll-behavior 阻止滚动链传递到 body，减少边缘回弹
  -webkit-overflow-scrolling: auto;
  overscroll-behavior: contain;
  background: var(--paper);
}

// ============ 底部悬浮导航 ============
// Vant 的占位块按实测高度写内联 style，这里改为按「容器 + 离底间距 + 安全区」预留，
// 内容滚到底时不会被容器压住（占位块在 >=769px 由 global.scss 隐藏）
:deep(.van-tabbar__placeholder) {
  height: var(--tabbar-dock-offset) !important;
}

// 纯白大圆角容器：与屏幕底边脱开、左右留白收窄，靠柔和投影浮起；
// 底色与投影都交给 .tabbar-dock-shape（胶囊 + 凸台合成一块白、一个投影），
// 原 Vant 的顶部细线 / 贴底色 / 固定贴底布局在这里全部替换
:deep(.van-tabbar.van-tabbar--fixed) {
  right: 12px;
  bottom: calc(var(--tabbar-dock-gap) + env(safe-area-inset-bottom, 0px));
  left: 12px;
  box-sizing: border-box;
  width: auto;
  height: var(--tabbar-dock-height);
  padding: 0 4px;
  border: none;
  background: transparent;
  // 底栏整体压在产品大厅的分类吸顶条（.home-mast z-index:20）/ 分组吸顶标题（z-index:10）之上，
  // 保证胶囊与凸台的白色背景始终完整；搜索面板 2200、Vant 弹层 2000+、使用说明 3000 仍在底栏之上
  z-index: 500;
  box-shadow: none;
  overflow: visible;
}

// 白色底形：胶囊 + 中间凸台
:deep(.tabbar-dock-shape) {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  // 投影只对「胶囊 ∪ 凸台」的轮廓算一次，接缝处不会出现断口
  filter:
    drop-shadow(0 16px 22px rgba(60, 45, 25, 0.16))
    drop-shadow(0 4px 8px rgba(60, 45, 25, 0.08));
}

:deep(.tabbar-dock-shape__bar) {
  position: absolute;
  inset: 0;
  border-radius: 32px;
  background: var(--surface);
}

// 凸台：与 FAB 同心的圆拱（凸拱 r36、拱顶高出平沿 --tabbar-dock-rise=24px），
// 两侧用 r22 凹拱肩平滑收进容器平沿；白环在 FAB 上沿保持约 6px。
// 路径按 24px 拱高绘制（viewBox 里平沿在 y=24），改 rise 需同步改路径
:deep(.tabbar-dock-shape__bump) {
  position: absolute;
  top: calc(-1 * var(--tabbar-dock-rise));
  left: 50%;
  width: 120px;
  height: 44px;
  fill: var(--surface);
  transform: translateX(-50%);
}

// 两侧 Tab：浅灰线性图标在上、文案在下；选中换成实心图标 + 品牌棕
:deep(.van-tabbar-item) {
  position: relative;
  z-index: 1;
  flex: 1 1 0;
  min-width: 0;
  color: var(--tabbar-idle);
  font-size: 13px;
  line-height: 1.15;
  letter-spacing: 0.01em;
  transition: color var(--duration) var(--ease);
}

:deep(.van-tabbar-item__icon) {
  margin-bottom: 6px;
  font-size: 25px;
  line-height: 1;
}

:deep(.van-tabbar-item--active) {
  color: var(--brand);
  font-weight: 600;
}

// 角标跟着大图标上移一点，避免压住图标主体
:deep(.van-tabbar-item__icon .van-badge--fixed) {
  top: -2px;
  right: -6px;
}

// 中间预留位：与 Tab 项等宽，保证凸起按钮落在容器正中；本身不接点击，避免透明区域吃掉触摸
.tabbar-search-slot {
  flex: 1 1 0;
  min-width: 0;
  pointer-events: none;
}

// 凸起的搜索键：暖棕圆形 FAB 坐在容器中间的白色凸台上（与凸台同心，露出上沿 18px）；
// 暖光 + 内阴影做出立体的凸出感；只出现在移动端底栏形态，桌面端由顶部导航 + 大厅搜索入口承担
.tabbar-search-fab {
  position: fixed;
  bottom: calc(var(--tabbar-dock-gap) + env(safe-area-inset-bottom, 0px) + var(--tabbar-dock-height) - 42px);
  left: 50%;
  z-index: 501;
  display: grid;
  place-items: center;
  width: 60px;
  height: 60px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background:
    radial-gradient(62% 48% at 50% 4%, rgba(255, 230, 184, 0.58) 0%, rgba(255, 230, 184, 0) 66%),
    linear-gradient(178deg, #b0743a 0%, #92581f 46%, #653914 100%);
  box-shadow:
    0 16px 28px -12px rgba(74, 43, 16, 0.6),
    0 6px 14px -6px rgba(60, 45, 25, 0.28),
    inset 0 1px 0 rgba(255, 246, 222, 0.46),
    inset 0 0 0 1px rgba(255, 232, 190, 0.14),
    inset 0 -6px 14px rgba(43, 26, 10, 0.4);
  transform: translateX(-50%);
  cursor: pointer;
  transition: transform var(--duration) var(--ease), box-shadow var(--duration) var(--ease);

  &:active {
    transform: translateX(-50%) scale(0.93);
  }

  &:focus-visible {
    outline: 2px solid var(--gold);
    outline-offset: 3px;
  }
}

// 金色放大镜：投影 + 顶部高光让金色描边「凸」出棕色底
.tabbar-search-fab__glyph {
  display: block;
  width: 32px;
  height: 32px;
  filter: drop-shadow(0 1.5px 1.5px rgba(38, 22, 8, 0.55)) drop-shadow(0 -1px 0 rgba(255, 238, 200, 0.28));
}

// FAB 文案：与两侧 Tab 文案同一字位（容器内底部一行）
.tabbar-search-label {
  position: fixed;
  bottom: calc(var(--tabbar-dock-gap) + env(safe-area-inset-bottom, 0px) + 16px);
  left: 50%;
  z-index: 501;
  color: var(--brand);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.15;
  letter-spacing: 0.01em;
  transform: translateX(-50%);
  pointer-events: none;
}

@include desktop {
  .tabbar-search-fab,
  .tabbar-search-label {
    display: none;
  }
}

// 选中图标带一点点品牌暖光
:deep(.van-tabbar-item--active .van-icon) {
  filter: drop-shadow(0 0 6px var(--tabbar-glow));
}

// 桌面顶部导航：默认不渲染占位，仅 >=769px 显示
.desktop-nav {
  display: none;
}

@include desktop {
  .desktop-nav {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    height: 64px;
    padding: 0 24px;
    background: var(--paper);
    border-bottom: 1px solid var(--line);
    box-shadow: 0 8px 20px -24px rgba(80, 60, 35, 0.6);
  }

  // 与内容版心（1200）对齐
  .desktop-nav__inner {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    max-width: 1200px;
    height: 100%;
    margin: 0 auto;
  }

  .desktop-nav__item {
    display: inline-flex;
    position: relative;
    align-items: center;
    gap: 6px;
    height: 100%;
    padding: 0 14px;
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 14px;
    letter-spacing: 0.02em;
    cursor: pointer;
    transition: color 0.2s ease;

    .van-icon {
      font-size: 17px;
    }

    &:hover {
      color: var(--brand-deep);
    }
  }

  .desktop-nav__item--active {
    color: var(--brand-deep);
    font-weight: 650;

    &::after {
      content: '';
      position: absolute;
      right: 14px;
      bottom: 0;
      left: 14px;
      height: 2px;
      border-radius: 2px 2px 0 0;
      background: var(--brand);
    }

    .van-icon {
      filter: drop-shadow(0 0 6px var(--tabbar-glow));
    }
  }

  .desktop-nav__badge {
    margin-left: 2px;
  }
}

// >=1024px：左侧常驻菜单接管导航，顶部导航让位。
// 只改这一档，769–1023px 仍是顶部导航，<769px 仍是底部 Tabbar。
@include desktop-sidebar {
  .tabbar-layout {
    // 供 position: fixed 的底部操作栏换算「相对内容列居中」（后代元素继承此变量）
    --shell-sidebar-w: #{$shell-sidebar-width};
    display: grid;
    grid-template-columns: var(--shell-sidebar-w) minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
  }

  // 顶部导航被侧栏替代，不再占高
  .desktop-nav {
    display: none;
  }

  // 网格子项默认 min-width/min-height 为 auto，需显式收敛，否则长列表会撑破内容列
  .tabbar-content {
    min-width: 0;
    min-height: 0;
  }
}
</style>
