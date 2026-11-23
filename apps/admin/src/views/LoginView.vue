<template>
  <div class="login-container">
    <el-card
      class="login-card"
      shadow="always"
    >
      <template #header>
        <div class="login-header">
          <h2>管理后台登录</h2>
        </div>
      </template>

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
            label-width="0"
            size="large"
            @submit.prevent="handlePasswordLogin"
          >
            <el-form-item prop="phone">
              <el-input
                v-model="pwdForm.phone"
                placeholder="请输入手机号"
                prefix-icon="Phone"
                clearable
                @keyup.enter="handlePasswordLogin"
              />
            </el-form-item>
            <el-form-item prop="password">
              <el-input
                v-model="pwdForm.password"
                type="password"
                placeholder="请输入密码"
                prefix-icon="Lock"
                show-password
                @keyup.enter="handlePasswordLogin"
              />
            </el-form-item>
            <el-form-item>
              <el-button
                type="primary"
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
            label-width="0"
            size="large"
            @submit.prevent="handleSmsLogin"
          >
            <el-form-item prop="phone">
              <el-input
                v-model="smsForm.phone"
                placeholder="请输入手机号"
                prefix-icon="Phone"
                clearable
                maxlength="11"
                @keyup.enter="handleSmsLogin"
              />
            </el-form-item>
            <el-form-item prop="code">
              <el-input
                v-model="smsForm.code"
                placeholder="请输入验证码"
                prefix-icon="Lock"
                maxlength="6"
                @keyup.enter="handleSmsLogin"
              >
                <template #append>
                  <el-button
                    :disabled="smsCooldown > 0"
                    @click="handleSendSms"
                  >
                    {{ smsCooldown > 0 ? `${smsCooldown}s` : '获取验证码' }}
                  </el-button>
                </template>
              </el-input>
            </el-form-item>
            <el-form-item>
              <el-button
                type="primary"
                :loading="loading"
                class="login-btn"
                @click="handleSmsLogin"
              >
                {{ loading ? '登录中...' : '登 录' }}
              </el-button>
            </el-form-item>
          </el-form>
        </el-tab-pane>
      </el-tabs>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { onUnmounted, reactive, ref } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { PHONE_PATTERN } from '@promo/shared/utils/constants'

const router = useRouter()
const route = useRoute()

// 应用基路径（生产为 /admin/），用于识别历史 redirect 中残留的基路径
const APP_BASE = import.meta.env.BASE_URL.endsWith('/')
  ? import.meta.env.BASE_URL
  : `${import.meta.env.BASE_URL}/`
const BASE_WITHOUT_SLASH = APP_BASE.replace(/\/$/, '')

/**
 * 登录后跳转目标：只接受站内路径。
 * 历史链接可能把基路径写进 redirect（如 /admin/dashboard），
 * 这里统一剥掉基路径再交给 router，避免基路径被二次拼接成 /admin/admin/dashboard。
 */
const resolveRedirect = (raw: unknown): string => {
  const target = typeof raw === 'string' ? raw : ''
  if (!target.startsWith('/') || target.startsWith('//')) return '/dashboard'
  if (APP_BASE !== '/') {
    if (target === BASE_WITHOUT_SLASH) return '/dashboard'
    if (target.startsWith(APP_BASE)) {
      return target.slice(BASE_WITHOUT_SLASH.length) || '/dashboard'
    }
  }
  return target
}

const loginTab = ref('password')
const loading = ref(false)

const pwdFormRef = ref<FormInstance>()
const pwdForm = reactive({ phone: '', password: '' })
const pwdRules: FormRules = {
  phone: [
    { required: true, message: '请输入手机号', trigger: 'blur' },
    { pattern: PHONE_PATTERN, message: '请输入正确的手机号', trigger: 'blur' }
  ],
  password: [
    { required: true, message: '请输入密码', trigger: 'blur' },
    { min: 6, message: '密码长度不能少于6位', trigger: 'blur' }
  ]
}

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

// 管理员登录响应 data 结构
interface AdminLoginData {
  token: string
  refreshToken?: string
  admin: Record<string, unknown>
}

const handlePasswordLogin = async () => {
  if (!pwdFormRef.value) return

  await pwdFormRef.value.validate(async (valid) => {
    if (!valid) return

    loading.value = true
    try {
      const res = await post<AdminLoginData>('/admin/login', {
        phone: pwdForm.phone,
        password: pwdForm.password,
      })

      if (res.data && res.data.token) {
        // 仅写入管理端专属 key，避免同域其他端复用 admin token
        localStorage.setItem('admin_token', res.data.token)
        localStorage.setItem('admin_info', JSON.stringify(res.data.admin))
        if (res.data.refreshToken) {
          localStorage.setItem('admin_refresh_token', res.data.refreshToken)
        }
        ElMessage.success('登录成功')
        router.push(resolveRedirect(route.query.redirect))
      } else {
        // 接口成功但未返回 token：明确告知失败原因，避免“点了没反应”
        ElMessage.error('登录失败：未获取到登录凭证，请重试')
      }
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '登录失败，请重试'))
    } finally {
      loading.value = false
    }
  })
}

const handleSendSms = async () => {
  // 倒计时期间或请求未返回时重复点击，会叠加 interval 导致倒计时双倍递减
  if (smsCooldown.value > 0 || smsTimer) return
  if (!smsForm.phone) return ElMessage.warning('请输入手机号')
  if (!PHONE_PATTERN.test(smsForm.phone)) return ElMessage.warning('请输入正确的手机号')

  try {
    await post('/admin/sms/send', { phone: smsForm.phone })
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

// 页面卸载时清理倒计时，避免定时器在路由切换后继续运行
onUnmounted(() => {
  if (smsTimer) {
    clearInterval(smsTimer)
    smsTimer = null
  }
})

const handleSmsLogin = async () => {
  if (!smsFormRef.value) return

  await smsFormRef.value.validate(async (valid) => {
    if (!valid) return

    loading.value = true
    try {
      const res = await post<AdminLoginData>('/admin/sms/login', {
        phone: smsForm.phone,
        code: smsForm.code,
      })

      if (res.data && res.data.token) {
        // 仅写入管理端专属 key，避免同域其他端复用 admin token
        localStorage.setItem('admin_token', res.data.token)
        localStorage.setItem('admin_info', JSON.stringify(res.data.admin))
        if (res.data.refreshToken) {
          localStorage.setItem('admin_refresh_token', res.data.refreshToken)
        }
        ElMessage.success('登录成功')
        router.push(resolveRedirect(route.query.redirect))
      }
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '登录失败'))
    } finally {
      loading.value = false
    }
  })
}
</script>

<style lang="scss" scoped>
.login-container {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  padding: 20px;

  .login-card {
    width: 100%;
    max-width: 420px;
    border-radius: 8px;

    .login-header {
      text-align: center;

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

@media (max-width: 768px) {
  .login-container {
    height: auto;
    min-height: 100dvh;
    overflow-y: auto;
    align-items: flex-start;
    padding: calc(32px + var(--admin-safe-top)) 15px calc(20px + var(--admin-safe-bottom));
  }

  .login-card {
    border-radius: 10px;

    :deep(.el-card__body) {
      padding: 16px;
    }

    :deep(.el-input__wrapper) {
      min-height: 48px;
    }

    :deep(.el-input__inner) {
      font-size: 16px;
    }

    .login-btn {
      min-height: 48px;
      font-size: 16px;
    }

    .login-header {
      h2 {
        font-size: 20px;
      }
    }
  }

  .login-tabs {
    :deep(.el-tabs__item) {
      min-height: 48px;
      font-size: 14px;
    }

    :deep(.el-form-item) {
      margin-bottom: 18px;
    }
  }
}
</style>
