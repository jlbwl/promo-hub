<template>
  <div class="referral-landing">
    <div class="referral-card">
      <div class="referral-badge">
        <van-icon
          name="gift-o"
          size="34"
        />
      </div>
      <h2 class="referral-title">
        好友邀请你加入
      </h2>
      <p class="referral-desc">
        登录后即可浏览产品与团队权益
      </p>
      <p
        v-if="status === 'invalid'"
        class="referral-tip"
      >
        邀请链接已失效，将继续前往登录
      </p>
      <p
        v-else
        class="referral-tip"
      >
        邀请信息校验中…
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { post } from '@promo/shared/utils/request'
import {
  clearStoredReferralInvite,
  normalizeInviteCodeInput,
  saveStoredReferralInvite,
} from '@/utils/referralInvite'

const status = ref<'loading' | 'invalid'>('loading')

const route = useRoute()
const router = useRouter()

interface TouchResult {
  valid: boolean
  touchId?: string
  expiresAt?: string
}

const goLogin = (inviteCode?: string) => {
  router.replace({
    path: '/login',
    query: inviteCode ? { invite: inviteCode } : undefined,
  })
}

onMounted(async () => {
  // 老账号不参与绑定，落地页只负责把访客送到登录页
  if (localStorage.getItem('user_token') || localStorage.getItem('employee_token')) {
    clearStoredReferralInvite()
    router.replace('/home')
    return
  }

  const code = normalizeInviteCodeInput(String(route.params.code ?? ''))
  if (!code) {
    status.value = 'invalid'
    goLogin()
    return
  }

  try {
    const res = await post<TouchResult>('/referral/touch', {
      code,
      channel: typeof route.query.channel === 'string' ? route.query.channel : 'link',
    })
    const payload = res.data
    if (payload?.valid && payload.touchId) {
      saveStoredReferralInvite({
        code,
        touchId: payload.touchId,
        expiresAt: payload.expiresAt || '',
      })
      goLogin(code)
      return
    }
  } catch {
    // 归因失败不阻断登录；不带 touch 继续，避免伪造 30 天窗口
  }

  status.value = 'invalid'
  clearStoredReferralInvite()
  goLogin()
})
</script>

<style scoped lang="scss">
.referral-landing {
  min-height: 100vh;
  min-height: 100dvh;
  background: var(--paper);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.referral-card {
  width: 100%;
  max-width: 320px;
  padding: 40px 24px;
  border-radius: 20px;
  background: var(--surface, #fff);
  text-align: center;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.08);
}

.referral-badge {
  width: 64px;
  height: 64px;
  margin: 0 auto 18px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  background: var(--primary, #ee6f4b);
}

.referral-title {
  margin: 0 0 10px;
  font-size: 20px;
  color: var(--text, #222);
}

.referral-desc,
.referral-tip {
  margin: 0;
  font-size: 14px;
  color: var(--muted, #888);
}

.referral-tip {
  margin-top: 14px;
}
</style>