<template>
  <!-- 移动端卡片视图：字段与桌面表格一一对应，操作收进左滑菜单 -->
  <div
    v-loading="loading && data.length > 0"
    class="order-card-list"
  >
    <SkeletonList
      v-if="loading && data.length === 0"
      :rows="3"
    />
    <div
      v-else-if="data.length === 0"
      class="card-grid-empty"
    >
      暂无佣金订单
    </div>
    <div
      v-else
      class="order-grid"
    >
      <SwipeActionCell
        v-for="row in data"
        :key="row.id"
        class="order-swipe-cell"
        :data-order-id="row.id"
        :open="openOrderId === row.id"
        @update:open="handleSwipeOpen(row, $event)"
      >
        <div class="order-card">
          <div class="card-header">
            <div class="card-title">
              <span class="product-name">{{ row.productName || '-' }}</span>
              <el-tag
                v-if="row.optionLabel"
                size="small"
                type="info"
              >
                {{ row.optionLabel }}
              </el-tag>
              <el-tag
                v-if="row.isCompoundCode"
                size="small"
                type="warning"
                effect="plain"
              >
                复合码
              </el-tag>
            </div>
            <el-tag
              :type="statusTagType(row.status)"
              size="small"
            >
              {{ statusText(row.status) }}
            </el-tag>
          </div>

          <div class="card-body">
            <div class="tag-row">
              <!-- 已交单标记：只读展示，交单入口在用户端「交单」页 -->
              <el-tag
                size="small"
                :type="row.submitted ? 'warning' : 'info'"
                :effect="row.submitted ? 'dark' : 'plain'"
              >
                {{ row.submitted ? '已交单' : '未交单' }}
              </el-tag>
              <!-- 已收单标记：只读展示，维护入口在「每日收单」页 -->
              <el-tag
                size="small"
                :type="row.received ? 'success' : 'info'"
                :effect="row.received ? 'dark' : 'plain'"
              >
                {{ row.received ? '已收单' : '未收单' }}
              </el-tag>
              <el-tag
                v-if="row.fundAccount"
                size="small"
                type="primary"
                plain
              >
                {{ row.fundAccount }}
              </el-tag>
              <!-- 已合并去重：可点击查看被合并的原始记录（只读） -->
              <button
                v-if="isMergedOrder(row)"
                type="button"
                class="merged-tag"
                @click="emit('show-merged', row)"
              >
                <el-tag
                  size="small"
                  type="success"
                >
                  {{ formatMergedOrderTag(row.mergedCount) }}
                </el-tag>
              </button>
            </div>

            <div class="info-row">
              <span>推广费</span>
              <span class="info-value price">{{ displayProductPrice(row) }}</span>
            </div>
            <div class="info-row">
              <span>客户姓名</span>
              <span class="info-value">{{ row.userName || '-' }}</span>
            </div>
            <div class="info-row">
              <span>手机号</span>
              <span class="info-value">{{ maskPhone(row.userPhone) }}</span>
            </div>
            <div class="info-row">
              <span>渠道名称</span>
              <span class="info-value">{{ teamNameOf(row.managerId) }}</span>
            </div>
            <div class="info-row">
              <span>团队名称</span>
              <span class="info-value">{{ row.teamName || '--' }}</span>
            </div>
            <!-- 券商备注：仅复合码订单展示，非复合码订单不占位 -->
            <div
              v-if="compoundRemarkText(row)"
              class="info-row"
            >
              <span>券商备注</span>
              <span
                class="info-value"
                :title="compoundRemarkText(row)"
              >{{ compoundRemarkText(row) }}</span>
            </div>
            <div class="info-row">
              <span>审核结果</span>
              <span
                class="info-value"
                :class="{ rejected: row.status === 'rejected' }"
              >{{ auditResultText(row) }}</span>
            </div>
            <div class="info-row">
              <span>做单时间</span>
              <span class="info-value">{{ formatTime(row.createdAt) }}</span>
            </div>
            <div class="info-row">
              <span>发放日期</span>
              <span class="info-value">{{ row.settledAt ? formatTime(row.settledAt) : '--' }}</span>
            </div>
          </div>
        </div>

        <!-- 左滑菜单只承载本页真实可执行的操作：删除 -->
        <template #actions>
          <button
            type="button"
            class="swipe-action is-danger"
            @click="handleDelete(row)"
          >
            删除
          </button>
        </template>
      </SwipeActionCell>
    </div>

    <!-- 分页：沿用移动端形态（隐藏每页条数与跳页） -->
    <div class="pagination-container">
      <span class="pagination-total">共 {{ total }} 条</span>
      <el-pagination
        :current-page="page"
        :page-size="pageSize"
        :page-sizes="[10, 20, 50]"
        :total="total"
        layout="prev, pager, next"
        :pager-count="5"
        size="small"
        background
        @update:current-page="emit('update:page', $event)"
        @update:page-size="emit('update:pageSize', $event)"
        @size-change="emit('page-change')"
        @current-change="emit('page-change')"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { isMergedOrder, formatMergedOrderTag } from '@promo/shared/utils/constants'
import { maskPhone, formatTime, statusTagType, statusText, getManagerTeamName, displayProductPrice, auditResultText, compoundRemarkText } from '../utils'
import type { Manager, Order } from '@promo/shared/types'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import SwipeActionCell from '@promo/shared/components/SwipeActionCell.vue'

const props = defineProps<{
  loading: boolean
  data: Order[]
  managers: Manager[]
  total: number
  page: number
  pageSize: number
}>()

const emit = defineEmits<{
  'update:page': [value: number]
  'update:pageSize': [value: number]
  'page-change': []
  delete: [row: Order]
  'show-merged': [row: Order]
}>()

// 根据经理 ID 获取渠道名称
const teamNameOf = (managerId: string) => getManagerTeamName(props.managers, managerId)

// 左滑操作：同一时刻只允许一张卡片展开
const openOrderId = ref<string | null>(null)

const handleSwipeOpen = (row: Order, open: boolean) => {
  if (open) {
    openOrderId.value = row.id
  } else if (openOrderId.value === row.id) {
    openOrderId.value = null
  }
}

// 点击删除先收起菜单，再触发页面原有删除确认逻辑
const handleDelete = (row: Order) => {
  openOrderId.value = null
  emit('delete', row)
}
</script>

<style lang="scss" scoped>
.order-card-list {
  min-height: 180px;
}

.order-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
}

// 圆角由 SwipeActionCell 根节点统一裁切：卡片自带圆角会在左滑展开时
// 露出右侧圆角边缘，与操作按钮之间形成断层漏底
.order-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
  border: 1px solid var(--el-border-color-light);
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.05);
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 15px;
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.product-name {
  overflow: hidden;
  font-size: 15px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  padding: 12px 15px;
}

.tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  padding-bottom: 4px;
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
  padding: 40px;
  text-align: center;
  color: var(--el-text-color-secondary);
}

.pagination-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 16px;

  .pagination-total {
    font-size: 12px;
    color: #909399;
  }
}

// 「已合并去重」标签可点击：保留 el-tag 视觉，按钮只做点击热区
.merged-tag {
  display: inline-flex;
  padding: 0;
  font: inherit;
  line-height: 1;
  color: inherit;
  cursor: pointer;
  background: none;
  border: 0;

  &:focus-visible {
    outline: 2px solid var(--el-color-success, #67c23a);
    outline-offset: 2px;
    border-radius: 4px;
  }
}
</style>
