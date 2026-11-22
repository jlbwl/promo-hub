<template>
  <div class="feedback-page">
    <van-nav-bar
      title="意见反馈"
      left-arrow
      @click-left="goBack"
    />

    <div class="feedback-body">
      <div class="feedback-intro">
        <p class="intro-title">
          征集团队使用建议
        </p>
        <p class="intro-text">
          使用中遇到的问题、希望改进的地方，或团队里好用的做法，都可以写在这里。
        </p>
      </div>

      <!-- 未登录不阻断提交，但提前说明无法关联团队，避免后台看到一堆无归属反馈 -->
      <div
        v-if="!loggedIn"
        class="guest-hint"
      >
        当前未登录，提交后无法自动关联团队
      </div>

      <div class="feedback-card">
        <van-field
          v-model="content"
          type="textarea"
          rows="6"
          maxlength="1000"
          show-word-limit
          placeholder="请写下你的建议（5~1000 字）"
          class="content-field"
        />
        <van-field
          v-model="contact"
          label="联系方式"
          maxlength="100"
          placeholder="选填，便于我们核实"
          class="contact-field"
        />
      </div>

      <van-button
        type="primary"
        block
        :loading="submitting"
        :disabled="!canSubmit"
        class="submit-btn"
        @click="handleSubmit"
      >
        提交
      </van-button>

      <p class="feedback-tip">
        提交后由后台统一查看，暂不支持在线对话。
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { showToast } from 'vant'
import { useLocalStorage, type StoredUserInfo } from '../composables/useLocalStorage'

/**
 * 意见反馈：/feedback
 *
 * 从首页轮播「意见反馈」进入，免登录；登录用户的昵称、手机号与团队名
 * 由服务端按 Token 回查 users / employees 做快照，前端只负责预填联系方式。
 */
const router = useRouter()

const loggedIn = Boolean(localStorage.getItem('user_token') || localStorage.getItem('employee_token'))
const storedUser = useLocalStorage<StoredUserInfo>('user_info', {}).get()

const content = ref('')
const contact = ref(storedUser.phone || '')
const submitting = ref(false)

const canSubmit = computed(() => content.value.trim().length >= 5 && !submitting.value)

const goBack = () => {
  if (window.history.length > 1) {
    router.back()
    return
  }
  router.replace({ name: 'Home' })
}

const handleSubmit = async () => {
  if (!canSubmit.value) return
  submitting.value = true
  try {
    await post('/feedback', {
      content: content.value.trim(),
      contact: contact.value.trim(),
      source: 'banner',
    })
    showToast('已收到，谢谢')
    goBack()
  } catch (error) {
    showToast(getErrorMessage(error, '提交失败，请稍后重试'))
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped lang="scss">
.feedback-page {
  min-height: 100vh;
  background: var(--surface-2);
}

.feedback-body {
  max-width: 720px;
  margin: 0 auto;
  padding: 16px 16px 40px;
}

.feedback-intro {
  margin-bottom: 12px;
  padding: 0 4px;
}

.intro-title {
  margin: 0 0 6px;
  font-size: 18px;
  line-height: 26px;
  font-weight: 600;
  color: var(--ink);
}

.intro-text {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--ink-2);
}

.guest-hint {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: 6px;
  background: #fff7e6;
  color: #ad6800;
  font-size: 12px;
  line-height: 18px;
}

.feedback-card {
  overflow: hidden;
  border-radius: 8px;
  background: var(--surface);
}

.content-field {
  padding-top: 12px;
}

.contact-field {
  border-top: 1px solid var(--line);
}

.submit-btn {
  margin-top: 16px;
}

.feedback-tip {
  margin: 12px 4px 0;
  color: var(--ink-3, #999);
  font-size: 12px;
  line-height: 18px;
  text-align: center;
}

@include desktop {
  .feedback-body {
    padding-top: 24px;
  }

  .feedback-card {
    border-radius: var(--r-md);
  }
}
</style>
