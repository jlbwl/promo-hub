<template>
  <!-- 移动端统计明细卡片流：字段与桌面表格一一对应，受「列设置」开关控制 -->
  <div class="stat-detail-cards">
    <SkeletonList
      v-if="loading"
      :rows="3"
    />
    <div
      v-else-if="orders.length === 0"
      class="card-grid-empty"
    >
      暂无记录
    </div>
    <template v-else>
      <article
        v-for="(row, index) in orders"
        :key="row.id"
        class="stat-order-card"
      >
        <div class="card-header">
          <span class="card-index">{{ startIndex + index + 1 }}</span>
          <span
            v-if="visibleColumns.productName"
            class="card-title"
            :title="row.productName"
          >{{ row.productName || '-' }}</span>
          <el-tag
            :type="statusTagType(row.status)"
            size="small"
          >
            {{ statusText(row.status) }}
          </el-tag>
        </div>

        <div
          v-if="visibleColumns.productName && (row.optionLabel || row.fundAccount)"
          class="tag-row"
        >
          <el-tag
            v-if="row.optionLabel"
            size="small"
            type="info"
          >
            {{ row.optionLabel }}
          </el-tag>
          <el-tag
            v-if="row.fundAccount"
            size="small"
            type="primary"
            plain
          >
            {{ row.fundAccount }}
          </el-tag>
        </div>

        <div class="card-body">
          <div
            v-if="showAmount"
            class="info-row"
          >
            <span>推广费</span>
            <span class="info-value price">{{ displayProductPrice(row) }}</span>
          </div>
          <div
            v-if="visibleColumns.userName"
            class="info-row"
          >
            <span>用户姓名</span>
            <span class="info-value">{{ row.userName || '-' }}</span>
          </div>
          <div
            v-if="visibleColumns.userPhone"
            class="info-row"
          >
            <span>手机号</span>
            <span class="info-value">{{ maskPhone(row.userPhone) }}</span>
          </div>
          <div
            v-if="visibleColumns.managerName"
            class="info-row"
          >
            <span>渠道名称</span>
            <span class="info-value">{{ teamNameOf(row.managerId) }}</span>
          </div>
          <div
            v-if="visibleColumns.teamName"
            class="info-row"
          >
            <span>团队名称</span>
            <span class="info-value">{{ row.teamName || '--' }}</span>
          </div>
          <div
            v-if="visibleColumns.createdAt"
            class="info-row"
          >
            <span>做单时间</span>
            <span class="info-value">{{ formatTime(row.createdAt) }}</span>
          </div>
          <div
            v-if="showSettled"
            class="info-row"
          >
            <span>结算时间</span>
            <span class="info-value">{{ row.settledAt ? formatTime(row.settledAt) : '--' }}</span>
          </div>
          <div
            v-if="showReviewed"
            class="info-row"
          >
            <span>审核时间</span>
            <span class="info-value">{{ row.reviewedAt ? formatTime(row.reviewedAt) : '--' }}</span>
          </div>
          <div
            v-if="visibleColumns.auditResult"
            class="info-row"
          >
            <span>审核结果</span>
            <span
              class="info-value"
              :class="{ rejected: row.status === 'rejected' }"
            >{{ auditResultText(row) }}</span>
          </div>
        </div>
      </article>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { maskPhone, formatTime, statusTagType, statusText, getManagerTeamName, displayProductPrice, auditResultText } from '../utils'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import type { Manager, Order } from '@promo/shared/types'

const props = defineProps<{
  orders: Order[]
  managers: Manager[]
  /** 「列设置」的可见开关，卡片与表格共用同一份 */
  visibleColumns: Record<string, boolean>
  /** 当前明细的状态口径（''=全部，多状态用逗号分隔） */
  currentStatus: string
  /** 序号起始值：按分页偏移量计算 */
  startIndex: number
  loading: boolean
}>()

// 多状态合并视图（如已发放并入已驳回）
const isMergedView = computed(() => props.currentStatus.includes(','))
// 驳回明细不产生推广费，也不存在结算时间，与桌面表格的列口径保持一致
const showAmount = computed(() => props.visibleColumns.productPrice && props.currentStatus !== 'rejected')
const showSettled = computed(() => props.visibleColumns.settledAt && props.currentStatus !== 'rejected')
const showReviewed = computed(
  () => props.visibleColumns.reviewedAt && (props.currentStatus === 'rejected' || isMergedView.value),
)

// 根据经理 ID 获取渠道名称
const teamNameOf = (managerId: string) => getManagerTeamName(props.managers, managerId)
</script>

<style lang="scss" scoped>
.stat-detail-cards {
  min-height: 120px;
}

.stat-order-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
  border: 1px solid var(--el-border-color-light);
  border-radius: 10px;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.05);

  & + & {
    margin-top: 10px;
  }
}

.card-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.card-index {
  flex: none;
  min-width: 20px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
}

.card-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 15px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 12px 0;
}

.card-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px 12px;
}

.info-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.info-value {
  max-width: 62%;
  font-weight: 600;
  color: var(--el-text-color-primary);
  text-align: right;
  word-break: break-all;

  &.price {
    font-size: 16px;
    font-weight: 700;
    color: var(--el-color-danger);
  }

  &.rejected {
    color: var(--el-color-danger);
  }
}

.card-grid-empty {
  padding: 32px;
  font-size: 13px;
  text-align: center;
  color: var(--el-text-color-secondary);
}

// 断点与 useIsMobile 的 768px 判定对齐（本组件只在移动分支渲染）
@media (max-width: 768px) {
  .info-row {
    font-size: 12px;
  }

  .info-value.price {
    font-size: 15px;
  }
}
</style>
