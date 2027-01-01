<template>
  <div class="admin-layout-wrapper">
    <!-- 移动端侧边栏遮罩 -->
    <transition name="mask-fade">
      <div
        v-if="sidebarVisible && isMobile"
        class="sidebar-mask"
        @click="closeSidebar"
      />
    </transition>

    <el-container class="admin-layout">
      <!-- 左侧导航栏 -->
      <el-aside
        width="220px"
        class="admin-aside"
        :class="{ 'aside-visible': sidebarVisible }"
      >
        <div class="logo">
          <h2>管理后台</h2>
          <el-button
            v-if="isMobile"
            class="aside-close"
            circle
            aria-label="关闭侧边栏"
            @click="closeSidebar"
          >
            <el-icon><Close /></el-icon>
          </el-button>
        </div>
        <el-menu
          :default-active="activeMenu"
          class="admin-menu"
          background-color="#304156"
          text-color="#bfcbd9"
          active-text-color="#409eff"
          router
          @select="handleMenuSelect"
        >
          <el-menu-item index="/dashboard">
            <el-icon><Odometer /></el-icon>
            <span>仪表盘</span>
          </el-menu-item>

          <div class="menu-group-title">
            业务运营
          </div>
          <el-sub-menu index="/order-dispatch">
            <template #title>
              <el-icon><Tickets /></el-icon>
              <span>订单与派单</span>
            </template>
            <el-menu-item index="/daily-orders">
              每日收单
            </el-menu-item>
            <el-menu-item index="/categories">
              派单管理
            </el-menu-item>
            <el-menu-item index="/product-listings">
              <span>上架审核</span>
              <span
                v-if="listingReviewUnreadCount > 0"
                class="menu-badge"
              >{{ listingReviewUnreadCount > 99 ? '99+' : listingReviewUnreadCount }}</span>
            </el-menu-item>
          </el-sub-menu>
          <el-sub-menu index="/user-channel">
            <template #title>
              <el-icon><UserFilled /></el-icon>
              <span>用户与渠道</span>
            </template>
            <el-menu-item index="/managers">
              渠道管理
            </el-menu-item>
            <el-menu-item index="/publishers">
              团队放单管理
            </el-menu-item>
            <el-menu-item index="/manager-applications">
              <span>渠道经理入驻审核</span>
              <span
                v-if="managerApplicationUnreadCount > 0"
                class="menu-badge"
              >{{ managerApplicationUnreadCount > 99 ? '99+' : managerApplicationUnreadCount }}</span>
            </el-menu-item>
            <el-menu-item index="/users">
              推广团队管理
            </el-menu-item>
            <el-menu-item index="/customers">
              收款信息管理
            </el-menu-item>
          </el-sub-menu>
          <el-sub-menu index="/marketing">
            <template #title>
              <el-icon><Present /></el-icon>
              <span>营销与拉新</span>
            </template>
            <el-menu-item index="/promo-materials">
              宣传资料
            </el-menu-item>
            <el-menu-item index="/lead-roi">
              获客渠道 ROI
            </el-menu-item>
            <el-menu-item index="/lead-sources">
              AI 获客线索
            </el-menu-item>
            <el-menu-item index="/kb">
              AI 答疑知识库
            </el-menu-item>
            <el-menu-item index="/marketing-links">
              AI 获客推广链接
            </el-menu-item>
          </el-sub-menu>
          <el-menu-item index="/feedback">
            <el-icon><ChatDotRound /></el-icon>
            <span>意见反馈</span>
            <span
              v-if="feedbackUnreadCount > 0"
              class="menu-badge"
            >{{ feedbackUnreadCount > 99 ? '99+' : feedbackUnreadCount }}</span>
          </el-menu-item>

          <div class="menu-group-title">
            财务结算
          </div>
          <el-menu-item index="/commission-settlements">
            <el-icon><List /></el-icon>
            <span>佣金核销</span>
          </el-menu-item>
          <el-menu-item index="/settlements">
            <el-icon><Coin /></el-icon>
            <span>结算管理</span>
          </el-menu-item>
          <el-menu-item index="/commissions">
            <el-icon><Wallet /></el-icon>
            <span>佣金管理</span>
          </el-menu-item>

          <div class="menu-group-title">
            系统管理
          </div>
          <el-menu-item index="/settings">
            <el-icon><Setting /></el-icon>
            <span>系统设置</span>
          </el-menu-item>
          <el-menu-item index="/operation-logs">
            <el-icon><Files /></el-icon>
            <span>操作日志</span>
          </el-menu-item>
        </el-menu>
      </el-aside>

      <el-container>
        <!-- 顶部栏 -->
        <el-header class="admin-header">
          <div class="header-left">
            <el-button
              v-if="isMobile"
              class="menu-btn"
              aria-label="展开侧边栏"
              :aria-expanded="sidebarVisible"
              @click="toggleSidebar"
            >
              <el-icon><MenuIcon /></el-icon>
            </el-button>
            <span class="page-title">{{ pageTitle }}</span>
          </div>
          <div class="header-right">
            <span
              class="admin-name"
              :title="adminPhone"
            >{{ adminName }}</span>
            <el-button
              type="danger"
              text
              @click="handleLogout"
            >
              退出登录
            </el-button>
          </div>
        </el-header>

        <!-- 主内容区（可滚动） -->
        <el-main class="admin-main">
          <router-view />
        </el-main>

        <!-- ICP 备案信息 -->
        <IcpFooter :icp-number="icpNumber" />
      </el-container>
    </el-container>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Odometer, UserFilled, Setting, Wallet, Files, Tickets, Coin, ChatDotRound, Menu as MenuIcon, Close, List, Present } from '@element-plus/icons-vue'
import { ElMessageBox } from 'element-plus'
import { post, clearAuthStorage } from '@promo/shared/utils/request'
import IcpFooter from '@promo/shared/components/IcpFooter.vue'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { feedbackUnreadCount, refreshFeedbackUnread } from '../views/feedback/useFeedbackUnread'
import {
  listingReviewUnreadCount,
  refreshListingReviewUnread,
} from '../views/productListing/useListingReviewUnread'
import {
  managerApplicationUnreadCount,
  refreshManagerApplicationUnread,
} from '../views/managerApplication/useApplicationUnread'

const route = useRoute()
const router = useRouter()

// 从环境变量读取 ICP 备案号
const icpNumber = import.meta.env.VITE_ICP_NUMBER || ''

// 当前激活的菜单项
const activeMenu = computed(() => route.path)

// 页面标题
const pageTitle = computed(() => (route.meta.title as string) || '管理后台')

// 顶栏展示当前登录管理员，避免多人共用电脑时无法确认账号
const readAdminInfo = (): { name?: string; phone?: string } | null => {
  try {
    const raw = localStorage.getItem('admin_info')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}
const adminInfo = ref(readAdminInfo())
const adminName = computed(() => adminInfo.value?.name || '管理员')
const adminPhone = computed(() => adminInfo.value?.phone || '')

// 是否是移动端
const { isMobile } = useIsMobile()
const sidebarVisible = ref(false)

// 移动端抽屉的展开/收起
const toggleSidebar = () => {
  sidebarVisible.value = !sidebarVisible.value
}
const closeSidebar = () => {
  sidebarVisible.value = false
}

// 回到桌面宽度时关闭移动端侧栏，避免遮罩残留
watch(isMobile, (mobile) => {
  if (!mobile) {
    sidebarVisible.value = false
  }
})

// 移动端路由切换后自动收起侧栏
watch(() => route.path, () => {
  if (isMobile.value) {
    closeSidebar()
  }
})

// 抽屉展开时锁定页面滚动，收起或卸载时恢复
const syncBodyScrollLock = () => {
  document.body.style.overflow = sidebarVisible.value && isMobile.value ? 'hidden' : ''
}
watch([sidebarVisible, isMobile], syncBodyScrollLock)

// ESC 关闭移动端抽屉
const handleKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape' && sidebarVisible.value && isMobile.value) {
    closeSidebar()
  }
}
onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  // 进入后台拉一次未读数，低频场景不轮询
  void refreshFeedbackUnread()
  void refreshListingReviewUnread()
  void refreshManagerApplicationUnread()
})
onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
  document.body.style.overflow = ''
})

const handleMenuSelect = () => {
  if (isMobile.value) {
    closeSidebar()
  }
}

const handleLogout = async () => {
  try {
    await ElMessageBox.confirm('确定要退出登录吗？', '提示', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning'
    })
  } catch {
    // 用户取消退出
    return
  }

  // 先吊销服务端 refresh token，再清理本端登录态
  const refreshToken = localStorage.getItem('admin_refresh_token')
  try {
    await post('/auth/logout', refreshToken ? { refreshToken } : {})
  } catch {
    // 服务端吊销失败不阻塞本地退出
  }
  clearAuthStorage()
  router.push('/login')
}

</script>

<style lang="scss" scoped>
.admin-layout-wrapper {
  height: 100%;
  height: 100dvh;
  position: relative;
  overflow: hidden;
}

.admin-layout {
  height: 100%;
  height: 100dvh;
  min-width: 0;
}

.sidebar-mask {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background-color: rgba(0, 0, 0, 0.5);
  z-index: 100;
  -webkit-tap-highlight-color: transparent;
}

.mask-fade-enter-active,
.mask-fade-leave-active {
  transition: opacity 0.25s ease;
}

.mask-fade-enter-from,
.mask-fade-leave-to {
  opacity: 0;
}

.admin-aside {
  background-color: #304156;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  flex-shrink: 0;

  .logo {
    position: relative;
    height: 60px;
    display: flex;
    align-items: center;
    justify-content: center;
    background-color: #263445;

    h2 {
      color: #fff;
      font-size: 18px;
      font-weight: 600;
      letter-spacing: 2px;
    }
  }

  .admin-menu {
    border-right: none;

    // 业务域分组小标题：视觉降噪，不占菜单层级
    .menu-group-title {
      padding: 16px 20px 6px;
      font-size: 12px;
      color: #7f8ea1;
      letter-spacing: 1px;
      line-height: 20px;
    }

    .menu-badge {
      min-width: 18px;
      margin-left: auto;
      padding: 0 6px;
      border-radius: 9px;
      background: #f56c6c;
      color: #fff;
      font-size: 11px;
      line-height: 18px;
      text-align: center;
    }
  }
}

.admin-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background-color: #fff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
  padding: 0 20px;
  height: 60px;

  .header-left {
    display: flex;
    align-items: center;
    gap: 12px;

    .menu-btn {
      display: none;
    }

    .page-title {
      font-size: 16px;
      font-weight: 600;
      color: #303133;
    }
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 16px;

    .admin-name {
      font-size: 14px;
      color: #606266;
    }
  }
}

.admin-main {
  background-color: #f5f7fa;
  padding: 20px;
  overflow-y: auto;
  overflow-x: hidden;
  // 约束 2：不使用独立惯性滚动容器，避免破坏列表行合成层的裁剪
  -webkit-overflow-scrolling: auto;
  overscroll-behavior: contain;
  min-width: 0;
}

@media (max-width: 768px) {
  .admin-aside {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    z-index: 101;
    width: 220px;
    max-width: 80vw;
    overflow-x: hidden;
    overflow-y: auto;
    padding-bottom: env(safe-area-inset-bottom, 0px);
    box-shadow: 2px 0 12px rgba(0, 0, 0, 0.2);
    transform: translateX(-100%);
    visibility: hidden;
    transition: transform 0.25s ease, visibility 0.25s ease;

    &.aside-visible {
      transform: translateX(0);
      visibility: visible;
    }

    .logo {
      position: sticky;
      top: 0;
      z-index: 2;
      height: calc(60px + env(safe-area-inset-top, 0px));
      padding-top: env(safe-area-inset-top, 0px);

      .aside-close {
        position: absolute;
        top: 50%;
        right: 8px;
        width: 44px;
        height: 44px;
        min-height: 44px;
        color: #fff;
        background-color: transparent;
        border-color: rgba(255, 255, 255, 0.3);
        transform: translateY(-50%);
      }
    }
  }

  .admin-header {
    height: 56px;
    padding: 0 12px;

    .header-left {
      gap: 8px;
      min-width: 0;

      .menu-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 44px;
        height: 44px;
        min-height: 44px;
        flex-shrink: 0;
        margin-left: -8px;
      }

      .page-title {
        font-size: 14px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }

    .header-right {
      gap: 10px;
      flex-shrink: 0;

      .admin-name {
        display: none;
      }
    }
  }

  .admin-main {
    padding: 15px;
  }
}
</style>
