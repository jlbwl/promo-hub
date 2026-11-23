<template>
  <!-- 合并前原始记录（只读底账）：不提供审核/删除/还原等任何写操作 -->
  <el-dialog
    :model-value="modelValue"
    :title="dialogTitle"
    :width="isMobile ? '100%' : '720px'"
    :fullscreen="isMobile"
    append-to-body
    destroy-on-close
    class="merged-orders-dialog"
    body-class="merged-orders-body"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="merged-orders">
      <div
        v-if="loading"
        class="merged-state"
      >
        <el-skeleton
          :rows="4"
          animated
        />
      </div>

      <div
        v-else-if="loadError"
        class="merged-state"
      >
        <el-alert
          type="error"
          :closable="false"
          show-icon
          :title="loadError"
        />
        <el-button
          type="primary"
          plain
          size="small"
          @click="fetchMergedOrders"
        >
          重试
        </el-button>
      </div>

      <template v-else>
        <div class="merged-summary">
          {{ summaryText }}
        </div>

        <el-empty
          v-if="list.length === 0"
          :description="MERGED_ORDER_EMPTY_TEXT"
          :image-size="72"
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
                <el-tag
                  size="small"
                  :type="item.role === 'master' ? 'success' : 'info'"
                  :effect="item.role === 'master' ? 'dark' : 'plain'"
                >
                  {{ formatMergedOrderRoleLabel(item.role) }}
                </el-tag>
                <span class="merged-item-title">{{ item.productName || '未命名产品' }}</span>
                <el-tag
                  v-if="item.optionLabel"
                  size="small"
                  type="info"
                  effect="plain"
                >
                  {{ item.optionLabel }}
                </el-tag>
                <el-tag
                  size="small"
                  :type="statusTagType(item.originalStatus)"
                >
                  {{ statusText(item.originalStatus) }}
                </el-tag>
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
                <span class="merged-item-value">{{ mergedAtText(item) }}</span>
              </div>
            </div>
          </div>
        </template>
      </template>
    </div>
  </el-dialog>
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
import { formatTime, maskPhone, statusTagType, statusText } from '../utils'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import type { MergedOrderDetail, MergedOrderDetailResult, Order } from '@promo/shared/types'

const props = defineProps<{
  modelValue: boolean
  order: Order | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const { isMobile } = useIsMobile()

const loading = ref(false)
const loadError = ref('')
const list = ref<MergedOrderDetail[]>([])
const mergedCount = ref(0)
const totalCount = ref(0)

const dialogTitle = computed(() => {
  const name = props.order?.productName
  return name ? `合并前原始记录 · ${name}` : '合并前原始记录'
})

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
  () => [props.modelValue, props.order?.id] as const,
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
.merged-orders {
  max-height: 68vh;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}

.merged-state {
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: center;
  padding: 12px 0;
}

.merged-summary {
  margin-bottom: 8px;
  font-size: 14px;
  color: #606266;
}

.merged-legend {
  margin: 0 0 12px;
  font-size: 12px;
  line-height: 1.5;
  color: #909399;
}

.merged-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.merged-item {
  padding: 12px 14px;
  background: #fafafa;
  border: 1px solid #ebeef5;
  border-radius: 10px;

  // 主记录（最终保留、参与审核）高亮并置顶，便于一眼区分
  &.is-master {
    background: #f0f9eb;
    border-color: #c2e7b0;
    box-shadow: inset 3px 0 0 #67c23a;
  }
}

.merged-item-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}

.merged-item-title {
  min-width: 0;
  max-width: 100%;
  font-size: 15px;
  font-weight: 600;
  color: #303133;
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
  color: #909399;
}

.merged-item-value {
  flex: 1;
  min-width: 0;
  color: #303133;
  word-break: break-all;

  &.is-mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
  }
}

// 移动端全屏：内容区独立滚动，避免长列表把弹窗撑出屏幕
:deep(.merged-orders-body) {
  padding-top: 4px;
}

@media (max-width: 768px) {
  .merged-orders {
    // 全屏弹窗：扣掉标题栏与内边距，长列表在弹窗内部滚动；
    // 高度用 dvh 跟随可视视口（iOS 地址栏/键盘变化），并垫掉底部安全区
    max-height: calc(100vh - 92px);
    max-height: calc(100dvh - 92px - env(safe-area-inset-bottom, 0px));
  }
}
</style>
