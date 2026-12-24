<template>
  <!-- 设置密码弹层：与收款信息、关于我们共用同一个底部弹层 -->
  <BottomSheet
    :show="visible"
    title="设置登录密码"
    @update:show="handleSheetShow"
  >
    <div class="password-form">
      <van-cell-group inset>
        <van-cell
          title="当前手机号"
          :value="phone"
        />
        <van-field
          v-model="passwordForm.code"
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
              :disabled="smsCooldown > 0"
              :text="smsCooldown > 0 ? `${smsCooldown}s` : '获取验证码'"
              style="min-width: 90px;"
              @click="handleSendPasswordSms"
            />
          </template>
        </van-field>
        <van-field
          v-model="passwordForm.password"
          type="password"
          label="新密码"
          placeholder="请设置6位以上密码"
          clearable
        />
        <van-field
          v-model="passwordForm.confirmPassword"
          type="password"
          label="确认密码"
          placeholder="请再次输入密码"
          clearable
        />
      </van-cell-group>
    </div>

    <template #footer>
      <van-button
        type="primary"
        block
        @click="handleSetPassword"
      >
        确认设置
      </van-button>
      <button
        type="button"
        class="sheet-text-action"
        @click="visible = false"
      >
        稍后设置
      </button>
    </template>
  </BottomSheet>
</template>

<script setup lang="ts">
import { reactive, ref, onBeforeUnmount } from 'vue'
import { showToast } from 'vant'
import { post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { PHONE_PATTERN } from '@promo/shared/utils/constants'
import BottomSheet from '../../../components/BottomSheet.vue'

const props = defineProps<{
  phone: string
}>()

// 弹窗可见性
const visible = ref(false)

// 设置密码表单
const passwordForm = reactive({
  code: '',
  password: '',
  confirmPassword: ''
})

// 短信验证码倒计时
const smsCooldown = ref(0)
let smsTimer: ReturnType<typeof setInterval> | null = null

// 打开弹窗并重置表单
const open = () => {
  passwordForm.code = ''
  passwordForm.password = ''
  passwordForm.confirmPassword = ''
  visible.value = true
}

// 底部弹层关闭（X / 遮罩 / 下滑）：表单未提交内容直接丢弃，与旧弹窗行为一致
const handleSheetShow = (next: boolean) => {
  visible.value = next
}

// 发送验证码（用于设置密码）
const handleSendPasswordSms = async () => {
  if (!props.phone) return showToast('获取手机号失败')
  if (!PHONE_PATTERN.test(props.phone)) return showToast('手机号格式不正确')

  try {
    await post('/users/sms/send', { phone: props.phone, scene: 'user-password' })
    showToast('验证码已发送')
    smsCooldown.value = 60
    smsTimer = setInterval(() => {
      smsCooldown.value--
      if (smsCooldown.value <= 0 && smsTimer) { clearInterval(smsTimer); smsTimer = null }
    }, 1000)
  } catch (e) {
    showToast(getErrorMessage(e, '发送失败'))
  }
}

// 设置密码
const handleSetPassword = async () => {
  if (!passwordForm.code) return showToast('请输入验证码')
  if (!passwordForm.password) return showToast('请输入新密码')
  if (passwordForm.password.length < 6) return showToast('密码长度至少6位')
  if (passwordForm.password !== passwordForm.confirmPassword) return showToast('两次输入的密码不一致')

  try {
    await post('/users/password/set', {
      phone: props.phone,
      code: passwordForm.code,
      password: passwordForm.password
    })
    showToast('密码设置成功')
    visible.value = false
  } catch (e) {
    showToast(getErrorMessage(e, '设置失败'))
  }
}

defineExpose({ open })

// 卸载时清理倒计时定时器，避免内存泄漏
onBeforeUnmount(() => {
  if (smsTimer) {
    clearInterval(smsTimer)
    smsTimer = null
  }
})
</script>

<style scoped lang="scss">
.password-form {
  padding: 16px 0 4px;
}

.sheet-text-action {
  min-height: 44px;
  border: none;
  background: transparent;
  font-size: 13px;
  color: var(--text-2);
  cursor: pointer;
}
</style>
