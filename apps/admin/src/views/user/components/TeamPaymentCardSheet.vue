<template>
  <!-- 移动端团队管理：只读展示该团队的收款卡，底部抽屉承载 -->
  <el-drawer
    v-model="visible"
    direction="btt"
    size="auto"
    class="team-payment-sheet"
    append-to-body
  >
    <template #header>
      <span class="team-payment-sheet__title">收款方式</span>
    </template>

    <div class="team-payment-sheet__body">
      <div
        v-if="loading"
        class="team-payment-sheet__state"
      >
        加载中…
      </div>
      <div
        v-else-if="loadError"
        class="team-payment-sheet__state"
      >
        <p>收款信息加载失败</p>
        <el-button
          type="primary"
          plain
          @click="emit('retry')"
        >
          重试
        </el-button>
      </div>
      <div
        v-else-if="!card"
        class="team-payment-sheet__state"
      >
        该团队尚未创建收款信息
      </div>
      <div
        v-else
        class="payment-card"
      >
        <div class="card-header">
          <span class="team-name">{{ teamName || card.groupName || '--' }}</span>
          <el-tag
            v-if="card.isTemporary"
            type="warning"
            size="small"
          >
            临时数据
          </el-tag>
        </div>

        <div class="card-body">
          <div class="info-row">
            <span class="info-label">团队名称</span>
            <span class="info-value">{{ card.groupName || '--' }}</span>
          </div>
          <div class="info-row">
            <span class="info-label">收款人名字</span>
            <span class="info-value">{{ card.contactName || '未填写' }}</span>
          </div>
          <div class="info-row">
            <span class="info-label">支付宝号码</span>
            <span class="info-value">{{ card.alipayAccount || '未填写' }}</span>
          </div>
          <div class="info-row">
            <span class="info-label">备注/卡号</span>
            <span class="info-value">{{ card.cardNo || '未填写' }}</span>
          </div>

          <!-- 支付宝/微信收款码各占一半，未上传一侧保留占位 -->
          <div class="qr-section">
            <div class="qr-item">
              <span class="qr-label">支付宝收款码</span>
              <el-image
                v-if="card.alipayQrUrl"
                class="qr-image"
                :src="card.alipayQrUrl"
                :preview-src-list="[card.alipayQrUrl]"
                preview-teleported
                hide-on-click-modal
                fit="contain"
              >
                <template #error>
                  <div class="qr-placeholder">
                    收款码加载失败
                  </div>
                </template>
              </el-image>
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
                v-if="card.wechatQrUrl"
                class="qr-image"
                :src="card.wechatQrUrl"
                :preview-src-list="[card.wechatQrUrl]"
                preview-teleported
                hide-on-click-modal
                fit="contain"
              >
                <template #error>
                  <div class="qr-placeholder">
                    收款码加载失败
                  </div>
                </template>
              </el-image>
              <div
                v-else
                class="qr-placeholder"
              >
                未上传
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 只读查看入口，不提供编辑；编辑仍回「团队收款信息」页 -->
    <template
      v-if="card && !loading && !loadError"
      #footer
    >
      <p class="team-payment-sheet__note">
        如需编辑，请返回「团队收款信息」页操作
      </p>
    </template>
  </el-drawer>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { CustomerItem } from '../../customer/utils'

const props = defineProps<{
  visible: boolean
  loading: boolean
  loadError: boolean
  teamName: string
  card: CustomerItem | null
}>()

const emit = defineEmits<{
  'update:visible': [value: boolean]
  retry: []
}>()

const visible = computed({
  get: () => props.visible,
  set: (value: boolean) => emit('update:visible', value),
})
</script>

<style lang="scss">
/* 抽屉 teleport 到 body，样式不能 scoped */
.team-payment-sheet {
  max-height: 85vh;
  border-radius: 16px 16px 0 0;

  .el-drawer__header {
    margin-bottom: 0;
    padding: 14px 16px 10px;
    color: #303133;
  }

  .team-payment-sheet__title {
    font-size: 16px;
    font-weight: 600;
  }

  .el-drawer__body {
    padding: 0 16px 12px;
    overflow-y: auto;
    overflow-x: hidden;
    -webkit-overflow-scrolling: touch;
  }

  .el-drawer__footer {
    padding: 10px 16px calc(10px + env(safe-area-inset-bottom, 0px));
    border-top: 1px solid #ebeef5;
  }

  .team-payment-sheet__note {
    margin: 0;
    font-size: 12px;
    line-height: 1.5;
    color: #909399;
    text-align: center;
  }

  .team-payment-sheet__state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    min-height: 160px;
    padding: 24px 0;
    font-size: 14px;
    color: #909399;
    text-align: center;

    p {
      margin: 0;
    }
  }

  .payment-card {
    overflow: hidden;
    background: #fff;
    border: 1px solid var(--el-border-color-light);
    border-radius: 12px;
  }

  .card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 12px 14px;
    background: var(--el-fill-color-light);
    border-bottom: 1px solid var(--el-border-color-lighter);
  }

  .team-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-size: 15px;
    font-weight: 700;
    color: var(--el-text-color-primary);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .card-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px calc(12px + env(safe-area-inset-bottom, 0px));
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

  /* 二维码必须 contain：cover 会裁掉边缘导致扫不出来 */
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
}

@media (max-width: 360px) {
  .team-payment-sheet {
    .el-drawer__body {
      padding: 0 12px 10px;
    }

    .info-row {
      font-size: 12px;
    }

    .qr-image,
    .qr-placeholder {
      max-width: 96px;
    }
  }
}
</style>
