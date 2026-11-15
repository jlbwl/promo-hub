<template>
  <!-- 移动端卡片视图：字段与桌面表格一一对应，操作全部可达 -->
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
      <div
        v-for="row in data"
        :key="row.id"
        class="order-card"
      >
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
          </div>
          <el-tag
            :type="statusTagType(row.status)"
            size="small"
          >
            {{ statusText(row.status) }}
          </el-tag>
        </div>

        <div class="card-body">
          <div
            v-if="row.fundAccount || isMergedOrder(row)"
            class="tag-row"
          >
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

        <div class="card-footer">
          <el-button
            text
            type="warning"
            size="small"
            @click="emit('edit-team', row)"
          >
            修改团队名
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
      </div>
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
import { isMergedOrder, formatMergedOrderTag } from '@promo/shared/utils/constants'
import { maskPhone, formatTime, statusTagType, statusText, getManagerTeamName, displayProductPrice, auditResultText } from '../utils'
import type { Manager, Order } from '@promo/shared/types'
import SkeletonList from '../../../components/SkeletonList.vue'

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
  'edit-team': [row: Order]
  delete: [row: Order]
  'show-merged': [row: Order]
}>()

// 根据经理 ID 获取渠道名称
const teamNameOf = (managerId: string) => getManagerTeamName(props.managers, managerId)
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

.order-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
  border: 1px solid var(--el-border-color-light);
  border-radius: 12px;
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

.card-footer {
  display: flex;
  justify-content: flex-end;
  gap: 4px;
  padding: 8px 15px;
  background: var(--el-fill-color-light);
  border-top: 1px solid var(--el-border-color-lighter);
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
