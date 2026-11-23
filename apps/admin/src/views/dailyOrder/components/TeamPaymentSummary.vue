<template>
  <!-- payment 为 undefined 表示服务端本次未能读取，直接不展示，避免误报「未填写」 -->
  <div
    v-if="payment !== undefined"
    class="team-payment"
  >
    <template v-if="payment">
      <span class="team-payment-title">收款</span>
      <span class="team-payment-item">
        {{ payment.contactName || '收款人未填写' }}
      </span>
      <span class="team-payment-item">
        {{ accountText }}
      </span>
      <span
        v-if="payment.cardNoMasked"
        class="team-payment-item"
      >
        卡号/备注 {{ payment.cardNoMasked }}
      </span>
      <span
        v-if="payment.hasAlipayQr || payment.hasWechatQr"
        class="team-payment-qr"
      >
        <el-tag
          v-if="payment.hasAlipayQr"
          size="small"
          type="info"
        >
          支付宝码
        </el-tag>
        <el-tag
          v-if="payment.hasWechatQr"
          size="small"
          type="info"
        >
          微信码
        </el-tag>
      </span>
      <button
        v-if="revealUserId"
        type="button"
        class="team-payment-more"
        @click.stop="openFull"
      >
        查看完整
      </button>
    </template>
    <span
      v-else
      class="team-payment-empty"
    >
      该团队未填写收款信息
    </span>
  </div>

  <el-dialog
    v-if="visible"
    v-model="visible"
    :title="`${teamName || '团队'}收款信息`"
    :width="isMobile ? '92%' : '480px'"
    append-to-body
  >
    <div
      v-if="loading"
      class="payment-dialog-state"
    >
      加载中…
    </div>
    <div
      v-else-if="loadError"
      class="payment-dialog-state"
    >
      <p>收款信息加载失败</p>
      <el-button
        type="primary"
        plain
        @click="loadFull"
      >
        重试
      </el-button>
    </div>
    <div
      v-else-if="!fullCard"
      class="payment-dialog-state"
    >
      该团队尚未创建收款信息
    </div>
    <div
      v-else
      class="payment-dialog-body"
    >
      <div class="info-row">
        <span class="info-label">团队名称</span>
        <span class="info-value">{{ fullCard.groupName || '--' }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">收款人名字</span>
        <span class="info-value">{{ fullCard.contactName || '未填写' }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">支付宝号码</span>
        <span class="info-value">{{ fullCard.alipayAccount || '未填写' }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">备注/卡号</span>
        <span class="info-value">{{ fullCard.cardNo || '未填写' }}</span>
      </div>
      <div class="qr-section">
        <div class="qr-item">
          <span class="qr-label">支付宝收款码</span>
          <el-image
            v-if="fullCard.alipayQrUrl"
            class="qr-image"
            :src="fullCard.alipayQrUrl"
            :preview-src-list="[fullCard.alipayQrUrl]"
            preview-teleported
            hide-on-click-modal
            fit="contain"
          />
          <div
            v-else
            class="qr-placeholder"
          >
            未上传
          </div>
        </div>
        <div class="qr-item">
          <span class="qr-label">微信收款码</span>
          <el-image
            v-if="fullCard.wechatQrUrl"
            class="qr-image"
            :src="fullCard.wechatQrUrl"
            :preview-src-list="[fullCard.wechatQrUrl]"
            preview-teleported
            hide-on-click-modal
            fit="contain"
          />
          <div
            v-else
            class="qr-placeholder"
          >
            未上传
          </div>
        </div>
      </div>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { get } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import type { CustomerItem } from '../../customer/utils'
import type { DailyOrderTeamPayment } from '../types'

const props = defineProps<{
  teamName: string
  teamUserId?: string
  payment?: DailyOrderTeamPayment | null
}>()

const { isMobile } = useIsMobile()

/** 账号摘要：有脱敏账号显示账号，只有收款码时明确说明 */
const accountText = computed(() => {
  const payment = props.payment
  if (!payment) return ''
  if (payment.alipayAccountMasked) {
    return `${payment.payMethodLabel || '收款账号'} ${payment.alipayAccountMasked}`
  }
  if (payment.hasAlipayQr || payment.hasWechatQr) return '二维码收款'
  return '账号未填写'
})

const visible = ref(false)
const loading = ref(false)
const loadError = ref(false)
const fullCard = ref<CustomerItem | null>(null)

/** 团队主账户 ID：优先取分组下发值，兜底取脱敏摘要里的 teamUserId */
const revealUserId = computed(() => props.teamUserId || props.payment?.teamUserId || '')

const loadFull = async () => {
  if (!revealUserId.value) return
  loading.value = true
  loadError.value = false
  try {
    const res = await get<{ card: CustomerItem | null }>(
      `/admin/customers/by-team/${revealUserId.value}`
    )
    fullCard.value = res.data?.card || null
  } catch (error) {
    fullCard.value = null
    loadError.value = true
    ElMessage.error(getErrorMessage(error, '获取完整收款信息失败'))
  } finally {
    loading.value = false
  }
}

const openFull = () => {
  if (!revealUserId.value) return
  visible.value = true
  fullCard.value = null
  void loadFull()
}
</script>

<style lang="scss" scoped>
.team-payment {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  align-items: center;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  color: #606266;
}

.team-payment-title {
  padding: 0 6px;
  font-size: 12px;
  color: #909399;
  background: #f4f4f5;
  border-radius: 4px;
}

.team-payment-item {
  min-width: 0;
  overflow-wrap: anywhere;
}

.team-payment-qr {
  display: inline-flex;
  gap: 4px;
}

.team-payment-more {
  padding: 0;
  font-size: 12px;
  color: var(--el-color-primary);
  cursor: pointer;
  background: transparent;
  border: none;
}

.team-payment-empty {
  font-size: 12px;
  color: #c0c4cc;
}

.payment-dialog-state {
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: center;
  justify-content: center;
  min-height: 120px;
  font-size: 14px;
  color: #909399;
  text-align: center;

  p {
    margin: 0;
  }
}

.payment-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.info-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.info-label {
  flex-shrink: 0;
}

.info-value {
  min-width: 0;
  max-width: 68%;
  font-weight: 600;
  color: var(--el-text-color-primary);
  text-align: right;
  word-break: break-all;
  white-space: pre-wrap;
}

.qr-section {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 10px;
  margin-top: 2px;
  text-align: center;
  background: var(--el-fill-color-lighter);
  border: 1px dashed var(--el-border-color);
  border-radius: 8px;
}

.qr-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.qr-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.qr-image,
.qr-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  max-width: 120px;
  aspect-ratio: 1;
  overflow: hidden;
  background: #fff;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
}

.qr-image {
  cursor: pointer;
}

.qr-placeholder {
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}
</style>
