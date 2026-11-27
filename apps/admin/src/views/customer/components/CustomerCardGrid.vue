<template>
  <div
    v-loading="loading && data.length > 0"
    class="customer-card-grid"
  >
    <SkeletonList
      v-if="loading && data.length === 0"
      :rows="3"
      variant="media"
    />
    <div
      v-else-if="data.length === 0"
      class="card-grid-empty"
    >
      暂无客户数据
    </div>
    <div
      v-else
      class="customer-grid"
    >
      <div
        v-for="row in data"
        :key="row.id"
        class="customer-card"
        :class="{ 'is-temporary': row.isTemporary }"
      >
        <div class="card-header">
          <div class="card-title">
            <span class="group-name">#{{ row.groupName }}</span>
            <el-tag
              :type="payMethodTagType(row.payMethod)"
              size="small"
            >
              {{ row.payMethodLabel }}
            </el-tag>
            <el-tag
              v-if="row.isTemporary"
              class="temporary-tag"
              type="warning"
              size="small"
              title="未匹配到团队管理中的团队，过渡期内可手动删除"
            >
              临时数据
            </el-tag>
          </div>
        </div>

        <div class="card-body">
          <div class="info-row">
            <span>收款人名字:</span>
            <span class="info-value">{{ row.contactName || '未填写' }}</span>
          </div>
          <div class="info-row">
            <span>支付宝号码:</span>
            <span class="info-value">{{ row.alipayAccount || '未填写' }}</span>
          </div>
          <!-- 备注/卡号仅保留在临时数据卡上，用于展示历史值；正常团队卡不再展示 -->
          <div
            v-if="row.isTemporary"
            class="info-row"
          >
            <span>备注/卡号:</span>
            <span class="info-value">{{ row.cardNo || '未填写' }}</span>
          </div>
          <div class="qr-section">
            <!-- 团队在用户端自行上传的收款码优先展示，支付宝/微信各占一半 -->
            <div
              v-if="row.alipayQrUrl || row.wechatQrUrl"
              class="qr-pair"
            >
              <div class="qr-item">
                <span class="qr-label">支付宝</span>
                <el-image
                  v-if="row.alipayQrUrl"
                  class="qr-image"
                  :src="row.alipayQrUrl"
                  :preview-src-list="[row.alipayQrUrl]"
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
                <span class="qr-label">微信</span>
                <el-image
                  v-if="row.wechatQrUrl"
                  class="qr-image"
                  :src="row.wechatQrUrl"
                  :preview-src-list="[row.wechatQrUrl]"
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
            <el-image
              v-else-if="row.qrCodeUrl"
              class="qr-image"
              :src="row.qrCodeUrl"
              :preview-src-list="[row.qrCodeUrl]"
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
              未上传收款码
            </div>
          </div>
        </div>

        <!-- 临时数据卡可整卡维护；已绑定团队的卡只开放「收款方式」给管理端纠正 -->
        <div
          v-if="row.isTemporary"
          class="card-footer"
        >
          <el-button
            text
            type="primary"
            size="small"
            @click="emit('edit', row)"
          >
            编辑
          </el-button>
          <el-button
            text
            type="primary"
            size="small"
            @click="pickFile(row)"
          >
            换码
          </el-button>
          <el-button
            text
            type="danger"
            size="small"
            @click="emit('delete', row)"
          >
            删除
          </el-button>
        </div>
        <div
          v-else
          class="card-footer"
        >
          <el-button
            text
            type="primary"
            size="small"
            @click="emit('edit-payment-info', row)"
          >
            修改收款信息
          </el-button>
        </div>
      </div>
    </div>

    <input
      ref="fileInputRef"
      class="hidden-file-input"
      type="file"
      accept="image/png,image/jpeg,image/webp"
      @change="handleFileChange"
    >
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import type { CustomerItem } from '../utils'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'

defineProps<{
  data: CustomerItem[]
  loading: boolean
}>()

const emit = defineEmits<{
  edit: [row: CustomerItem]
  delete: [row: CustomerItem]
  'replace-qrcode': [row: CustomerItem, file: File]
  'edit-payment-info': [row: CustomerItem]
}>()

const payMethodTagType = (payMethod: string): 'primary' | 'success' | 'warning' => {
  if (payMethod === 'wechat') return 'success'
  if (payMethod === 'usdt') return 'warning'
  return 'primary'
}

// 卡片共用同一个隐藏 file input，避免每张卡片各挂一个
const fileInputRef = ref<HTMLInputElement | null>(null)
const pendingRow = ref<CustomerItem | null>(null)

const pickFile = (row: CustomerItem): void => {
  pendingRow.value = row
  fileInputRef.value?.click()
}

const handleFileChange = (event: Event): void => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  const row = pendingRow.value
  // 清空以便连续选择同一张图片也能触发 change
  input.value = ''
  pendingRow.value = null
  if (!row || !file) return
  emit('replace-qrcode', row, file)
}
</script>

<style lang="scss" scoped>
.customer-card-grid {
  margin-top: 16px;
  min-height: 180px;
}

.customer-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 20px;
}

.customer-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
  border: 1px solid var(--el-border-color-light);
  border-radius: 12px;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.05);
  transition: transform 0.2s, box-shadow 0.2s;

  &:hover {
    transform: translateY(-4px);
    border-color: var(--el-color-primary);
    box-shadow: 0 8px 12px rgba(0, 0, 0, 0.1);
  }
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 15px;
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color-lighter);
}

/* 临时数据卡：与标签同一 warning 色系，扫一眼即可区分 */
.customer-card.is-temporary {
  border-color: var(--el-color-warning-light-5);

  .card-header {
    background: var(--el-color-warning-light-9);
  }
}

.card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.group-name {
  overflow: hidden;
  font-size: 16px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  padding: 15px;
}

.info-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.info-value {
  max-width: 60%;
  font-weight: 600;
  color: var(--el-text-color-primary);
  text-align: right;
  word-break: break-all;
}

.qr-section {
  padding: 10px;
  margin-top: 4px;
  text-align: center;
  background: var(--el-fill-color-lighter);
  border: 1px dashed var(--el-border-color);
  border-radius: 8px;
}

/* 用户端上传的双码：支付宝/微信各占一半宽度 */
.qr-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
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

.qr-pair .qr-image,
.qr-pair .qr-placeholder {
  width: 100%;
  max-width: 120px;
  height: auto;
  aspect-ratio: 1;
}

/* 二维码必须 contain：cover 会裁掉边缘导致扫不出来 */
.qr-image {
  display: block;
  width: 120px;
  height: 120px;
  margin: 0 auto;
  overflow: hidden;
  cursor: pointer;
  background: #fff;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
}

.qr-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 120px;
  height: 120px;
  margin: 0 auto;
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}

.card-footer {
  display: flex;
  justify-content: flex-end;
  gap: 4px;
  padding: 10px 15px;
  background: var(--el-fill-color-light);
  border-top: 1px solid var(--el-border-color-lighter);
}

.card-grid-empty {
  padding: 40px;
  text-align: center;
  color: var(--el-text-color-secondary);
}

.hidden-file-input {
  display: none;
}

@media (max-width: 768px) {
  .customer-card-grid {
    margin-top: 12px;
  }

  /* 移动端 2 列宫格：压缩内边距与字号，字段改为上下排布避免横向挤压 */
  .customer-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .customer-card {
    border-radius: 10px;

    &:hover {
      transform: none;
      border-color: var(--el-border-color-light);
      box-shadow: 0 2px 4px rgba(0, 0, 0, 0.05);
    }
  }

  .card-header {
    padding: 8px 10px;
  }

  .card-title {
    gap: 6px;
  }

  /* 临时数据卡多一个标签：移动端让团队名独占一行，避免名称被挤到只剩省略号 */
  .customer-card.is-temporary .card-title {
    flex-wrap: wrap;
    gap: 4px;
  }

  .customer-card.is-temporary .group-name {
    flex: 1 1 100%;
  }

  .group-name {
    flex: 1;
    min-width: 0;
    font-size: 13px;
  }

  .card-title :deep(.el-tag) {
    flex-shrink: 0;
    height: 20px;
    padding: 0 5px;
    font-size: 11px;
  }

  .card-body {
    gap: 8px;
    padding: 10px;
  }

  .info-row {
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    font-size: 12px;
  }

  .info-value {
    max-width: 100%;
    font-size: 12px;
    text-align: left;
  }

  .qr-section {
    padding: 6px;
    margin-top: 0;
  }

  .qr-image,
  .qr-placeholder {
    width: 88px;
    height: 88px;
  }

  .qr-placeholder {
    font-size: 11px;
  }

  .card-footer {
    justify-content: space-between;
    gap: 0;
    padding: 6px;
  }

  .card-footer :deep(.el-button) {
    min-height: 36px;
    margin-left: 0;
    padding: 0 4px;
    font-size: 12px;
  }
}
</style>
