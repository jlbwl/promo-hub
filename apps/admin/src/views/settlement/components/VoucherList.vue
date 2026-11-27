<template>
  <div
    v-if="vouchers.length"
    class="voucher-list"
  >
    <div
      v-for="item in vouchers"
      :key="item.id"
      class="voucher-item"
    >
      <div class="voucher-meta">
        <span class="voucher-name">{{ item.fileName }}</span>
        <div class="voucher-sub">
          <el-tag
            size="small"
            :type="item.scope === 'batch_funding' ? 'warning' : 'primary'"
            effect="plain"
          >
            {{ item.scope === 'batch_funding' ? '经理付款凭证' : '打款凭证' }}
          </el-tag>
          <el-tag
            v-if="item.reviewStatus !== 'pending'"
            size="small"
            :type="item.reviewStatus === 'approved' ? 'success' : 'danger'"
            effect="plain"
          >
            {{ item.reviewStatus === 'approved' ? '已通过' : '已驳回' }}
          </el-tag>
          <span class="voucher-time">{{ formatLedgerTime(item.uploadedAt) || '-' }}</span>
        </div>
      </div>
      <el-button
        text
        type="primary"
        :loading="downloadingId === item.id"
        @click="handleDownload(item)"
      >
        下载
      </el-button>
    </div>
  </div>
  <p
    v-else
    class="voucher-empty"
  >
    暂无凭证
  </p>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import type { SettlementVoucher } from '@promo/shared/types'
import { formatDate } from '@promo/shared/utils/helpers'
import { downloadVoucher, saveBlob } from '../api'
import { showSettlementError } from '../utils'

defineProps<{
  vouchers: SettlementVoucher[]
}>()

/** 时间展示统一按北京时间（接口返回 ISO 瞬时） */
const formatLedgerTime = (value: string | null | undefined): string =>
  value ? formatDate(value, 'YYYY-MM-DD HH:mm') : ''

const downloadingId = ref('')

// 凭证为私有文件，必须用鉴权接口取 blob，不能直接用 fileUrl
const handleDownload = async (voucher: SettlementVoucher) => {
  if (downloadingId.value) return
  downloadingId.value = voucher.id
  try {
    const blob = await downloadVoucher(voucher.id)
    saveBlob(blob, voucher.fileName || '凭证')
  } catch (error) {
    showSettlementError(error, '凭证下载失败')
  } finally {
    downloadingId.value = ''
  }
}
</script>

<style lang="scss" scoped>
.voucher-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.voucher-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  background: #fafafa;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}

.voucher-meta {
  min-width: 0;
}

.voucher-name {
  display: block;
  overflow: hidden;
  font-size: 13px;
  color: #303133;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.voucher-sub {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}

.voucher-time {
  font-size: 12px;
  color: #909399;
}

.voucher-empty {
  margin: 0;
  font-size: 13px;
  color: #909399;
}
</style>
