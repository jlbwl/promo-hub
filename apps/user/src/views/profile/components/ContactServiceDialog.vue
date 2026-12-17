<template>
  <!-- 联系客服弹窗：微信内直接跳转，非微信环境降级为扫码 -->
  <van-popup
    :show="visible"
    position="center"
    :style="{ width: '90%', maxWidth: '360px' }"
    @update:show="visible = $event"
  >
    <div class="contact-dialog">
      <div class="dialog-header">
        <h3>联系客服</h3>
        <van-icon
          name="cross"
          @click="visible = false"
        />
      </div>
      <div class="dialog-content">
        <p class="dialog-hint">
          使用微信「扫一扫」添加企业微信客服
        </p>
        <div class="contact-qrcode">
          <img
            v-if="qrCode"
            :src="qrCode"
            alt="客服二维码"
            class="qrcode-image"
          >
          <div
            v-else
            class="qrcode-loading"
          >
            <van-loading type="spinner" />
          </div>
        </div>
      </div>
      <div class="dialog-footer">
        <van-button
          plain
          block
          @click="handleOpenInBrowser"
        >
          在浏览器中打开
        </van-button>
      </div>
    </div>
  </van-popup>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { showToast } from 'vant'
import QRCode from 'qrcode'
import { logger } from '@promo/shared/utils/logger'
import {
  getCustomerServiceUrl,
  jumpToCustomerService,
  resolveCustomerServiceChannel
} from '../../../utils/customerService'

// 弹窗可见性
const visible = ref(false)

// 客服二维码（dataURL）
const qrCode = ref('')

// 生成客服二维码：失败只提示，保留弹窗让用户改用「在浏览器中打开」
const renderQrCode = async (url: string) => {
  try {
    qrCode.value = await QRCode.toDataURL(url, { width: 300, margin: 2 })
  } catch (error) {
    logger.error('生成客服二维码失败:', error)
    showToast('生成客服二维码失败')
  }
}

/**
 * 打开客服
 * - 微信内：直接跳转企业微信客服链接，可唤起客服会话
 * - 非微信：展示二维码供微信扫码（iOS Safari / Android / 桌面均不保证能直接唤起）
 */
const open = async () => {
  if (resolveCustomerServiceChannel() === 'wechat') {
    jumpToCustomerService()
    return
  }
  visible.value = true
  if (!qrCode.value) {
    await renderQrCode(getCustomerServiceUrl())
  }
}

// 手机端无法扫自己屏幕，提供直接打开的兜底入口
const handleOpenInBrowser = () => {
  visible.value = false
  jumpToCustomerService()
}

defineExpose({ open })
</script>

<style scoped lang="scss">
.contact-dialog {
  background: var(--surface);
  border-radius: 16px;
  overflow: hidden;
  box-shadow: var(--shadow-pop);

  .dialog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 20px 24px;
    background: var(--mast);

    h3 {
      font-size: 18px;
      font-weight: 650;
      color: var(--mast-ink);
      margin: 0;
    }

    :deep(.van-icon) {
      font-size: 20px;
      color: var(--mast-muted);
      cursor: pointer;
      padding: 4px;
      transition: all 0.2s;

      &:hover {
        color: var(--mast-ink);
        transform: rotate(90deg);
      }
    }
  }

  .dialog-content {
    padding: 20px 24px 4px;
    text-align: center;
  }

  .dialog-hint {
    margin: 0 0 14px;
    font-size: 12px;
    line-height: 1.5;
    color: var(--muted);
  }

  .contact-qrcode {
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 18px;

    .qrcode-image {
      width: 180px;
      height: 180px;
      border-radius: 10px;
    }

    .qrcode-loading {
      width: 180px;
      height: 180px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
  }

  .dialog-footer {
    padding: 0 24px 24px;

    :deep(.van-button) {
      height: 40px;
      font-size: 13px;
      font-weight: 600;
      color: var(--brand-deep);
      background: var(--surface-2);
      border: 1px solid var(--gold);
      border-radius: 10px;
    }
  }
}
</style>
