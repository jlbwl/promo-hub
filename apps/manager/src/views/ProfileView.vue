<template>
  <!-- 移动端：资料卡 + 功能卡片入口，修改密码表单收进弹窗 -->
  <div
    v-if="isMobile"
    class="profile-mobile"
  >
    <!-- 信息缺失时明确告知，不用假数据顶替 -->
    <el-alert
      v-if="infoMissing"
      type="warning"
      :closable="false"
      show-icon
      title="未获取到经理信息，修改密码等功能暂不可用，请重新登录"
    />

    <section class="mobile-profile-card">
      <div class="mobile-avatar">
        {{ managerInitial }}
      </div>
      <div class="mobile-identity">
        <h3>{{ managerDisplayName }}</h3>
        <p>渠道经理</p>
        <p class="mobile-phone">
          {{ managerInfo.phone || '未获取到' }}
        </p>
      </div>
    </section>

    <!-- 3 行 1 列功能卡片：整卡可点，高度 ≥44px -->
    <section class="mobile-feature-list">
      <button
        type="button"
        class="mobile-feature-card"
        @click="passwordDialogVisible = true"
      >
        <span class="feature-icon">
          <el-icon :size="18">
            <Lock />
          </el-icon>
        </span>
        <span class="feature-name">修改密码</span>
        <el-icon class="feature-arrow">
          <ArrowRight />
        </el-icon>
      </button>
      <button
        type="button"
        class="mobile-feature-card"
        @click="aboutDialogVisible = true"
      >
        <span class="feature-icon">
          <el-icon :size="18">
            <InfoFilled />
          </el-icon>
        </span>
        <span class="feature-name">关于我们</span>
        <el-icon class="feature-arrow">
          <ArrowRight />
        </el-icon>
      </button>
      <button
        type="button"
        class="mobile-feature-card"
        @click="contactDialogVisible = true"
      >
        <span class="feature-icon">
          <el-icon :size="18">
            <Service />
          </el-icon>
        </span>
        <span class="feature-name">联系客服</span>
        <el-icon class="feature-arrow">
          <ArrowRight />
        </el-icon>
      </button>
      <!-- 退出登录：移动端不经过抽屉菜单也能直接退出 -->
      <button
        type="button"
        class="mobile-feature-card is-danger"
        @click="handleLogout"
      >
        <span class="feature-icon">
          <el-icon :size="18">
            <SwitchButton />
          </el-icon>
        </span>
        <span class="feature-name">退出登录</span>
        <el-icon class="feature-arrow">
          <ArrowRight />
        </el-icon>
      </button>
    </section>

    <!-- 修改密码：表单与接口行为与桌面端一致，仅改为居中弹窗 -->
    <el-dialog
      v-model="passwordDialogVisible"
      title="修改密码"
      align-center
      append-to-body
      class="profile-dialog"
      modal-class="profile-dialog-overlay"
      @focusin="handleDialogFocusIn"
    >
      <el-form
        ref="passwordFormRef"
        :model="passwordForm"
        :rules="passwordRules"
        label-position="top"
        class="mobile-password-form"
      >
        <el-form-item
          label="验证码"
          prop="code"
        >
          <div class="code-row">
            <el-input
              v-model="passwordForm.code"
              class="code-input"
              placeholder="请输入验证码"
              maxlength="6"
            />
            <el-button
              type="primary"
              class="sms-btn"
              :disabled="smsCooldown > 0"
              @click="handleSendSms"
            >
              {{ smsCooldown > 0 ? `${smsCooldown}s` : '获取验证码' }}
            </el-button>
          </div>
        </el-form-item>
        <el-form-item
          label="新密码"
          prop="newPassword"
        >
          <el-input
            v-model="passwordForm.newPassword"
            type="password"
            placeholder="请输入新密码"
            show-password
          />
        </el-form-item>
        <el-form-item
          label="确认密码"
          prop="confirmPassword"
        >
          <el-input
            v-model="passwordForm.confirmPassword"
            type="password"
            placeholder="请再次输入新密码"
            show-password
          />
        </el-form-item>
        <div class="mobile-password-actions">
          <el-button
            type="primary"
            :loading="passwordSaving"
            @click="handleChangePassword"
          >
            {{ passwordSaving ? '提交中...' : '修改密码' }}
          </el-button>
          <el-button @click="handleResetPassword">
            重置
          </el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 关于我们：应用名称与版本号（版本取 apps/manager/package.json 的 version） -->
    <el-dialog
      v-model="aboutDialogVisible"
      title="关于我们"
      align-center
      append-to-body
      class="profile-dialog"
      modal-class="profile-dialog-overlay"
    >
      <div class="sheet-block about-block">
        <p class="about-name">
          渠道经理后台
        </p>
        <p class="about-version">
          版本 {{ appVersion }}
        </p>
        <p class="about-desc">
          面向渠道经理的产品、订单与佣金管理后台。
        </p>
      </div>
    </el-dialog>

    <!-- 联系客服：沿用用户端展示的客服微信与工作时间 -->
    <el-dialog
      v-model="contactDialogVisible"
      title="联系客服"
      align-center
      append-to-body
      class="profile-dialog"
      modal-class="profile-dialog-overlay"
    >
      <div class="sheet-block">
        <p class="sheet-row">
          <span class="sheet-label">客服微信</span>
          <span class="sheet-value">{{ SERVICE_WECHAT }}</span>
        </p>
        <p class="sheet-row">
          <span class="sheet-label">工作时间</span>
          <span class="sheet-value">{{ SERVICE_WORK_TIME }}</span>
        </p>
      </div>
    </el-dialog>
  </div>

  <!-- 桌面端：保持原有左右两栏布局 -->
  <div
    v-else
    class="profile-page"
  >
    <el-row :gutter="20">
      <!-- 左侧：经理信息 -->
      <el-col
        :xs="24"
        :md="12"
      >
        <el-card shadow="hover">
          <template #header>
            <span>经理信息</span>
          </template>
          <!-- 信息缺失时明确告知，不用假数据顶替 -->
          <el-alert
            v-if="infoMissing"
            type="warning"
            :closable="false"
            show-icon
            title="未获取到经理信息，修改密码等功能暂不可用，请重新登录"
            style="margin-bottom: 16px;"
          />
          <div class="profile-info">
            <div class="avatar-section">
              <el-avatar
                :size="80"
                class="avatar"
              >
                {{ managerInitial }}
              </el-avatar>
              <div class="info-text">
                <h3>{{ managerDisplayName }}</h3>
                <p class="info-label">
                  渠道经理
                </p>
              </div>
            </div>
            <el-descriptions
              :column="1"
              border
              class="info-descriptions"
            >
              <el-descriptions-item label="渠道名称">
                {{ managerInfo.teamName || managerInfo.name || '未获取到' }}
              </el-descriptions-item>
              <el-descriptions-item label="手机号">
                {{ managerInfo.phone || '未获取到' }}
              </el-descriptions-item>
              <el-descriptions-item label="注册时间">
                {{ managerInfo.createdAt || '未获取到' }}
              </el-descriptions-item>
            </el-descriptions>
          </div>
        </el-card>
      </el-col>

      <!-- 右侧：修改密码 -->
      <el-col
        :xs="24"
        :md="12"
      >
        <el-card shadow="hover">
          <template #header>
            <span>修改密码</span>
          </template>
          <el-form
            ref="passwordFormRef"
            :model="passwordForm"
            :rules="passwordRules"
            :label-width="isMobile ? 'auto' : '100px'"
            :label-position="isMobile ? 'top' : 'right'"
            style="max-width: 400px;"
          >
            <el-form-item
              label="验证码"
              prop="code"
            >
              <div class="code-row">
                <el-input
                  v-model="passwordForm.code"
                  class="code-input"
                  placeholder="请输入验证码"
                  maxlength="6"
                />
                <el-button
                  type="primary"
                  class="sms-btn"
                  :disabled="smsCooldown > 0"
                  @click="handleSendSms"
                >
                  {{ smsCooldown > 0 ? `${smsCooldown}s` : '获取验证码' }}
                </el-button>
              </div>
            </el-form-item>
            <el-form-item
              label="新密码"
              prop="newPassword"
            >
              <el-input
                v-model="passwordForm.newPassword"
                type="password"
                placeholder="请输入新密码"
                show-password
              />
            </el-form-item>
            <el-form-item
              label="确认密码"
              prop="confirmPassword"
            >
              <el-input
                v-model="passwordForm.confirmPassword"
                type="password"
                placeholder="请再次输入新密码"
                show-password
              />
            </el-form-item>
            <el-form-item class="password-actions">
              <el-button
                type="primary"
                :loading="passwordSaving"
                @click="handleChangePassword"
              >
                {{ passwordSaving ? '提交中...' : '修改密码' }}
              </el-button>
              <el-button @click="handleResetPassword">
                重置
              </el-button>
            </el-form-item>
          </el-form>
        </el-card>
      </el-col>
    </el-row>
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { ref, reactive, computed, watch, onMounted, onUnmounted } from 'vue'
import { ElMessage, type FormInstance, type FormItemRule, type FormRules } from 'element-plus'
import {
  ArrowRight,
  InfoFilled,
  Lock,
  Service,
  SwitchButton
} from '@element-plus/icons-vue'
import { get, post, clearAuthStorage } from '@promo/shared/utils/request'
import { formatDate, getManagerId } from '@promo/shared/utils/helpers'
import { PHONE_PATTERN } from '@promo/shared/utils/constants'
import type { Manager } from '@promo/shared/types'
import { version as appVersion } from '../../package.json'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { useManagerLogout } from '../composables/useManagerLogout'
import { applyManagerProfile, managerProfile } from '../composables/useManagerProfile'

const { isMobile } = useIsMobile()
const { confirmAndLogout } = useManagerLogout()

const handleLogout = (): void => {
  void confirmAndLogout()
}

// 客服信息与用户端个人中心保持一致（apps/user/src/views/ProfileView.vue）
const SERVICE_WECHAT = 'jlyc415'
const SERVICE_WORK_TIME = '周一至周五 9:00-18:00'

// 移动端功能弹窗
const passwordDialogVisible = ref(false)
const aboutDialogVisible = ref(false)
const contactDialogVisible = ref(false)

// iOS 键盘弹起时 visualViewport 变小：把可用高度同步给弹窗，弹窗内部滚动而不是被键盘遮挡
const syncDialogViewportHeight = () => {
  const viewport = window.visualViewport
  const height = viewport?.height ?? window.innerHeight
  document.documentElement.style.setProperty('--profile-dialog-vp-height', `${Math.round(height)}px`)
}

const bindViewportListener = () => {
  syncDialogViewportHeight()
  window.visualViewport?.addEventListener('resize', syncDialogViewportHeight)
  window.visualViewport?.addEventListener('scroll', syncDialogViewportHeight)
}

const unbindViewportListener = () => {
  window.visualViewport?.removeEventListener('resize', syncDialogViewportHeight)
  window.visualViewport?.removeEventListener('scroll', syncDialogViewportHeight)
}

// 任一弹窗打开时监听视口变化，全部关闭后解除
watch(
  [passwordDialogVisible, aboutDialogVisible, contactDialogVisible],
  ([passwordOpen, aboutOpen, contactOpen]) => {
    if (passwordOpen || aboutOpen || contactOpen) bindViewportListener()
    else unbindViewportListener()
  }
)

// 键盘弹起后把当前输入框滚到弹窗可视区域中间
const handleDialogFocusIn = (event: FocusEvent) => {
  const target = event.target as HTMLElement | null
  if (!target || !['INPUT', 'TEXTAREA'].includes(target.tagName)) return
  window.setTimeout(() => {
    target.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, 300)
}

// 密码表单引用
const passwordFormRef = ref<FormInstance>()

// 密码保存状态
const passwordSaving = ref(false)

// 短信验证码倒计时
const smsCooldown = ref(0)
let smsTimer: ReturnType<typeof setInterval> | null = null

// 经理信息（来源仅限本地登录态与后端详情接口，不做硬编码兜底）
const managerInfo = reactive({
  name: '',
  teamName: '',
  phone: '',
  createdAt: ''
})

// 缺少手机号或名称时视为信息缺失，页面明确提示而不是展示假数据
const infoMissing = computed(() => !managerInfo.phone || !(managerInfo.name || managerInfo.teamName))

const managerDisplayName = computed(
  () => managerInfo.teamName || managerInfo.name || '未获取到经理信息'
)

const managerInitial = computed(() => managerDisplayName.value.charAt(0))

// 修改密码表单
const passwordForm = reactive({
  code: '',
  newPassword: '',
  confirmPassword: ''
})

// 确认密码校验器
const validateConfirmPassword = (_rule: FormItemRule, value: string, callback: (error?: Error) => void) => {
  if (value !== passwordForm.newPassword) {
    callback(new Error('两次输入的密码不一致'))
  } else {
    callback()
  }
}

// 密码表单校验规则
const passwordRules: FormRules = {
  code: [
    { required: true, message: '请输入验证码', trigger: 'blur' },
    { len: 6, message: '验证码为6位数字', trigger: 'blur' }
  ],
  newPassword: [
    { required: true, message: '请输入新密码', trigger: 'blur' },
    { min: 6, max: 20, message: '密码长度在 6 到 20 个字符', trigger: 'blur' }
  ],
  confirmPassword: [
    { required: true, message: '请再次输入新密码', trigger: 'blur' },
    { validator: validateConfirmPassword, trigger: 'blur' }
  ]
}

onUnmounted(() => {
  if (smsTimer) clearInterval(smsTimer)
  unbindViewportListener()
})

// 获取经理信息
const fetchManagerInfo = async () => {
  try {
    const storedInfo = localStorage.getItem('manager_info')
    if (storedInfo) {
      const info = JSON.parse(storedInfo)
      managerInfo.name = info.name || ''
      managerInfo.phone = info.phone || ''
      managerInfo.teamName = info.teamName || ''
    }

    // 从后端获取最新的经理信息
    const managerId = getManagerId()
    if (managerId) {
      const res = await get<Manager>(`/managers/${managerId}`)
      if (res.data) {
        managerInfo.name = res.data.name || managerInfo.name
        managerInfo.phone = res.data.phone || managerInfo.phone
        managerInfo.teamName = res.data.teamName || res.data.name
        managerInfo.createdAt = res.data.createdAt ? formatTime(res.data.createdAt) : ''
        // 同步到共享资料，布局层轮询与管理端改名共用同一份数据
        applyManagerProfile(res.data)
      }
    }
  } catch (error) {
    logger.error('获取经理信息失败:', error)
    ElMessage.error('获取经理信息失败')
  }
}

// 布局轮询拿到管理端改名后，个人中心同步展示新名称（无需刷新页面）
watch(
  () => [managerProfile.name, managerProfile.teamName, managerProfile.phone],
  () => {
    if (managerProfile.name) managerInfo.name = managerProfile.name
    if (managerProfile.phone) managerInfo.phone = managerProfile.phone
    managerInfo.teamName = managerProfile.teamName || managerInfo.name
  }
)

// 格式化时间（shared 统一北京时区实现，秒级）
const formatTime = (iso: string) => (iso ? formatDate(iso) : '--')

// 当前经理 ID 统一使用 shared 实现

// 发送短信验证码
const handleSendSms = async () => {
  // 手机号只来自登录态/详情接口，缺失时明确提示且不发请求
  if (!managerInfo.phone) return ElMessage.error('未获取到手机号，无法发送验证码，请重新登录后重试')
  if (!PHONE_PATTERN.test(managerInfo.phone)) return ElMessage.error('手机号格式不正确')

  try {
    await post('/managers/sms/send', { phone: managerInfo.phone, scene: 'manager-password' })
    ElMessage.success('验证码已发送')
    smsCooldown.value = 60
    smsTimer = setInterval(() => {
      smsCooldown.value--
      if (smsCooldown.value <= 0 && smsTimer) { clearInterval(smsTimer); smsTimer = null }
    }, 1000)
  } catch (e) {
    ElMessage.error(getErrorMessage(e, '发送失败'))
  }
}

// 修改密码
const handleChangePassword = async () => {
  if (!passwordFormRef.value) return

  // 改密必须使用真实手机号，取不到时不提交请求
  if (!managerInfo.phone) {
    ElMessage.error('未获取到手机号，无法修改密码，请重新登录后重试')
    return
  }

  try {
    await passwordFormRef.value.validate()

    passwordSaving.value = true

    await post('/managers/password/set', {
      phone: managerInfo.phone,
      code: passwordForm.code,
      password: passwordForm.newPassword
    })

    ElMessage.success('密码修改成功，请重新登录')

    // 吊销服务端 refresh token，清除本端全部登录态
    const refreshToken = localStorage.getItem('manager_refresh_token')
    try {
      await post('/auth/logout', refreshToken ? { refreshToken } : {})
    } catch {
      // 网络异常不阻塞本地登出
    }
    clearAuthStorage()
    setTimeout(() => {
      window.location.href = '/manager/login'
    }, 1500)
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '密码修改失败'))
  } finally {
    passwordSaving.value = false
  }
}

// 重置密码表单
const handleResetPassword = () => {
  if (passwordFormRef.value) {
    passwordFormRef.value.resetFields()
  }
}

onMounted(() => {
  fetchManagerInfo()
})
</script>

<style lang="scss" scoped>
.profile-page {
  .profile-info {
    .avatar-section {
      display: flex;
      align-items: center;
      gap: 16px;
      margin-bottom: 24px;

      .avatar {
        font-size: 32px;
        background-color: #409eff;
        color: #fff;
      }

      .info-text {
        h3 {
          font-size: 20px;
          color: #303133;
          margin-bottom: 4px;
        }

        .info-label {
          font-size: 13px;
          color: #909399;
        }
      }
    }

    .info-descriptions {
      :deep(.el-descriptions__label) {
        width: 100px;
      }
    }
  }
}

/* ===== 移动端：资料卡 + 功能卡片 ===== */
.profile-mobile {
  display: flex;
  flex-direction: column;
  gap: 12px;

  :deep(.el-alert) {
    border-radius: 12px;
  }
}

.mobile-profile-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px;
  background-color: #fff;
  border-radius: 12px;
}

.mobile-avatar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  background-color: #409eff;
  color: #fff;
  font-size: 28px;
  font-weight: 500;
}

.mobile-identity {
  min-width: 0;

  h3 {
    font-size: 18px;
    color: #303133;
    line-height: 1.3;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  p {
    margin-top: 4px;
    font-size: 13px;
    color: #909399;
  }

  /* 手机号紧随角色展示：不换行、不挤压头像 */
  .mobile-phone {
    color: #606266;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
  }
}

.mobile-feature-list {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background-color: #fff;
  border-radius: 12px;
}

.mobile-feature-card {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 52px;
  padding: 8px 16px;
  border: none;
  border-bottom: 1px solid #f0f2f5;
  background: transparent;
  font-size: 15px;
  color: #303133;
  text-align: left;
  -webkit-tap-highlight-color: transparent;

  &:last-child {
    border-bottom: none;
  }

  &:active {
    background-color: #f5f7fa;
  }

  .feature-icon {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: 8px;
    background-color: #ecf5ff;
    color: #409eff;
  }

  .feature-name {
    flex: 1;
    min-width: 0;
  }

  .feature-arrow {
    flex: none;
    color: #c0c4cc;
  }

  /* 退出登录：与普通功能项区分，用危险色 */
  &.is-danger .feature-name {
    color: #f56c6c;
  }
}

.mobile-password-form {
  :deep(.el-form-item) {
    margin-bottom: 18px;
  }

  :deep(.el-form-item__label) {
    padding-bottom: 6px;
    line-height: 20px;
  }
}

.mobile-password-actions {
  display: flex;
  gap: 10px;
  margin-top: 8px;

  .el-button {
    flex: 1;
    margin-left: 0;
    min-height: 44px;
  }
}

/* 验证码行：输入框自适应，按钮保持可点宽度 */
.code-row {
  display: flex;
  gap: 12px;
  width: 100%;

  .code-input {
    flex: 1;
  }

  .sms-btn {
    flex: none;
    min-width: 120px;
    margin-left: 0;
  }
}

// 手机：表单项标签置顶、卡片内边距收紧、验证码按钮换行铺满
@media (max-width: 768px) {
  .profile-page {
    :deep(.el-card__header) {
      padding: 12px;
    }

    :deep(.el-card__body) {
      padding: 12px;
    }

    :deep(.el-form-item) {
      margin-bottom: 18px;
    }

    :deep(.el-form-item__label) {
      padding-bottom: 6px;
      line-height: 20px;
    }

    .profile-info {
      .avatar-section {
        margin-bottom: 16px;
      }

      .info-descriptions {
        :deep(.el-descriptions__label) {
          width: 84px;
        }

        :deep(.el-descriptions__content) {
          word-break: break-word;
        }
      }
    }

    .password-actions {
      :deep(.el-form-item__content) {
        display: flex;
        gap: 10px;

        .el-button {
          flex: 1;
          margin-left: 0;
        }
      }
    }
  }

  .code-row {
    flex-direction: column;
    gap: 10px;

    .sms-btn {
      width: 100%;
      min-width: 0;
    }
  }
}
</style>

<style lang="scss">
/* 弹窗通过 teleport 挂到 body，需用全局样式保证生效 */

/* 三个功能弹窗统一为屏幕居中模态：水平垂直居中、左右留边距、内容超高时内部滚动 */
.profile-dialog-overlay {
  .el-overlay-dialog {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    overflow: hidden;
  }
}

.el-dialog.profile-dialog {
  --el-dialog-width: calc(100% - 32px);
  --el-dialog-margin-top: 0;

  display: flex;
  flex-direction: column;
  width: min(420px, calc(100% - 32px));
  max-width: calc(100% - 32px);
  max-height: calc(var(--profile-dialog-vp-height, 100vh) - 32px);
  margin: 0 auto;
  padding: 0;
  border-radius: 12px;
  overflow: hidden;

  .el-dialog__header {
    flex: none;
    padding: 16px 56px 12px 20px;
  }

  .el-dialog__title {
    font-size: 16px;
    line-height: 24px;
  }

  /* 关闭按钮沿用 48px 触控区，仅放大图标 */
  .el-dialog__headerbtn .el-dialog__close {
    font-size: 20px;
  }

  .el-dialog__body {
    flex: 1 1 auto;
    min-height: 0;
    padding: 4px 20px calc(20px + env(safe-area-inset-bottom));
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }
}

.sheet-block {
  padding: 4px 0 8px;
  font-size: 14px;
  color: #303133;
}

.sheet-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
}

.sheet-label {
  flex: none;
  color: #909399;
}

.sheet-value {
  min-width: 0;
  text-align: right;
  word-break: break-word;
}

.about-block {
  text-align: center;
  padding: 8px 0 16px;
}

.about-name {
  font-size: 18px;
  font-weight: 600;
  color: #303133;
}

.about-version {
  margin-top: 6px;
  font-size: 13px;
  color: #909399;
}

.about-desc {
  margin-top: 12px;
  font-size: 14px;
  line-height: 1.6;
  color: #606266;
}
</style>
