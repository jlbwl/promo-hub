<template>
  <div class="profile-page">
    <van-pull-refresh
      v-model="refreshing"
      @refresh="onRefresh"
    >
      <!-- 用户信息区域 -->
      <UserHeader :user-info="userInfo" />

      <!-- 功能列表 -->
      <van-cell-group
        inset
        class="func-group"
      >
        <van-cell
          title="我的收藏"
          icon="star-o"
          is-link
          @click="openFavorites"
        />
        <van-cell
          title="收款信息"
          icon="qr"
          is-link
          @click="openPaymentInfo"
        />
        <van-cell
          title="佣金信息"
          icon="gold-coin"
          is-link
          @click="openCommissionInfo"
        />
      </van-cell-group>

      <van-cell-group
        inset
        class="func-group"
      >
        <van-cell
          title="修改密码"
          icon="lock"
          is-link
          @click="handleChangePassword"
        />
        <van-cell
          title="关于我们"
          icon="info-o"
          is-link
          @click="handleAbout"
        />
        <van-cell
          title="联系客服"
          icon="service-o"
          is-link
          @click="handleContactService"
        />
      </van-cell-group>

      <!-- 退出登录按钮 -->
      <div class="logout-wrap">
        <van-button
          block
          round
          plain
          type="danger"
          size="large"
          @click="logoutDialogVisible = true"
        >
          退出登录
        </van-button>
      </div>
    </van-pull-refresh>

    <!-- 退出登录确认弹窗 -->
    <van-dialog
      v-model:show="logoutDialogVisible"
      title="提示"
      message="确定要退出登录吗？"
      show-cancel-button
      confirm-button-text="确定退出"
      cancel-button-text="取消"
      confirm-button-color="#9C382D"
      @confirm="doLogout"
    />

    <!-- 设置密码弹窗 -->
    <PasswordDialog
      ref="passwordDialogRef"
      :phone="userInfo.phone"
    />

    <!-- 联系客服弹窗（微信内直接跳转企业微信客服） -->
    <ContactServiceDialog ref="contactServiceRef" />
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { showDialog, showToast } from 'vant'
import { post, clearAuthStorage, getRefreshToken } from '@promo/shared/utils/request'
import { clearOrderContacts } from '../composables/useOrderContacts'
import { resetPriceVisibility } from '../composables/usePriceVisibility'
import { resetSubmissionSummary } from '../composables/useSubmissionSummary'
import { resetNotificationState } from '../composables/useNotifications'
import UserHeader from './profile/components/UserHeader.vue'
import PasswordDialog from './profile/components/PasswordDialog.vue'
import ContactServiceDialog from './profile/components/ContactServiceDialog.vue'
import { useUserInfo } from './profile/composables/useUserInfo'

// 路由实例
const router = useRouter()

// 用户信息
const { userInfo, loadUserInfo } = useUserInfo()

// 下拉刷新状态
const refreshing = ref(false)

// 弹窗引用
const passwordDialogRef = ref<{ open: () => void } | null>(null)
const contactServiceRef = ref<{ open: () => void } | null>(null)

onMounted(() => {
  loadUserInfo()
})

// 下拉刷新：重新拉取用户信息，失败时保留已展示的数据
const onRefresh = async () => {
  const [success] = await Promise.all([loadUserInfo()])
  if (!success) {
    showToast('刷新失败，请稍后重试')
  }
  refreshing.value = false
}

// 我的收藏：底部 Tab 已移除收藏，这里作为「我的」的二级入口，复用原收藏页
const openFavorites = () => {
  router.push('/cart')
}

// 收款信息
const openPaymentInfo = () => {
  router.push('/profile/payment')
}

// 佣金信息：底部 Tab 已移除佣金，这里作为「我的」的二级入口，直接复用原佣金页
const openCommissionInfo = () => {
  router.push('/commissions')
}

// 修改密码
const handleChangePassword = () => {
  passwordDialogRef.value?.open()
}

// 关于我们
const handleAbout = () => {
  showDialog({
    title: '关于我们',
    message: '产品展示系统 v1.0.0\n\n产品展示与管理平台。我们致力于为用户提供优质的产品展示服务。',
    confirmButtonText: '确定'
  })
}

// 联系客服：微信内直接进入企业微信客服，非微信展示客服二维码
const handleContactService = () => {
  contactServiceRef.value?.open()
}

// 退出登录弹窗
const logoutDialogVisible = ref(false)

// 执行退出登录
const doLogout = async () => {
  try {
    // 调用后端登出接口（销毁 session、吊销 refresh token）
    // 请求层不再默认携带 X-Refresh-Token，登出需显式在请求体传入
    const refreshToken = getRefreshToken()
    await post('/users/logout', refreshToken ? { refreshToken } : {})
  } catch (e) {
    // 即使后端调用失败，也继续清除本地数据
    logger.warn('后端登出失败:', e)
  } finally {
    // 清除当前账号的最近被推广人记忆（需在清除登录态之前解析账号键）
    clearOrderContacts()
    // 复位价格可见性状态：偏好按账号存服务端，本地不得保留上一个账号的可见性
    resetPriceVisibility()
    // 复位交单汇总：角标与页签共用的计数不得带到下一个账号
    resetSubmissionSummary()
    // 复位未读结算批次：结算角标不得把上一个账号的未读数带给下一个账号
    resetNotificationState()
    // 统一清除本地认证信息（token、refresh token、login_type 等）
    clearAuthStorage()
    showToast('已退出登录')
    router.replace('/login')
  }
}
</script>

<style scoped lang="scss">
.profile-page {
  min-height: 100%;
  background-color: var(--paper);
  padding-bottom: calc(20px + env(safe-area-inset-bottom));
}

// 功能列表
.profile-page :deep(.func-group) {
  margin: 10px 14px 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);

  .van-cell__left-icon {
    color: var(--brand);
    font-size: 19px;
    margin-right: 8px;
  }

  .van-cell {
    font-size: 13px;
    font-weight: 500;
  }
}

// 退出登录
.logout-wrap {
  margin: 20px 14px 0;

  :deep(.van-button) {
    height: 44px;
    font-size: 13px;
    border-color: var(--line);
    color: var(--danger);
    background: transparent;
  }
}

// 桌面 / 宽屏：设置类页面收窄居中，避免卡片被拉到整屏宽度
@include desktop {
  .profile-page :deep(.user-header) {
    padding: 40px 24px 44px;
  }

  .profile-page :deep(.user-info) {
    max-width: 640px;
    margin: 0 auto;
  }

  .profile-page :deep(.stats-card) {
    max-width: 640px;
    margin-right: auto;
    margin-left: auto;
  }

  .profile-page :deep(.func-group) {
    max-width: 640px;
    margin: 10px auto 0;
  }

  .profile-page .logout-wrap {
    max-width: 640px;
    margin: 20px auto 0;
  }
}
</style>
