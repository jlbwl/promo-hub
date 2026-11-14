<template>
  <div class="tabbar-layout">
    <!-- 主内容区域 -->
    <div class="tabbar-content">
      <router-view />
      <!-- ICP 备案信息（产品详情页也显示） -->
      <IcpFooter :icp-number="icpNumber" />
    </div>

    <!-- 底部 Tab 导航（产品详情页隐藏） -->
    <van-tabbar
      v-show="!isProductDetail"
      v-model="activeTab"
      route
      fixed
      placeholder
      :before-change="onBeforeTabChange"
    >
      <van-tabbar-item
        to="/home"
        icon="home-o"
        name="home"
      >
        产品大厅
      </van-tabbar-item>
      <!-- 收藏（仅登录用户可见：主账户和员工账户） -->
      <van-tabbar-item
        v-if="isLoggedIn"
        to="/cart"
        icon="star-o"
        name="cart"
        :badge="cartCount > 0 ? cartCount : ''"
      >
        收藏
      </van-tabbar-item>
      <!-- 佣金（仅登录用户可见：主账户和员工账户） -->
      <van-tabbar-item
        v-if="isLoggedIn"
        to="/commissions"
        icon="gold-coin"
        name="commissions"
      >
        佣金
      </van-tabbar-item>
      <van-tabbar-item
        :to="isEmployee ? '/employee-profile' : '/profile'"
        icon="user-o"
        :name="isEmployee ? 'employee-profile' : 'profile'"
      >
        {{ isEmployee ? '员工中心' : '我的' }}
      </van-tabbar-item>
    </van-tabbar>
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRoute } from 'vue-router'
import { showConfirmDialog } from 'vant'
import { get } from '@promo/shared/utils/request'
import { DEFAULT_ICP_NUMBER } from '@promo/shared/utils/constants'
import type { CartItem } from '@promo/shared/types'
import IcpFooter from '../components/IcpFooter.vue'

// 从环境变量读取 ICP 备案号（未配置时使用三端统一兜底值）
const icpNumber = import.meta.env.VITE_ICP_NUMBER || DEFAULT_ICP_NUMBER

// 当前激活的 Tab
const activeTab = ref('home')

// 购物车数量
const cartCount = ref(0)

// 获取当前用户ID（支持员工账户）
const getUserId = () => {
  try {
    const loginType = localStorage.getItem('login_type')
    if (loginType === 'employee') {
      const employeeInfo = JSON.parse(localStorage.getItem('employee_info') || '{}') as { userId?: string; id?: string }
      return employeeInfo.userId || employeeInfo.id || ''
    }
    const info = JSON.parse(localStorage.getItem('user_info') || '{}') as { id?: string }
    return info.id || ''
  } catch { return '' }
}

// 获取购物车数量
const fetchCartCount = async () => {
  const userId = getUserId()
  if (!userId) return
  try {
    const res = await get<CartItem[]>('/cart', { userId })
    if (res.code === 0) {
      cartCount.value = res.data?.length || 0
    }
  } catch (error) {
    logger.error('获取购物车数量失败:', error)
  }
}

onMounted(() => {
  fetchCartCount()
  window.addEventListener('cart-changed', fetchCartCount)
})

onBeforeUnmount(() => {
  window.removeEventListener('cart-changed', fetchCartCount)
})

// 获取当前路由
const route = useRoute()

// 是否为产品详情页
const isProductDetail = computed(() => route.path.startsWith('/product'))

// 是否为员工账户
const isEmployee = computed(() => {
  return localStorage.getItem('login_type') === 'employee'
})

// 是否已登录（主账户或员工账户）
// 依赖 route.path：localStorage 非响应式，登录/登出发生页面跳转时随路由重新求值
const isLoggedIn = computed(() => {
  void route.path
  return !!localStorage.getItem('user_token') || !!localStorage.getItem('employee_token')
})

// Tab 切换前拦截：访客不允许进入收藏/佣金页
const onBeforeTabChange = (name: string | number) => {
  const isGuest = !localStorage.getItem('user_token') && !localStorage.getItem('employee_token')
  if (isGuest && (name === 'cart' || name === 'commissions')) {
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

// 监听路由变化，同步更新 Tab 激活状态
watch(
  () => route.path,
  (newPath) => {
    if (newPath.startsWith('/home') || newPath.startsWith('/product')) {
      activeTab.value = 'home'
    } else if (newPath.startsWith('/commissions')) {
      activeTab.value = 'commissions'
    } else if (newPath.startsWith('/profile') || newPath.startsWith('/employee-profile')) {
      activeTab.value = isEmployee.value ? 'employee-profile' : 'profile'
    }
  },
  { immediate: true }
)
</script>

<style scoped lang="scss">
.tabbar-layout {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--paper);
}

.tabbar-content {
  flex: 1;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  background: var(--paper);
}

// 底栏文字：选中态加粗，未选中保持克制
:deep(.van-tabbar-item) {
  letter-spacing: 0.02em;
}

:deep(.van-tabbar-item--active) {
  font-weight: 650;
}

// 选中图标略有暖金光泽
:deep(.van-tabbar-item--active .van-icon) {
  filter: drop-shadow(0 0 6px rgba(226, 196, 142, 0.35));
}
</style>
