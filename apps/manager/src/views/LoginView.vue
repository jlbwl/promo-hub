<template>
  <div
    class="login-page"
    :style="{ '--keyboard-inset': `${keyboardInset}px` }"
  >
    <div class="login-container">
      <div class="login-header">
        <h2>渠道经理后台</h2>
        <p>渠道经理管理系统</p>
      </div>

      <el-tabs
        v-model="loginTab"
        class="login-tabs"
      >
        <!-- 密码登录 -->
        <el-tab-pane
          label="密码登录"
          name="password"
        >
          <el-form
            ref="pwdFormRef"
            :model="pwdForm"
            :rules="pwdRules"
            class="login-form"
            @keyup.enter="handlePasswordLogin"
          >
            <el-form-item prop="phone">
              <el-input
                v-model="pwdForm.phone"
                placeholder="请输入手机号"
                prefix-icon="Phone"
                size="large"
                maxlength="11"
              />
            </el-form-item>
            <el-form-item prop="password">
              <el-input
                v-model="pwdForm.password"
                type="password"
                placeholder="请输入密码"
                prefix-icon="Lock"
                size="large"
                show-password
              />
            </el-form-item>
            <el-form-item>
              <el-button
                type="primary"
                size="large"
                :loading="loading"
                class="login-btn"
                @click="handlePasswordLogin"
              >
                {{ loading ? '登录中...' : '登 录' }}
              </el-button>
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <!-- 短信登录 -->
        <el-tab-pane
          label="短信登录"
          name="sms"
        >
          <el-form
            ref="smsFormRef"
            :model="smsForm"
            :rules="smsRules"
            class="login-form"
            @keyup.enter="handleSmsLogin"
          >
            <el-form-item prop="phone">
              <el-input
                v-model="smsForm.phone"
                placeholder="请输入手机号"
                prefix-icon="Phone"
                size="large"
                maxlength="11"
              />
            </el-form-item>
            <el-form-item prop="code">
              <el-input
                v-model="smsForm.code"
                placeholder="请输入验证码"
                prefix-icon="Lock"
                size="large"
                maxlength="6"
              >
                <template
                  v-if="!isMobile"
                  #append
                >
                  <el-button
                    :disabled="smsCooldown > 0"
                    @click="handleSendSms"
                  >
                    {{ smsCooldown > 0 ? `${smsCooldown}s` : '获取验证码' }}
                  </el-button>
                </template>
              </el-input>
              <!-- 窄屏：验证码按钮不再挤在输入框右侧，改为独立一行 -->
              <el-button
                v-if="isMobile"
                class="sms-code-btn"
                :disabled="smsCooldown > 0"
                @click="handleSendSms"
              >
                {{ smsCooldown > 0 ? `${smsCooldown}s 后可重发` : '获取验证码' }}
              </el-button>
            </el-form-item>
            <el-form-item>
              <el-button
                type="primary"
                size="large"
                :loading="loading"
                class="login-btn"
                @click="handleSmsLogin"
              >
                {{ loading ? '登录中...' : '登 录' }}
              </el-button>
            </el-form-item>
          </el-form>
          <p class="sms-tip">
            仅审核通过的渠道经理可短信登录。
            <el-link
              type="primary"
              :underline="false"
              @click="goJoinStatus"
            >
              入驻进度查询
            </el-link>
          </p>
        </el-tab-pane>
      </el-tabs>
    </div>

    <!-- ICP 备案信息：未登录也可见 -->
    <IcpFooter
      :icp-number="icpNumber"
      class="login-icp"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted, onBeforeUnmount } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { DEFAULT_ICP_NUMBER, PHONE_PATTERN } from '@promo/shared/utils/constants'
import { resolveAppRedirect } from '@promo/shared/utils/navigation'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import type { Manager } from '@promo/shared/types'
import IcpFooter from '@promo/shared/components/IcpFooter.vue'
import { PUBLISHER_LANDING_PATH } from '../composables/publisherSession'

const router = useRouter()
const route = useRoute()
const { isMobile } = useIsMobile()

// 软键盘弹起时可视视口变矮：把差值垫到页面底部，让「登录」按钮不被键盘盖住
const keyboardInset = ref(0)

const syncKeyboardInset = (): void => {
  const viewport = window.visualViewport
  if (!viewport) return
  const covered = window.innerHeight - viewport.height - viewport.offsetTop
  keyboardInset.value = covered > 80 ? Math.round(covered) : 0
}

// ICP 备案号：环境变量未配置时使用三端统一兜底值
const icpNumber = import.meta.env.VITE_ICP_NUMBER || DEFAULT_ICP_NUMBER

// 经理登录接口响应数据结构
interface ManagerLoginData {
  manager?: Manager
  token?: string
  refreshToken?: string
}

if (route.query.expired === '1') {
  ElMessage.warning('账号已被删除或禁用，请重新登录')
}

const loginTab = ref('password')
const loading = ref(false)

// 密码登录
const pwdFormRef = ref<FormInstance>()
const pwdForm = reactive({ phone: '', password: '' })

// 本地预览调试账号：需同时满足 dev 构建与显式开启 VITE_DEV_PREVIEW=1；
// 生产构建中 import.meta.env.DEV 被静态替换为 false，整段分支连同账号字面量一起被剔除
if (import.meta.env.DEV && import.meta.env.VITE_DEV_PREVIEW === '1') {
  pwdForm.phone = '13800138000'
  pwdForm.password = 'manager123'
}

const pwdRules: FormRules = {
  phone: [
    { required: true, message: '请输入手机号', trigger: 'blur' },
    { pattern: PHONE_PATTERN, message: '请输入正确的手机号', trigger: 'blur' }
  ],
  password: [
    { required: true, message: '请输入密码', trigger: 'blur' },
    { min: 6, max: 20, message: '密码长度在 6 到 20 个字符', trigger: 'blur' }
  ]
}

// 短信登录
const smsFormRef = ref<FormInstance>()
const smsForm = reactive({ phone: '', code: '' })
const smsRules: FormRules = {
  phone: [
    { required: true, message: '请输入手机号', trigger: 'blur' },
    { pattern: PHONE_PATTERN, message: '请输入正确的手机号', trigger: 'blur' }
  ],
  code: [
    { required: true, message: '请输入验证码', trigger: 'blur' },
    { len: 6, message: '验证码为6位数字', trigger: 'blur' }
  ]
}

const smsCooldown = ref(0)
let smsTimer: ReturnType<typeof setInterval> | null = null

const saveLoginState = (data?: ManagerLoginData) => {
  if (!data?.token) return false
  if (data.manager) {
    localStorage.setItem('manager_info', JSON.stringify(data.manager))
  }
  localStorage.setItem('manager_token', data.token)
  if (data.refreshToken) {
    localStorage.setItem('manager_refresh_token', data.refreshToken)
  }
  return true
}

/**
 * 一次性票据换取经理登录态。
 * 两个来源共用同一换取接口：
 * - 管理后台代维护（`?impersonate=`）；
 * - 用户端「我要放单」进入工作台（`?publisherTicket=`）。
 * 票据用后失效，换取成功后清掉 URL 中的票据参数，避免被复制或留在历史记录。
 */
const consumeLoginTicket = async (ticket: string, source: 'impersonate' | 'publisher') => {
  loading.value = true
  try {
    const res = await post<ManagerLoginData>('/managers/impersonate/exchange', { ticket })
    if (!saveLoginState(res.data)) {
      ElMessage.error(
        source === 'publisher'
          ? '进入放单工作台失败：未获取到登录凭证，请从用户端重新进入'
          : '代维护登录失败：未获取到登录凭证，请重新从管理后台进入'
      )
      await router.replace({ path: '/login' })
      return
    }
    // 团队放单没有仪表盘权限，落地页直接进产品管理（路由守卫也会兜底）
    const fallback = res.data?.manager?.accountType === 'publisher' ? PUBLISHER_LANDING_PATH : '/dashboard'
    ElMessage.success(source === 'publisher' ? '已进入放单工作台' : '已进入渠道经理后台（代维护）')
    await router.replace(resolveAppRedirect(route.query.redirect, fallback, import.meta.env.BASE_URL))
  } catch (error) {
    ElMessage.error(
      getErrorMessage(
        error,
        source === 'publisher'
          ? '进入放单工作台失败，请从用户端重新进入'
          : '代维护登录失败，请重新从管理后台进入'
      )
    )
    await router.replace({ path: '/login' })
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  const publisherTicket = route.query.publisherTicket
  const impersonateTicket = route.query.impersonate
  if (typeof publisherTicket === 'string' && publisherTicket) {
    void consumeLoginTicket(publisherTicket, 'publisher')
  } else if (typeof impersonateTicket === 'string' && impersonateTicket) {
    void consumeLoginTicket(impersonateTicket, 'impersonate')
  }

  syncKeyboardInset()
  window.addEventListener('resize', syncKeyboardInset)
  window.visualViewport?.addEventListener('resize', syncKeyboardInset)
  window.visualViewport?.addEventListener('scroll', syncKeyboardInset)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', syncKeyboardInset)
  window.visualViewport?.removeEventListener('resize', syncKeyboardInset)
  window.visualViewport?.removeEventListener('scroll', syncKeyboardInset)
})

const handlePasswordLogin = async () => {
  if (!pwdFormRef.value) return

  try {
    await pwdFormRef.value.validate()

    // 本地预览入口：需 dev 构建 + VITE_DEV_PREVIEW=1，内置调试账号直接进入，跳过后端登录校验
    if (
      import.meta.env.DEV &&
      import.meta.env.VITE_DEV_PREVIEW === '1' &&
      pwdForm.phone === '13800138000' &&
      pwdForm.password === 'manager123'
    ) {
      localStorage.setItem('manager_info', JSON.stringify({
        id: 'dev-preview-manager',
        name: '预览经理',
        phone: pwdForm.phone,
        role: 'manager',
      }))
      localStorage.setItem('manager_token', 'dev-preview-token')
      ElMessage.success('登录成功（本地预览）')
      const redirect = resolveAppRedirect(route.query.redirect, '/dashboard', import.meta.env.BASE_URL)
      router.push(redirect)
      return
    }

    loading.value = true

    const res = await post<ManagerLoginData>('/managers/login', {
      phone: pwdForm.phone,
      password: pwdForm.password,
    })

    if (res.code === 0) {
      // 没有真实 token 视为登录失败：写入伪 token 会让后续请求全部 401
      if (!res.data?.token) {
        ElMessage.error('登录失败：未获取到登录凭证，请重试')
        return
      }
      if (res.data.manager) {
        localStorage.setItem('manager_info', JSON.stringify(res.data.manager))
      }
      localStorage.setItem('manager_token', res.data.token)
      if (res.data.refreshToken) {
        localStorage.setItem('manager_refresh_token', res.data.refreshToken)
      }
      ElMessage.success('登录成功')
      // 团队放单没有仪表盘权限，登录后直接进产品管理
      const fallback = res.data.manager?.accountType === 'publisher' ? PUBLISHER_LANDING_PATH : '/dashboard'
      const redirect = resolveAppRedirect(route.query.redirect, fallback, import.meta.env.BASE_URL)
      router.push(redirect)
    }
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '登录失败，请检查手机号和密码'))
  } finally {
    loading.value = false
  }
}

const handleSendSms = async () => {
  if (!smsForm.phone) return ElMessage.warning('请输入手机号')
  if (!PHONE_PATTERN.test(smsForm.phone)) return ElMessage.warning('请输入正确的手机号')

  try {
    await post('/managers/sms/send', { phone: smsForm.phone, scene: 'manager-login' })
    ElMessage.success('验证码已发送')
    smsCooldown.value = 60
    smsTimer = setInterval(() => {
      smsCooldown.value--
      if (smsCooldown.value <= 0 && smsTimer) {
        clearInterval(smsTimer)
        smsTimer = null
      }
    }, 1000)
  } catch (e) {
    ElMessage.error(getErrorMessage(e, '发送失败'))
  }
}

const handleSmsLogin = async () => {
  if (!smsFormRef.value) return

  try {
    await smsFormRef.value.validate()
    loading.value = true

    const res = await post<ManagerLoginData>('/managers/sms/login', {
      phone: smsForm.phone,
      code: smsForm.code,
    })

    if (res.code === 0) {
      // 没有真实 token 视为登录失败：写入伪 token 会让后续请求全部 401
      if (!res.data?.token) {
        ElMessage.error('登录失败：未获取到登录凭证，请重试')
        return
      }
      if (res.data.manager) {
        localStorage.setItem('manager_info', JSON.stringify(res.data.manager))
      }
      localStorage.setItem('manager_token', res.data.token)
      if (res.data.refreshToken) {
        localStorage.setItem('manager_refresh_token', res.data.refreshToken)
      }
      ElMessage.success('登录成功')
      // 团队放单没有仪表盘权限，登录后直接进产品管理
      const fallback = res.data.manager?.accountType === 'publisher' ? PUBLISHER_LANDING_PATH : '/dashboard'
      const redirect = resolveAppRedirect(route.query.redirect, fallback, import.meta.env.BASE_URL)
      router.push(redirect)
    }
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '登录失败'))
  } finally {
    loading.value = false
  }
}

/** 未通过入驻审核的渠道经理从这里查看进度 */
const goJoinStatus = (): void => {
  void router.push('/join/status')
}
</script>

<style lang="scss" scoped>
.login-page {
  width: 100%;
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 16px 0 calc(16px + var(--keyboard-inset, 0px) + env(safe-area-inset-bottom));
  box-sizing: border-box;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
}

.sms-tip {
  margin: 4px 0 0;
  color: #909399;
  font-size: 12px;
  line-height: 18px;
  text-align: center;
}

.login-container {
  width: min(400px, calc(100% - 32px));
  margin: auto;
  padding: 40px;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);

  .login-header {
    text-align: center;
    margin-bottom: 30px;

    h2 {
      font-size: 24px;
      color: #303133;
      margin-bottom: 8px;
    }

    p {
      font-size: 14px;
      color: #909399;
    }
  }

  .login-form {
    .login-btn {
      width: 100%;
    }
  }

  .login-tabs {
    :deep(.el-tabs__header) {
      margin-bottom: 20px;
    }
    :deep(.el-tabs__nav) {
      width: 100%;
    }
    :deep(.el-tabs__item) {
      width: 50%;
      text-align: center;
      font-size: 15px;
    }
  }
}

/* 备案信息固定贴底，移动端不被软键盘与安全区遮挡 */
.login-icp {
  flex: none;
  width: 100%;
  margin-top: 16px;
}

@media (max-width: 768px) {
  .login-container {
    padding: 24px 20px;
  }

  /* 验证码按钮独占一行，避免把输入框挤到只剩一半 */
  .sms-code-btn {
    width: 100%;
    margin: 8px 0 0;
  }
}
</style>
