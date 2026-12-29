<template>
  <div class="status-page">
    <div class="status-card">
      <div class="status-header">
        <h2>入驻进度查询</h2>
        <p>输入提交申请时的法人实名手机号，查看当前入驻审核进度</p>
      </div>

      <el-input
        v-model="phone"
        placeholder="请输入法人实名手机号"
        maxlength="11"
        size="large"
        clearable
        class="phone-input"
        @keyup.enter="handleQuery"
      >
        <template #append>
          <el-button
            :loading="loading"
            @click="handleQuery"
          >
            查询
          </el-button>
        </template>
      </el-input>

      <div
        v-if="result"
        class="result"
      >
        <div class="result-head">
          <el-tag
            :type="statusTagType"
            size="large"
          >
            {{ statusText }}
          </el-tag>
          <span class="result-phone">{{ result.phoneMasked }}</span>
        </div>

        <div
          v-if="result.teamName || result.createdAt || result.handledAt"
          class="result-meta"
        >
          <span v-if="result.teamName">渠道名称：{{ result.teamName }}</span>
          <span v-if="result.createdAt">提交时间：{{ formatTime(result.createdAt) }}</span>
          <span v-if="result.handledAt">审核时间：{{ formatTime(result.handledAt) }}</span>
        </div>

        <div
          v-if="result.status === 'rejected' && result.rejectReason"
          class="reject-reason"
        >
          <div class="reject-label">
            驳回原因
          </div>
          <div>{{ result.rejectReason }}</div>
        </div>

        <p class="result-tip">
          {{ statusTip }}
        </p>

        <div class="result-actions">
          <el-button
            v-if="result.status === 'approved'"
            type="primary"
            @click="goLogin"
          >
            前往登录
          </el-button>
          <template v-else-if="result.status === 'pending'">
            <el-button
              type="primary"
              :loading="loading"
              @click="handleQuery"
            >
              刷新进度
            </el-button>
          </template>
          <template v-else>
            <el-button
              type="primary"
              @click="goJoin"
            >
              {{ result.status === 'rejected' ? '修改资料重新申请' : '填写入驻申请' }}
            </el-button>
          </template>
        </div>
      </div>

      <div class="status-footer">
        <el-link
          type="primary"
          :underline="false"
          @click="goJoin"
        >
          提交入驻申请
        </el-link>
        <span class="footer-divider">·</span>
        <el-link
          type="primary"
          :underline="false"
          @click="goLogin"
        >
          渠道经理登录
        </el-link>
      </div>
    </div>

    <IcpFooter
      :icp-number="icpNumber"
      class="status-icp"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { DEFAULT_ICP_NUMBER, PHONE_PATTERN } from '@promo/shared/utils/constants'
import { formatDate } from '@promo/shared/utils/helpers'
import IcpFooter from '@promo/shared/components/IcpFooter.vue'
import { fetchJoinApplicationProgress, type JoinApplicationProgress } from './api'

const route = useRoute()
const router = useRouter()
const icpNumber = import.meta.env.VITE_ICP_NUMBER || DEFAULT_ICP_NUMBER

const phone = ref('')
const loading = ref(false)
const result = ref<JoinApplicationProgress | null>(null)

const formatTime = (value: string | null | undefined): string =>
  value ? formatDate(value, 'YYYY-MM-DD HH:mm') : '—'

const statusText = computed((): string => {
  switch (result.value?.status) {
    case 'pending':
      return '审核中'
    case 'approved':
      return '已通过'
    case 'rejected':
      return '已驳回'
    default:
      return '未查到申请'
  }
})

const statusTagType = computed((): 'warning' | 'success' | 'danger' | 'info' => {
  switch (result.value?.status) {
    case 'pending':
      return 'warning'
    case 'approved':
      return 'success'
    case 'rejected':
      return 'danger'
    default:
      return 'info'
  }
})

const statusTip = computed((): string => {
  switch (result.value?.status) {
    case 'pending':
      return '资料已提交，平台正在审核中；审核通过后可用该手机号接收短信验证码登录渠道经理后台。'
    case 'approved':
      return '入驻审核已通过，可用法人实名手机号接收短信验证码登录渠道经理后台放单。'
    case 'rejected':
      return '资料未通过审核，请按驳回原因补充或更换资料后重新提交申请。'
    default:
      return '未查到该手机号的入驻申请，请确认号码是否与提交时一致，或先提交入驻申请。'
  }
})

const handleQuery = async (): Promise<void> => {
  const value = phone.value.trim()
  if (!value) {
    ElMessage.warning('请输入法人实名手机号')
    return
  }
  if (!PHONE_PATTERN.test(value)) {
    ElMessage.warning('请输入正确的手机号')
    return
  }
  if (loading.value) return

  loading.value = true
  try {
    result.value = await fetchJoinApplicationProgress(value)
  } catch (error) {
    result.value = null
    ElMessage.error(getErrorMessage(error, '查询入驻进度失败，请稍后重试'))
  } finally {
    loading.value = false
  }
}

const goJoin = (): void => {
  void router.push('/join')
}

const goLogin = (): void => {
  void router.push('/login')
}

onMounted(() => {
  // 提交成功页/邀请页携带手机号跳转时直接出结果，减少一次手动输入
  const preset = typeof route.query.phone === 'string' ? route.query.phone : ''
  if (preset) {
    phone.value = preset
    void handleQuery()
  }
})
</script>

<style lang="scss" scoped>
.status-page {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 100vh;
  min-height: 100dvh;
  padding: 16px 0 calc(16px + env(safe-area-inset-bottom));
  box-sizing: border-box;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
}

.status-card {
  width: min(520px, calc(100% - 32px));
  margin: auto;
  padding: 32px 36px;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
}

.status-header {
  margin-bottom: 20px;
  text-align: center;

  h2 {
    margin-bottom: 8px;
    color: #303133;
    font-size: 22px;
  }

  p {
    color: #909399;
    font-size: 13px;
    line-height: 20px;
  }
}

.phone-input {
  width: 100%;
}

.result {
  margin-top: 20px;
  padding: 16px;
  border-radius: 10px;
  background: #f7f8fa;
}

.result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.result-phone {
  color: #909399;
  font-size: 13px;
}

.result-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 10px;
  color: #606266;
  font-size: 13px;
  line-height: 19px;
  word-break: break-word;
}

.reject-reason {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  background: #fef0f0;
  color: #c45656;
  font-size: 13px;
  line-height: 20px;
  word-break: break-word;
}

.reject-label {
  margin-bottom: 2px;
  font-weight: 600;
}

.result-tip {
  margin: 10px 0 0;
  color: #909399;
  font-size: 12px;
  line-height: 18px;
}

.result-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 14px;
}

.status-footer {
  margin-top: 18px;
  color: #c0c4cc;
  font-size: 12px;
  text-align: center;
}

.footer-divider {
  margin: 0 6px;
}

.status-icp {
  flex: none;
  width: 100%;
  margin-top: 16px;
}

@media (max-width: 768px) {
  .status-card {
    padding: 24px 20px;
  }
}
</style>
