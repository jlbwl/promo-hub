<template>
  <div class="tabbar-layout">
    <!-- 桌面端左侧常驻菜单（>=1024px 显示；与底部 Tab 共用 userNav.ts 的入口/角标/高亮） -->
    <AppSidebar
      :groups="navGroups"
      :active-name="activeNav"
      :badges="{ favorite: favoriteCount, submission: submissionSummary.unsubmitted }"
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
            v-if="item.name === 'cart' && favoriteCount > 0"
            :content="favoriteCount"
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

    <!-- 底部 Tab 导航（产品详情页隐藏） -->
    <van-tabbar
      v-show="!isProductDetail"
      v-model="activeTab"
      route
      fixed
      placeholder
      safe-area-inset-bottom
      :before-change="onBeforeTabChange"
    >
      <van-tabbar-item
        to="/home"
        icon="home-o"
        name="home"
      >
        产品大厅
      </van-tabbar-item>
      <!-- 收藏（仅登录用户可见） -->
      <van-tabbar-item
        v-if="isLoggedIn"
        to="/cart"
        icon="star-o"
        name="cart"
        :badge="favoriteCount > 0 ? favoriteCount : ''"
      >
        收藏
      </van-tabbar-item>
      <!-- 交单（仅登录用户可见；角标 = 待交单数量，提醒 3 天保质期） -->
      <van-tabbar-item
        v-if="isLoggedIn"
        to="/submission"
        icon="todo-list-o"
        name="submission"
        :badge="submissionSummary.unsubmitted > 0 ? submissionSummary.unsubmitted : ''"
      >
        交单
      </van-tabbar-item>
      <!-- 佣金（仅登录用户可见） -->
      <van-tabbar-item
        v-if="isLoggedIn"
        to="/commissions"
        icon="gold-coin"
        name="commissions"
      >
        佣金
      </van-tabbar-item>
      <van-tabbar-item
        to="/profile"
        icon="user-o"
        name="profile"
      >
        我的
      </van-tabbar-item>
    </van-tabbar>
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showConfirmDialog } from 'vant'
import { get } from '@promo/shared/utils/request'
import { DEFAULT_ICP_NUMBER } from '@promo/shared/utils/constants'
import type { CartItem } from '@promo/shared/types'
import IcpFooter from '@promo/shared/components/IcpFooter.vue'
import { useSubmissionSummary } from '../composables/useSubmissionSummary'
import AppSidebar from './AppSidebar.vue'
import { buildNavGroups, buildNavItems, resolveActiveNav, type NavItem } from './userNav'

// 从环境变量读取 ICP 备案号（未配置时使用三端统一兜底值）
const icpNumber = import.meta.env.VITE_ICP_NUMBER || DEFAULT_ICP_NUMBER

// 当前激活的 Tab
const activeTab = ref('home')

// 收藏数量（接口仍沿用 /cart，UI 文案统一为「收藏」）
const favoriteCount = ref(0)

// 待交单数量（交单菜单角标）：与交单中心页签共用同一份模块级状态，数字恒等
const { summary: submissionSummary, loadSummary: loadSubmissionSummary } = useSubmissionSummary()

// 获取当前用户ID
const getUserId = () => {
  try {
    const info = JSON.parse(localStorage.getItem('user_info') || '{}') as { id?: string }
    return info.id || ''
  } catch { return '' }
}

// 获取收藏数量（/cart 即收藏列表）
const fetchFavoriteCount = async () => {
  const userId = getUserId()
  if (!userId) return
  try {
    const res = await get<CartItem[]>('/cart', { userId })
    if (res.code === 0) {
      favoriteCount.value = res.data?.length || 0
    }
  } catch (error) {
    logger.error('获取收藏数量失败:', error)
  }
}

// 刷新待交单数量（交单菜单角标；失败保持旧值，不清零闪烁）
const refreshUnsubmittedCount = (): void => {
  if (!localStorage.getItem('user_token')) return
  void loadSubmissionSummary()
}

onMounted(() => {
  fetchFavoriteCount()
  window.addEventListener('favorites-changed', fetchFavoriteCount)
  window.addEventListener('submission-changed', refreshUnsubmittedCount)
})

onBeforeUnmount(() => {
  window.removeEventListener('favorites-changed', fetchFavoriteCount)
  window.removeEventListener('submission-changed', refreshUnsubmittedCount)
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

// Tab 切换前拦截：访客不允许进入收藏/佣金/交单页
const onBeforeTabChange = (name: string | number) => {
  const isGuest = !localStorage.getItem('user_token')
  if (isGuest && (name === 'cart' || name === 'commissions' || name === 'submission')) {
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

// 三种形态共用的高亮规则：按路由推导（与 van-tabbar 的 route 模式同一口径）
const activeNav = computed(() => resolveActiveNav(route.path))

// 导航点击：沿用底部 Tab 的访客拦截逻辑与跳转行为
const onNavClick = (item: NavItem) => {
  if (!onBeforeTabChange(item.name)) return
  if (route.path === item.path) return
  if (item.name !== 'payment') activeTab.value = item.name
  router.push(item.path)
}

// 监听路由变化，同步更新 Tab 激活状态
watch(
  () => route.path,
  (newPath) => {
    const name = resolveActiveNav(newPath)
    // 收款信息是「我的」的二级页：底部 Tab 不参与高亮，保持在上一个 Tab 上
    if (name && name !== 'payment') activeTab.value = name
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

// 底栏文字：选中态加粗，未选中保持克制
:deep(.van-tabbar-item) {
  letter-spacing: 0.02em;
}

:deep(.van-tabbar-item--active) {
  font-weight: 650;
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
