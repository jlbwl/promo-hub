<template>
  <div class="login-page">
    <!-- 顶部品牌区域 -->
    <div class="login-header">
      <div class="logo">
        <van-icon
          name="shop-o"
          size="38"
        />
      </div>
      <h2 class="app-name">
        产品展示系统
      </h2>
      <p class="app-desc">
        产品展示与管理平台
      </p>
    </div>

    <!-- 登录方式选择 -->
    <div class="login-form">
      <!-- 第一步：选择登录方式 -->
      <div
        v-if="currentStep === 'select'"
        class="login-options"
      >
        <div
          class="option-item"
          @click="selectLoginType('normal')"
        >
          <div class="option-icon">
            <van-icon
              name="user-o"
              size="32"
            />
          </div>
          <div class="option-content">
            <div class="option-title">
              普通登录
            </div>
            <div class="option-desc">
              使用手机号密码或验证码登录
            </div>
          </div>
          <van-icon name="arrow" />
        </div>

        <div
          class="option-item"
          @click="handleGuestLogin"
        >
          <div class="option-icon">
            <van-icon
              name="eye-o"
              size="32"
            />
          </div>
          <div class="option-content">
            <div class="option-title">
              访客模式
            </div>
            <div class="option-desc">
              无需注册，快速浏览产品
            </div>
          </div>
          <van-icon name="arrow" />
        </div>

        <div
          class="option-item"
          @click="goEmployeeLogin"
        >
          <div class="option-icon">
            <van-icon
              name="friends-o"
              size="32"
            />
          </div>
          <div class="option-content">
            <div class="option-title">
              员工专属登录
            </div>
            <div class="option-desc">
              企业员工专属登录入口
            </div>
          </div>
          <van-icon name="arrow" />
        </div>
      </div>

      <!-- 第二步：普通登录表单 -->
      <div
        v-else
        class="normal-login-form"
      >
        <div
          class="back-btn"
          @click="backToSelect"
        >
          <van-icon name="arrow-left" /> 返回
        </div>

        <van-tabs
          v-model:active="loginTab"
          animated
          shrink
        >
          <!-- Tab 1: 密码登录 -->
          <van-tab
            title="密码登录"
            name="password"
          >
            <van-cell-group
              inset
              style="margin-top: 16px;"
            >
              <van-field
                v-model="pwdForm.phone"
                type="tel"
                label="手机号"
                placeholder="请输入手机号"
                maxlength="11"
                clearable
              />
              <van-field
                v-model="pwdForm.password"
                :type="showPassword ? 'text' : 'password'"
                label="密码"
                placeholder="请输入密码"
                clearable
                :right-icon="showPassword ? 'eye-o' : 'closed-eye'"
                @click-right-icon="showPassword = !showPassword"
              />
            </van-cell-group>
            <div class="login-btn-wrap">
              <van-button
                type="primary"
                block
                round
                size="large"
                :loading="loading"
                loading-text="登录中..."
                @click="handlePasswordLogin"
              >
                登录
              </van-button>
            </div>
            <div class="login-footer">
              <span
                class="link-text"
                @click="goRegister"
              >没有账号？去注册</span>
            </div>
          </van-tab>

          <!-- Tab 2: 短信验证码登录 -->
          <van-tab
            title="短信登录"
            name="sms"
          >
            <van-cell-group
              inset
              style="margin-top: 16px;"
            >
              <van-field
                v-model="smsForm.phone"
                type="tel"
                label="手机号"
                placeholder="请输入手机号"
                maxlength="11"
                clearable
              />
              <van-field
                v-model="smsForm.code"
                type="digit"
                label="验证码"
                placeholder="请输入验证码"
                maxlength="6"
                clearable
              >
                <template #button>
                  <van-button
                    size="small"
                    type="primary"
                    :disabled="smsCooldown > 0 || sendingSms"
                    :text="smsCooldown > 0 ? `${smsCooldown}s` : '获取验证码'"
                    style="min-width: 90px;"
                    @click="handleSendSms"
                  />
                </template>
              </van-field>
              <van-field
                v-model="smsForm.teamName"
                label="团队名称"
                placeholder="选填，用于区分不同团队"
                maxlength="200"
                clearable
              />
            </van-cell-group>
            <div class="login-btn-wrap">
              <van-button
                type="primary"
                block
                round
                size="large"
                :loading="loading"
                loading-text="登录中..."
                @click="handleSmsLogin"
              >
                登录 / 注册
              </van-button>
            </div>
            <div class="sms-tip">
              未注册的手机号将自动创建账号
            </div>
          </van-tab>
        </van-tabs>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref, onUnmounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { showToast } from 'vant'
import { post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { loginWithIdentityFallback } from '@/composables/usePasswordLogin'
import type { Employee, User } from '@promo/shared/types'

const router = useRouter()
const route = useRoute()

const currentStep = ref<'select' | 'login'>('select')
const loginTab = ref('password')
const loading = ref(false)
const showPassword = ref(false)

// 选择登录方式
const selectLoginType = (type: string) => {
  if (type === 'normal') {
    currentStep.value = 'login'
  }
}

// 返回选择页面
const backToSelect = () => {
  currentStep.value = 'select'
}

// 密码登录
const pwdForm = reactive({ phone: '', password: '' })

// 短信登录
const smsForm = reactive({ phone: '', code: '', teamName: '' })
const smsCooldown = ref(0)
// 发送验证码请求进行中：防止连点重复发送
const sendingSms = ref(false)
let smsTimer: ReturnType<typeof setInterval> | null = null

onUnmounted(() => {
  if (smsTimer) clearInterval(smsTimer)
})

/**
 * 用户登录接口返回数据
 */
interface UserLoginResult {
  token: string
  refreshToken?: string
  user: User
}

/**
 * 员工登录接口返回数据
 */
interface EmployeeLoginResult {
  token: string
  refreshToken?: string
  user: User
  employee: Employee
}

// 登录后的回跳路径（守卫跳登录页时通过 query 携带；无则回首页）
const getRedirectTarget = () => (route.query.redirect as string) || '/home'

// 通用登录成功处理
const onLoginSuccess = (data: UserLoginResult) => {
  // 普通登录与员工登录互斥：清除员工态，避免请求层继续携带旧员工 token
  localStorage.removeItem('employee_token')
  localStorage.removeItem('employee_refresh_token')
  localStorage.removeItem('employee_info')
  localStorage.removeItem('login_type')
  localStorage.setItem('user_token', data.token)
  localStorage.setItem('user_info', JSON.stringify(data.user))
  if (data.refreshToken) {
    localStorage.setItem('user_refresh_token', data.refreshToken)
  }
  showToast('登录成功')
  router.replace(getRedirectTarget())
}

// 密码登录
const handlePasswordLogin = async () => {
  if (!pwdForm.phone) return showToast('请输入手机号')
  if (!/^1[3-9]\d{9}$/.test(pwdForm.phone)) return showToast('手机号格式不正确')
  if (!pwdForm.password) return showToast('请输入密码')

  loading.value = true
  try {
    await loginWithIdentityFallback<UserLoginResult, EmployeeLoginResult>({
      loginUser: async () => {
        const res = await post<UserLoginResult>('/users/login', { phone: pwdForm.phone, password: pwdForm.password })
        return res.data
      },
      loginEmployee: async () => {
        const res = await post<EmployeeLoginResult>('/employees/login', { phone: pwdForm.phone, password: pwdForm.password })
        return res.data
      },
      onUserLogin: onLoginSuccess,
      onEmployeeLogin: (data) => {
        // 员工登录与普通登录互斥：清除普通用户 token，使用 employee_token 承载员工身份
        // （request 层 user 作用域优先读 employee_token）
        localStorage.removeItem('user_token')
        localStorage.removeItem('user_refresh_token')
        localStorage.setItem('employee_info', JSON.stringify(data.employee))
        localStorage.setItem('user_info', JSON.stringify(data.user))
        localStorage.setItem('employee_token', data.token)
        localStorage.setItem('login_type', 'employee')
        if (data.refreshToken) {
          localStorage.setItem('employee_refresh_token', data.refreshToken)
        }

        showToast('员工登录成功')
        setTimeout(() => {
          router.replace(getRedirectTarget())
        }, 1000)
      },
      notify: showToast,
      onFailure: (error) => {
        showToast(getErrorMessage(error, '登录失败'))
      },
    })
  } finally {
    loading.value = false
  }
}

// 去注册 - 改为跳转短信登录
const goRegister = () => {
  loginTab.value = 'sms'
}

// 发送短信验证码
const handleSendSms = async () => {
  if (sendingSms.value) return
  if (!smsForm.phone) return showToast('请输入手机号')
  if (!/^1[3-9]\d{9}$/.test(smsForm.phone)) return showToast('手机号格式不正确')

  sendingSms.value = true
  try {
    await post('/users/sms/send', { phone: smsForm.phone })
    showToast('验证码已发送')
    smsCooldown.value = 60
    smsTimer = setInterval(() => {
      smsCooldown.value--
      if (smsCooldown.value <= 0 && smsTimer) { clearInterval(smsTimer); smsTimer = null }
    }, 1000)
  } catch (e) {
    showToast(getErrorMessage(e, '发送失败'))
  } finally {
    sendingSms.value = false
  }
}

// 短信验证码登录
const handleSmsLogin = async () => {
  if (!smsForm.phone) return showToast('请输入手机号')
  if (!/^1[3-9]\d{9}$/.test(smsForm.phone)) return showToast('手机号格式不正确')
  if (!smsForm.code) return showToast('请输入验证码')

  loading.value = true
  try {
    const res = await post<UserLoginResult>('/users/sms/login', { phone: smsForm.phone, code: smsForm.code, teamName: smsForm.teamName })
    onLoginSuccess(res.data)
  } catch (e) {
    showToast(getErrorMessage(e, '登录失败'))
  } finally {
    loading.value = false
  }
}

// 访客模式
const handleGuestLogin = () => {
  showToast('已进入访客模式')
  router.replace('/home')
}

// 员工登录入口（保留回跳参数，登录成功后可回到原目标页）
const goEmployeeLogin = () => {
  const redirect = route.query.redirect as string | undefined
  router.replace({ path: '/employee/login', query: redirect ? { redirect } : undefined })
}
</script>

<style scoped lang="scss">
.login-page {
  /* 浅底占位文字改用次级文字色，保证在暖米白纸底上清晰可读 */
  --van-field-placeholder-text-color: var(--muted);

  min-height: 100vh;
  /* iOS Safari / 微信地址栏收缩时 vh 大于可视高度，用 dvh 兜底，避免底部内容被裁 */
  min-height: 100dvh;
  background: var(--paper);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-bottom: calc(24px + env(safe-area-inset-bottom));
}

.login-header {
  width: 100%;
  padding: calc(52px + env(safe-area-inset-top)) 20px 26px;
  text-align: center;
  background: var(--mast);
  border-bottom: 1px solid var(--mast-bottom);
  position: relative;
  overflow: hidden;

  // 与首页主视觉、访客「我的」页一致的极淡斜纹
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

  .app-name {
    font-size: 22px;
    font-weight: 650;
    letter-spacing: 0.02em;
    color: var(--mast-ink);
    margin-bottom: 6px;
  }
  .app-desc {
    font-size: 12px;
    color: var(--mast-muted);
  }
}

.logo {
  width: 72px;
  height: 72px;
  margin: 0 auto 14px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 1px solid var(--mast-line);
  background: var(--mast-chip-bg);
  color: var(--brand);
}

.login-form {
  width: 100%;
  max-width: 400px;
  padding: 20px 20px 0;

  :deep(.van-tabs__nav) {
    background: transparent;
  }

  :deep(.van-tab) {
    color: var(--muted);
    font-size: 14px;
  }

  :deep(.van-tab--active) {
    color: var(--brand-deep);
    font-weight: 650;
  }

  :deep(.van-tabs__line) {
    background: var(--gold);
    border-radius: var(--r-full);
  }

  :deep(.van-cell-group--inset) {
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    overflow: hidden;
    margin: 0;
    box-shadow: var(--shadow-card);
  }

  // 浅底上的禁用态：保持可读，不与可用按钮糊成一片
  :deep(.van-button--disabled) {
    opacity: 1;
    background: var(--surface-2);
    border-color: var(--line);
    color: var(--muted);
  }
}

/* 登录选项样式 */
.login-options {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.option-item {
  display: flex;
  align-items: center;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  padding: 16px;
  cursor: pointer;
  box-shadow: var(--shadow-card);
  transition: background-color var(--duration) var(--ease), transform var(--duration) var(--ease);

  &:active {
    background: var(--surface-2);
    transform: scale(0.98);
  }

  // 右侧箭头
  :deep(.van-icon) {
    color: var(--faint);
  }
}

.option-icon {
  width: 52px;
  height: 52px;
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-right: 14px;
  flex-shrink: 0;

  :deep(.van-icon) {
    color: var(--brand);
  }
}

.option-content {
  flex: 1;
}

.option-title {
  font-size: 16px;
  font-weight: 650;
  color: var(--ink);
  margin-bottom: 4px;
}

.option-desc {
  font-size: 12px;
  color: var(--muted);
}

/* 返回按钮 */
.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--ink-2);
  font-size: 15px;
  padding: 4px 0 14px;
  cursor: pointer;

  &:active {
    opacity: 0.65;
  }
}

/* 普通登录表单样式 */
.normal-login-form {
  :deep(.van-tabs__nav) {
    background: transparent;
  }
}

.login-btn-wrap {
  margin-top: 22px;

  :deep(.van-button--large) {
    height: 46px;
    font-size: 15px;
    font-weight: 600;
  }
}

.login-footer {
  display: flex;
  justify-content: center;
  padding: 14px 0 0;

  .link-text {
    font-size: 13px;
    color: var(--brand);
    cursor: pointer;
    &:active { opacity: 0.65; }
  }
}

.sms-tip {
  text-align: center;
  font-size: 12px;
  color: var(--muted);
  margin-top: 10px;
}
</style>
