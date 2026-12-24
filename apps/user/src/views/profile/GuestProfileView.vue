<template>
  <div class="guest-profile">
    <!-- 未登录提示 -->
    <div class="guest-mast">
      <div class="avatar">
        <van-icon
          name="user-o"
          size="26"
        />
      </div>
      <h2 class="guest-title">
        未登录
      </h2>
      <p class="guest-desc">
        登录后可查看交单、结算与收款信息
      </p>
      <van-button
        class="login-btn"
        type="primary"
        block
        round
        size="large"
        @click="goLogin"
      >
        立即登录 / 注册
      </van-button>
      <p class="guest-tip">
        当前为访客模式，仅可浏览产品大厅
      </p>
    </div>

    <van-cell-group
      inset
      class="guest-group"
    >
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

    <!-- 关于我们 / 联系客服弹层（与已登录「我的」共用同一份实现） -->
    <AboutDialog ref="aboutDialogRef" />
    <ContactServiceDialog ref="contactServiceRef" />
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import AboutDialog from './components/AboutDialog.vue'
import ContactServiceDialog from './components/ContactServiceDialog.vue'

const router = useRouter()

// 弹层引用
const aboutDialogRef = ref<{ open: () => void } | null>(null)
const contactServiceRef = ref<{ open: () => void } | null>(null)

// 跳登录并带上回跳地址，登录成功后回到「我的」
const goLogin = () => {
  router.push({ name: 'Login', query: { redirect: '/profile' } })
}

// 关于我们（与已登录页面共用同一个弹层）
const handleAbout = () => {
  aboutDialogRef.value?.open()
}

// 联系客服：微信内直接进入企业微信客服，非微信展示客服二维码
const handleContactService = () => {
  contactServiceRef.value?.open()
}
</script>

<style scoped lang="scss">
.guest-profile {
  min-height: 100%;
  padding-bottom: calc(20px + env(safe-area-inset-bottom));
  background-color: var(--paper);
}

.guest-mast {
  padding: 30px 20px 22px;
  text-align: center;
  color: var(--mast-ink);
  background: var(--mast);
  border-bottom: 1px solid var(--mast-bottom);
  position: relative;
  overflow: hidden;

  // 与首页主视觉一致的极淡斜纹
  &::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: repeating-linear-gradient(96deg, var(--stripe) 0 1px, transparent 1px 7px);
  }

  > * {
    position: relative;
    z-index: 1;
  }
}

.avatar {
  width: 56px;
  height: 56px;
  margin: 0 auto 12px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 1px solid var(--mast-line);
  background: var(--mast-chip-bg);
  color: var(--brand);
}

.guest-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--mast-ink);
  letter-spacing: 0.02em;
}

.guest-desc {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--mast-muted);
}

.login-btn {
  margin-top: 18px;
  height: 44px;
  font-size: 14px;
  font-weight: 600;
}

.guest-tip {
  margin: 10px 0 0;
  font-size: 11px;
  color: var(--mast-muted);
}

.guest-group {
  margin: 10px 14px 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
  box-shadow: var(--shadow-card);

  :deep(.van-cell__left-icon) {
    color: var(--brand);
    font-size: 19px;
    margin-right: 8px;
  }

  :deep(.van-cell) {
    font-size: 13px;
    font-weight: 500;
  }
}

// 桌面 / 宽屏：访客「我的」收窄居中
@include desktop {
  .guest-mast {
    padding: 40px 24px 28px;
  }

  .guest-mast > * {
    max-width: 640px;
    margin-right: auto;
    margin-left: auto;
  }

  .guest-group {
    max-width: 640px;
    margin: 10px auto 0;
  }
}
</style>
