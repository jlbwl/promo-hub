<template>
  <!-- 合并前原始记录（只读底账）：不提供审核/删除/还原等任何写操作 -->
  <van-action-sheet
    :show="show"
    title="合并前原始记录"
    cancel-text="关闭"
    class="merged-orders-sheet"
    @update:show="emit('update:show', $event)"
  >
    <!-- 内容放默认插槽：__content 自带 max-height: 80% + overflow-y: auto，
         长列表在弹层内部滚动，不会被底部 Tabbar 遮挡 -->
    <div class="merged-sheet-content">
      <div
        v-if="loading"
        class="merged-state"
      >
        <van-loading
          size="24"
          vertical
        >
          加载中...
        </van-loading>
      </div>

      <div
        v-else-if="loadError"
        class="merged-state"
      >
        <p class="merged-error-text">
          {{ loadError }}
        </p>
        <van-button
          size="small"
          type="primary"
          plain
          @click="fetchMergedOrders"
        >
          重试
        </van-button>
      </div>

      <template v-else>
        <div class="merged-summary">
          共合并 <strong>{{ list.length }}</strong> 条
        </div>

        <van-empty
          v-if="list.length === 0"
          :description="MERGED_ORDER_EMPTY_TEXT"
          image-size="72"
        />

        <div
          v-else
          class="merged-list"
        >
          <div
            v-for="item in list"
            :key="item.id"
            class="merged-item"
          >
            <div class="merged-item-head">
              <span class="merged-item-title">{{ item.productName || '未命名产品' }}</span>
              <van-tag
                v-if="item.optionLabel"
                type="primary"
                plain
                size="medium"
              >
                {{ item.optionLabel }}
              </van-tag>
              <van-tag
                :type="statusType(item.originalStatus)"
                size="medium"
              >
                {{ statusLabel(item.originalStatus) }}
              </van-tag>
            </div>

            <div class="merged-item-row">
              <span class="merged-item-label">单号</span>
              <span class="merged-item-value is-mono">{{ item.id }}</span>
            </div>
            <div class="merged-item-row">
              <span class="merged-item-label">下单时间</span>
              <span class="merged-item-value">{{ formatTime(item.createdAt) }}</span>
            </div>
            <div class="merged-item-row">
              <span class="merged-item-label">来源</span>
              <span class="merged-item-value">{{ formatMergedOrderSourceLabel(item.source) }}</span>
            </div>
            <div class="merged-item-row">
              <span class="merged-item-label">客户</span>
              <span class="merged-item-value">
                {{ item.userName || '--' }} · {{ item.userPhone ? maskPhone(item.userPhone) : '--' }}
              </span>
            </div>
            <div class="merged-item-row">
              <span class="merged-item-label">佣金</span>
              <span class="merged-item-value">
                {{ item.commissionAmount === null || item.commissionAmount === undefined ? '--' : `¥${Number(item.commissionAmount).toFixed(2)}` }}
              </span>
            </div>
            <div class="merged-item-row">
              <span class="merged-item-label">合并时间</span>
              <span class="merged-item-value">{{ item.mergedAt ? formatTime(item.mergedAt) : '--' }}</span>
            </div>
          </div>
        </div>
      </template>
    </div>
  </van-action-sheet>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { get } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { MERGED_ORDER_EMPTY_TEXT, formatMergedOrderSourceLabel } from '@promo/shared/utils/constants'
import { formatTime, maskPhone, statusLabel, statusType } from '../utils'
import type { MergedOrderDetail, MergedOrderDetailResult, Order } from '@promo/shared/types'

const props = defineProps<{
  show: boolean
  order: Order | null
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
}>()

const loading = ref(false)
const loadError = ref('')
const list = ref<MergedOrderDetail[]>([])

const fetchMergedOrders = async () => {
  const order = props.order
  if (!order) {
    list.value = []
    return
  }

  loading.value = true
  loadError.value = ''
  try {
    const res = await get<MergedOrderDetailResult>(`/orders/${order.id}/merged`)
    if (res.code === 0) {
      list.value = res.data?.list || []
    } else {
      loadError.value = res.message || '加载失败'
    }
  } catch (error) {
    loadError.value = getErrorMessage(error, '加载失败')
  } finally {
    loading.value = false
  }
}

// 打开或切换主记录时重新拉取；关闭时不做请求
watch(
  () => [props.show, props.order?.id] as const,
  ([visible]) => {
    if (!visible) return
    list.value = []
    void fetchMergedOrders()
  },
  { immediate: true }
)
</script>

<style scoped lang="scss">
.merged-sheet-content {
  padding: 0 16px calc(16px + env(safe-area-inset-bottom));
}

.merged-state {
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: center;
  padding: 24px 0;
}

.merged-error-text {
  margin: 0;
  font-size: 14px;
  color: #ee0a24;
}

.merged-summary {
  margin-bottom: 12px;
  font-size: 14px;
  color: #646566;

  strong {
    font-size: 16px;
    color: #323233;
  }
}

.merged-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.merged-item {
  padding: 12px;
  background: #f7f8fa;
  border-radius: 10px;
}

.merged-item-head {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-bottom: 8px;
}

.merged-item-title {
  max-width: 100%;
  font-size: 15px;
  font-weight: 600;
  color: #323233;
  word-break: break-all;
}

.merged-item-row {
  display: flex;
  gap: 10px;
  margin-top: 4px;
  font-size: 13px;
  line-height: 1.5;
}

.merged-item-label {
  flex: none;
  width: 64px;
  color: #969799;
}

.merged-item-value {
  flex: 1;
  min-width: 0;
  color: #323233;
  word-break: break-all;

  &.is-mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
  }
}
</style>
