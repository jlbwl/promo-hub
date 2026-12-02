<template>
  <div class="employee-login-page">
    <div class="login-container">
      <div class="logo-section">
        <div class="logo">
          <van-icon
            name="user-o"
            size="48"
            color="#8A5222"
          />
        </div>
        <h1 class="title">
          员工登录
        </h1>
        <p class="subtitle">
          首次使用请填写主账户提供的授权码
        </p>
      </div>

      <van-tabs
        v-model:active="activeTab"
        animated
        shrink
      >
        <!-- 授权码登录：一次性授权，成功后绑定本设备 -->
        <van-tab
          title="授权码登录"
          name="authorize"
        >
          <van-form @submit="handleAuthorize">
            <van-cell-group inset class="form-group">
              <van-field
                v-model="authorizeForm.code"
                label="授权码"
                placeholder="请输入或粘贴授权码"
                clearable
                :rules="[{ required: true, message: '请输入授权码' }]"
              />
            </van-cell-group>

            <div class="btn-area">
              <van-button
                type="primary"
                block
                native-type="submit"
                :loading="loading"
              >
                授权并登录
              </van-button>
            </div>
          </van-form>

          <div class="tips">
            <p>授权码由主账户在「员工管理」中生成，仅可使用一次</p>
            <p>授权成功后本设备完成绑定，换设备需重新授权</p>
          </div>
        </van-tab>

        <!-- 本设备密码登录：仅限已完成授权的设备 -->
        <van-tab
          title="本设备登录"
          name="password"
        >
          <van-form @submit="handlePasswordLogin">
            <van-cell-group inset class="form-group">
              <van-field
                v-model="passwordForm.phone"
                type="tel"
                label="手机号"
                placeholder="请输入手机号"
                maxlength="11"
                :rules="[{ required: true, message: '请输入手机号' }, { pattern: PHONE_PATTERN, message: '手机号格式不正确' }]"
              />
              <van-field
                v-model="passwordForm.password"
                type="password"
                label="密码"
                placeholder="请输入密码"
                :rules="[{ required: true, message: '请输入密码' }, { pattern: /.{6,}/, message: '密码至少6位' }]"
              />
            </van-cell-group>

            <div class="btn-area">
              <van-button
                type="primary"
                block
                native-type="submit"
                :loading="loading"
              >
                登录
              </van-button>
            </div>
          </van-form>

          <div class="tips">
            <p>仅限已授权的设备使用</p>
            <p>提示「该设备未授权」时，请改用授权码登录</p>
          </div>
        </van-tab>
      </van-tabs>
    </div>

    <!-- 返回主登录入口 -->
    <div
      class="back-link"
      @click="goBack"
    >
      返回普通登录
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { showToast } from 'vant'
import { post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { PHONE_PATTERN } from '@promo/shared/utils/constants'
import type { Employee, User } from '@promo/shared/types'

/**
 * 员工授权/登录接口返回数据
 */
interface EmployeeLoginResult {
  token: string
  refreshToken?: string
  user: User
  employee: Employee
}

const router = useRouter()
const route = useRoute()

/**
 * 读取授权码：兼容 query 数组与首尾空白。
 * Vue Router 已对 query 做过一次解码，这里不再二次 decode，避免含 % 的码被破坏。
 */
function readAuthorizationCode(): string {
  const raw = route.query.code
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' ? value.trim() : ''
}

const initialCode = readAuthorizationCode()

// 授权码读取后立即从地址栏移除，避免一次性凭据留在浏览器历史/截图里
onMounted(() => {
  if (!initialCode) return
  const rest = { ...route.query }
  delete rest.code
  void router.replace({ path: route.path, query: rest })
})

const loading = ref(false)
// 带授权码链接、或本设备尚未授权时，默认展示授权码页
const activeTab = ref(
  initialCode || localStorage.getItem('employee_bound') !== '1' ? 'authorize' : 'password'
)

const authorizeForm = reactive({
  code: initialCode,
})

const passwordForm = reactive({
  phone: '',
  password: '',
})

/**
 * 设备标识：首次访问生成并持久化，用于设备绑定校验。
 * 只存本地随机 ID，不采集硬件信息。
 */
function getDeviceId(): string {
  const key = 'employee_device_id'
  let deviceId = localStorage.getItem(key)
  if (!deviceId) {
    deviceId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
    localStorage.setItem(key, deviceId)
  }
  return deviceId
}

function getDeviceName(): string {
  const ua = navigator.userAgent || ''
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS 设备'
  if (/Android/i.test(ua)) return 'Android 设备'
  if (/Macintosh/i.test(ua)) return 'Mac 桌面端'
  if (/Windows/i.test(ua)) return 'Windows 桌面端'
  return '当前设备'
}

/** 登录成功：员工态与普通用户态互斥 */
function applyLoginResult(data: EmployeeLoginResult) {
  localStorage.removeItem('user_token')
  localStorage.removeItem('user_refresh_token')
  localStorage.setItem('employee_info', JSON.stringify(data.employee))
  localStorage.setItem('user_info', JSON.stringify(data.user))
  localStorage.setItem('employee_token', data.token)
  localStorage.setItem('login_type', 'employee')
  if (data.refreshToken) {
    localStorage.setItem('employee_refresh_token', data.refreshToken)
  }
  localStorage.setItem('employee_bound', '1')
}

function goAfterLogin() {
  showToast('登录成功')
  setTimeout(() => {
    router.replace((route.query.redirect as string) || '/home')
  }, 800)
}

const handleAuthorize = async () => {
  if (!authorizeForm.code.trim()) return showToast('请输入授权码')
  loading.value = true
  try {
    const res = await post<EmployeeLoginResult>('/employees/authorizations/exchange', {
      code: authorizeForm.code.trim(),
      deviceId: getDeviceId(),
      deviceName: getDeviceName(),
    })
    applyLoginResult(res.data)
    goAfterLogin()
  } catch (err) {
    showToast(getErrorMessage(err, '授权失败，请向主账户重新获取授权码'))
  } finally {
    loading.value = false
  }
}

const handlePasswordLogin = async () => {
  loading.value = true
  try {
    const res = await post<EmployeeLoginResult>('/employees/login', {
      phone: passwordForm.phone,
      password: passwordForm.password,
      deviceId: getDeviceId(),
      deviceName: getDeviceName(),
    })
    applyLoginResult(res.data)
    goAfterLogin()
  } catch (err) {
    showToast(getErrorMessage(err, '登录失败'))
  } finally {
    loading.value = false
  }
}

const goBack = () => {
  router.replace('/login')
}
</script>

<style scoped lang="scss">
.employee-login-page {
  min-height: 100vh;
  /* iOS Safari / 微信地址栏收缩时 vh 大于可视高度，用 dvh 兜底，避免底部内容被裁 */
  min-height: 100dvh;
  background: var(--paper);
  display: flex;
  flex-direction: column;
  padding: 60px 20px calc(40px + env(safe-area-inset-bottom));
}

.login-container {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 32px 20px;
  margin-bottom: 20px;
}

.logo-section {
  text-align: center;
  margin-bottom: 24px;
}

.logo {
  width: 88px;
  height: 88px;
  margin: 0 auto 16px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.title {
  font-size: 24px;
  font-weight: 650;
  color: var(--ink);
  margin: 0 0 8px;
}

.subtitle {
  font-size: 14px;
  color: var(--muted);
  margin: 0;
}

.form-group {
  margin-top: 16px;
}

.btn-area {
  margin-top: 24px;

  :deep(.van-button) {
    border-radius: 8px;
    height: 48px;
    font-size: 16px;
  }
}

.tips {
  text-align: center;
  margin-top: 20px;

  p {
    font-size: 12px;
    color: var(--muted);
    margin: 4px 0;
    line-height: 1.6;
  }
}

.back-link {
  text-align: center;
  color: var(--brand);
  font-size: 14px;
  padding: 16px;
}
</style>
