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
          {{ summaryText }}
        </div>

        <van-empty
          v-if="list.length === 0"
          :description="MERGED_ORDER_EMPTY_TEXT"
          image-size="72"
        />

        <template v-else>
          <p class="merged-legend">
            {{ MERGED_ORDER_ROLE_HINT }}
          </p>

          <div class="merged-list">
            <div
              v-for="item in list"
              :key="item.id"
              class="merged-item"
              :class="{ 'is-master': item.role === 'master' }"
            >
              <div class="merged-item-head">
                <van-tag
                  :type="item.role === 'master' ? 'success' : 'default'"
                  :plain="item.role !== 'master'"
                  size="medium"
                >
                  {{ formatMergedOrderRoleLabel(item.role) }}
                </van-tag>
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
              <div
                v-if="!item.priceMasked"
                class="merged-item-row"
              >
                <span class="merged-item-label">佣金</span>
                <span class="merged-item-value">
                  {{ item.commissionAmount === null || item.commissionAmount === undefined ? '--' : `¥${Number(item.commissionAmount).toFixed(2)}` }}
                </span>
              </div>
              <div class="merged-item-row">
                <span class="merged-item-label">合并时间</span>
                <span class="merged-item-value">{{ mergedAtText(item) }}</span>
              </div>
            </div>
          </div>
        </template>
      </template>
    </div>
  </van-action-sheet>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { get } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import {
  MERGED_ORDER_EMPTY_TEXT,
  MERGED_ORDER_ROLE_HINT,
  formatMergedOrderRoleLabel,
  formatMergedOrderSourceLabel,
  formatMergedOrderSummary,
} from '@promo/shared/utils/constants'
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
const mergedCount = ref(0)
const totalCount = ref(0)

const summaryText = computed(() => formatMergedOrderSummary(totalCount.value, mergedCount.value))

// 主记录本身未被合并，合并时间显示「未合并」；被合并记录缺失时用占位符，避免出现异常值
const mergedAtText = (item: MergedOrderDetail): string => {
  if (item.role === 'master') return '未合并'
  return item.mergedAt ? formatTime(item.mergedAt) : '—'
}

const fetchMergedOrders = async () => {
  const order = props.order
  if (!order) {
    list.value = []
    mergedCount.value = 0
    totalCount.value = 0
    return
  }

  loading.value = true
  loadError.value = ''
  try {
    const res = await get<MergedOrderDetailResult>(`/orders/${order.id}/merged`)
    if (res.code === 0) {
      list.value = res.data?.list || []
      mergedCount.value = res.data?.mergedCount || 0
      totalCount.value = res.data?.totalCount || list.value.length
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
    mergedCount.value = 0
    totalCount.value = 0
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
  color: var(--danger);
}

.merged-summary {
  margin-bottom: 8px;
  font-size: 14px;
  color: var(--muted);
}

.merged-legend {
  margin: 0 0 12px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--faint);
}

.merged-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.merged-item {
  padding: 12px;
  background: var(--surface-2);
  border-radius: 10px;

  // 主记录（最终保留、参与审核）高亮并置顶，暗色主题下同样可辨识
  &.is-master {
    box-shadow: inset 3px 0 0 var(--success), inset 0 0 0 1px var(--success);
  }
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
  color: var(--ink);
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
  color: var(--faint);
}

.merged-item-value {
  flex: 1;
  min-width: 0;
  color: var(--ink);
  word-break: break-all;

  &.is-mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
  }
}
</style>
