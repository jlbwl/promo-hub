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
        <!-- 「我要放单」：未开通→我要放单 / 已开通→放单工作台 / 已停用→资格已停用 -->
        <van-cell
          :title="publisherEntryTitle"
          icon="shop-o"
          is-link
          @click="handlePublisherEntry"
        />
        <van-cell
          title="收款信息"
          icon="qr"
          is-link
          @click="openPaymentInfo"
        />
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

    <!-- 收款信息弹层（与修改密码 / 关于我们共用同一个底部弹层） -->
    <PaymentInfoDialog ref="paymentDialogRef" />

    <!-- 设置密码弹窗 -->
    <PasswordDialog
      ref="passwordDialogRef"
      :phone="userInfo.phone"
    />

    <!-- 关于我们弹层 -->
    <AboutDialog ref="aboutDialogRef" />

    <!-- 联系客服弹窗（微信内直接跳转企业微信客服） -->
    <ContactServiceDialog ref="contactServiceRef" />
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import { post, clearAuthStorage, getRefreshToken } from '@promo/shared/utils/request'
import { clearOrderContacts } from '../composables/useOrderContacts'
import { resetPriceVisibility } from '../composables/usePriceVisibility'
import { resetSubmissionSummary } from '../composables/useSubmissionSummary'
import { resetNotificationState } from '../composables/useNotifications'
import UserHeader from './profile/components/UserHeader.vue'
import PaymentInfoDialog from './profile/components/PaymentInfoDialog.vue'
import PasswordDialog from './profile/components/PasswordDialog.vue'
import AboutDialog from './profile/components/AboutDialog.vue'
import ContactServiceDialog from './profile/components/ContactServiceDialog.vue'
import { useUserInfo } from './profile/composables/useUserInfo'
import { usePublisherWorkbench } from './publisher/composables/usePublisherWorkbench'

// 路由实例
const router = useRouter()

// 用户信息
const { userInfo, loadUserInfo } = useUserInfo()

// 放单资格状态：「我的」页入口文案与「我要放单」页共用同一份三态口径
const { status: publisherStatus, loadStatus: loadPublisherStatus } = usePublisherWorkbench()

const publisherEntryTitle = computed(() => {
  if (publisherStatus.value === 'active') return '放单工作台'
  if (publisherStatus.value === 'disabled') return '放单资格已停用'
  return '我要放单'
})

// 下拉刷新状态
const refreshing = ref(false)

// 弹窗引用
const paymentDialogRef = ref<{ open: () => void } | null>(null)
const passwordDialogRef = ref<{ open: () => void } | null>(null)
const aboutDialogRef = ref<{ open: () => void } | null>(null)
const contactServiceRef = ref<{ open: () => void } | null>(null)

onMounted(() => {
  loadUserInfo()
  void loadPublisherStatus()
})

// 下拉刷新：重新拉取用户信息，失败时保留已展示的数据
const onRefresh = async () => {
  const [success] = await Promise.all([loadUserInfo(), loadPublisherStatus()])
  if (!success) {
    showToast('刷新失败，请稍后重试')
  }
  refreshing.value = false
}

// 收款信息：在「我的」页直接打开弹层，不再跳转二级页面
const openPaymentInfo = () => {
  paymentDialogRef.value?.open()
}

// 我要放单：进入三态入口页；已开通时由该页签发一次性票据进入放单工作台
const handlePublisherEntry = () => {
  router.push('/publisher')
}

// 修改密码
const handleChangePassword = () => {
  passwordDialogRef.value?.open()
}

// 关于我们：在底部弹层中展示版本与简介
const handleAbout = () => {
  aboutDialogRef.value?.open()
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
