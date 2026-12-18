<template>
  <div class="settings-view">
    <el-card
      shadow="never"
      class="settings-card"
    >
      <template #header>
        <span>账户安全</span>
      </template>

      <el-form
        ref="securityFormRef"
        :model="securityForm"
        :rules="securityRules"
        :label-position="isMobile ? 'top' : 'right'"
        :label-width="isMobile ? undefined : '140px'"
        style="max-width: 600px;"
        @submit.prevent="handleSecuritySave"
      >
        <!-- 移动端：手机号收成一行只读小字，不再占用一整行表单 -->
        <p
          v-if="isMobile"
          class="phone-hint"
        >
          当前手机号 {{ currentPhone || '—' }}
        </p>
        <template v-else>
          <el-form-item label="当前手机号">
            <span>{{ currentPhone }}</span>
          </el-form-item>

          <el-divider />
        </template>

        <el-form-item
          label="验证码"
          prop="phoneCode"
        >
          <el-input
            v-model="securityForm.phoneCode"
            class="code-input"
            placeholder="请输入验证码"
            maxlength="6"
            @keyup.enter="handleSecuritySave"
          >
            <template #append>
              <el-button
                :disabled="phoneCooldown > 0"
                @click="handleSendPhoneCode"
              >
                {{ phoneCooldown > 0 ? `${phoneCooldown}s` : '获取验证码' }}
              </el-button>
            </template>
          </el-input>
        </el-form-item>

        <el-form-item
          label="新密码"
          prop="newPassword"
        >
          <el-input
            v-model="securityForm.newPassword"
            type="password"
            placeholder="请输入新密码（6-20位）"
            show-password
            clearable
            @keyup.enter="handleSecuritySave"
          />
        </el-form-item>

        <el-form-item
          label="确认新密码"
          prop="confirmPassword"
        >
          <el-input
            v-model="securityForm.confirmPassword"
            type="password"
            placeholder="请再次输入新密码"
            show-password
            clearable
            @keyup.enter="handleSecuritySave"
          />
        </el-form-item>

        <el-form-item class="form-actions">
          <el-button
            type="primary"
            class="submit-btn"
            :loading="securitySaving"
            @click="handleSecuritySave"
          >
            修改密码
          </el-button>
          <el-button
            class="reset-btn"
            @click="handleSecurityReset"
          >
            重置
          </el-button>
        </el-form-item>
      </el-form>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, type FormInstance, type FormItemRule, type FormRules } from 'element-plus'
import { post, clearAuthStorage } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { PHONE_PATTERN } from '@promo/shared/utils/constants'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'

const router = useRouter()
const { isMobile } = useIsMobile()
const securityFormRef = ref<FormInstance>()
const securitySaving = ref(false)

// 当前登录的手机号
const currentPhone = ref('')

// 账户安全表单
const securityForm = reactive({
  phoneCode: '',
  oldPassword: '',
  newPassword: '',
  confirmPassword: ''
})

// 账户安全表单校验规则
const validateConfirmPassword = (_rule: FormItemRule, value: string, callback: (error?: string | Error) => void) => {
  if (value !== securityForm.newPassword) {
    callback(new Error('两次输入的密码不一致'))
  } else {
    callback()
  }
}

const securityRules: FormRules = {
  phoneCode: [
    { required: true, message: '请输入验证码', trigger: 'blur' },
    { len: 6, message: '验证码为6位数字', trigger: 'blur' }
  ],
  oldPassword: [
    // 旧密码已改为可选（优先使用验证码模式）
  ],
  newPassword: [
    { required: true, message: '请输入新密码', trigger: 'blur' },
    { min: 6, max: 20, message: '密码长度为6-20位', trigger: 'blur' }
  ],
  confirmPassword: [
    { required: true, message: '请再次输入新密码', trigger: 'blur' },
    { validator: validateConfirmPassword, trigger: 'blur' }
  ]
}

const phoneCooldown = ref(0)
let phoneTimer: ReturnType<typeof setInterval> | null = null

const handleSendPhoneCode = async () => {
  // 倒计时期间或请求未返回时重复点击会叠加 interval
  if (phoneCooldown.value > 0 || phoneTimer) return
  if (!currentPhone.value) return ElMessage.warning('获取当前手机号失败')
  if (!PHONE_PATTERN.test(currentPhone.value)) return ElMessage.warning('当前手机号格式不正确')

  try {
    await post('/admin/sms/send', { phone: currentPhone.value, scene: 'admin-password' })
    ElMessage.success('验证码已发送')
    phoneCooldown.value = 60
    phoneTimer = setInterval(() => {
      phoneCooldown.value--
      if (phoneCooldown.value <= 0 && phoneTimer) {
        clearInterval(phoneTimer)
        phoneTimer = null
      }
    }, 1000)
  } catch (e) {
    ElMessage.error(getErrorMessage(e, '发送失败'))
  }
}

// 页面卸载时清理倒计时定时器
onUnmounted(() => {
  if (phoneTimer) {
    clearInterval(phoneTimer)
    phoneTimer = null
  }
})

const handleSecuritySave = async () => {
  if (!securityFormRef.value) return

  await securityFormRef.value.validate(async (valid) => {
    if (!valid) return

    securitySaving.value = true
    try {
      await post('/admin/password/update', {
        phone: currentPhone.value,
        code: securityForm.phoneCode,
        oldPassword: securityForm.oldPassword,
        newPassword: securityForm.newPassword
      })
      ElMessage.success('密码修改成功，请重新登录')
      handleSecurityReset()
      const refreshToken = localStorage.getItem('admin_refresh_token')
      try {
        await post('/auth/logout', refreshToken ? { refreshToken } : {})
      } catch {
        // 吊销失败不阻塞退出
      }
      clearAuthStorage()
      setTimeout(() => {
        // 路由 base 为 /admin/，必须走 router 跳转，不能硬编码 /login
        router.push('/login')
      }, 1500)
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '修改失败'))
    } finally {
      securitySaving.value = false
    }
  })
}

const handleSecurityReset = () => {
  if (!securityFormRef.value) return
  securityFormRef.value.resetFields()
}

onMounted(() => {
  const adminInfo = localStorage.getItem('admin_info')
  if (adminInfo) {
    try {
      const info = JSON.parse(adminInfo)
      currentPhone.value = info.phone || ''
    } catch {
    }
  }
})
</script>

<style lang="scss" scoped>
.settings-view {
  max-width: 800px;
}

.code-input {
  width: 200px;
}

@media (max-width: 768px) {
  .settings-view {
    max-width: 100%;

    :deep(.el-card) {
      margin-bottom: 12px;
    }

    :deep(.el-card__body) {
      padding: 12px;
      // iPhone 底部横条不遮挡操作按钮
      padding-bottom: calc(24px + env(safe-area-inset-bottom, 0px));
    }

    :deep(.el-card__header) {
      padding: 16px 12px;
    }

    :deep(.el-form) {
      max-width: 100%;
    }

    // 上标签下输入框：标签 13px，与输入框间距 8px
    :deep(.el-form-item) {
      display: block;
      margin-bottom: 16px;
      // 软键盘弹出时滚动留白，输入框不被遮挡
      scroll-margin-bottom: 96px;
    }

    :deep(.el-form-item__label) {
      display: block;
      width: auto !important;
      height: auto;
      padding: 0 0 8px;
      font-size: 13px;
      line-height: 20px;
      text-align: left;
    }

    :deep(.el-form-item__content) {
      margin-left: 0 !important;
    }

    .phone-hint {
      margin: 0 0 12px;
      font-size: 12px;
      line-height: 18px;
      color: var(--el-text-color-secondary);
      word-break: break-all;
    }

    // 输入框统一 44px 高、占满整行
    :deep(.el-input),
    .code-input {
      width: 100%;
    }

    :deep(.el-input__wrapper) {
      min-height: 44px;
      padding-top: 0;
      padding-bottom: 0;
    }

    // 验证码：输入框撑满，按钮固定宽度不换行
    :deep(.el-input-group) {
      flex-wrap: nowrap;
    }

    :deep(.el-input-group__append) {
      flex: 0 0 auto;
      height: 44px;
      padding: 0 12px;
      white-space: nowrap;
    }

    :deep(.el-input-group__append .el-button) {
      height: 100%;
      margin: 0;
      padding: 0;
      border: 0;
      background: transparent;
    }

    .form-actions {
      margin-bottom: 0;

      :deep(.el-form-item__content) {
        display: block;
      }

      .submit-btn {
        width: 100%;
        height: 48px;
        font-size: 16px;
      }

      // 重置：按钮下方居中灰色文字链接
      .reset-btn {
        display: block;
        width: auto;
        height: auto;
        margin: 14px auto 0;
        padding: 0;
        border: 0;
        background: transparent;
        color: var(--el-text-color-secondary);
        font-size: 14px;
      }
    }

    :deep(.el-divider) {
      margin: 16px 0;
    }
  }
}
</style>
