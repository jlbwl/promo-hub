<template>
  <!-- ===== 移动端：卡片列表 + 分页，替代横向滚动的多列表格 ===== -->
  <div
    v-if="isMobile"
    ref="listRef"
    class="order-cards"
  >
    <!-- 首屏骨架：与其它列表页共用统一加载态 -->
    <SkeletonList
      v-if="firstLoading"
      variant="text"
    />

    <!-- 首屏失败：整块给出可重试反馈 -->
    <div
      v-if="loadError && !data.length && !loading"
      class="load-feedback"
    >
      <p class="load-feedback-text">
        {{ loadError }}
      </p>
      <el-button
        type="primary"
        @click="emit('retry')"
      >
        重新加载
      </el-button>
    </div>

    <!-- 已有数据时的失败提示，保留列表并允许重试 -->
    <div
      v-if="loadError && data.length > 0"
      class="load-feedback is-inline"
    >
      <span class="load-feedback-text">{{ loadError }}</span>
      <el-button
        type="primary"
        plain
        size="small"
        @click="emit('retry')"
      >
        重试
      </el-button>
    </div>

    <!-- 移动端排序入口：与桌面表头同一套服务端排序，第三项回到默认做单时间倒序 -->
    <div
      v-if="!firstLoading"
      class="card-sort-bar"
    >
      <span class="sort-label">排序</span>
      <el-select
        :model-value="mobileSortValue"
        class="sort-select"
        size="small"
        aria-label="列表排序"
        @change="handleMobileSortChange"
      >
        <el-option
          label="默认（做单时间倒序）"
          value=""
        />
        <el-option
          label="用户姓名 升序"
          value="userName-asc"
        />
        <el-option
          label="用户姓名 降序"
          value="userName-desc"
        />
      </el-select>
    </div>

    <SwipeActionCell
      v-for="row in data"
      :key="row.id"
      class="order-swipe-cell"
      :data-order-id="row.id"
      :open="openOrderId === row.id"
      :disabled="row.status !== 'pending'"
      @update:open="value => handleSwipeOpen(row, value)"
    >
      <!-- 卡片信息层级对齐用户端佣金记录：左侧标题/辅助信息，右侧金额/状态 -->
      <article class="order-card">
        <div class="card-main">
          <div class="card-left">
            <h4 class="card-title">
              <span class="card-title-text">{{ row.productName }}</span>
              <el-tag
                v-if="row.optionLabel"
                size="small"
                type="info"
                effect="plain"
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
              <!-- 已合并去重：可点击查看被合并的原始记录（只读） -->
              <button
                v-if="isMergedOrder(row)"
                type="button"
                class="merged-tag"
                @click.stop="emit('show-merged', row)"
              >
                <el-tag
                  size="small"
                  type="success"
                >
                  {{ formatMergedOrderTag(row.mergedCount) }}
                </el-tag>
              </button>
            </h4>
            <div
              v-if="row.userName || row.userPhone"
              class="card-user"
            >
              <span v-if="row.userName">姓名：{{ row.userName }}</span>
              <span v-if="row.userPhone">手机：{{ maskPhone(row.userPhone) }}</span>
            </div>
            <span class="card-time">{{ formatTime(row.createdAt) }}</span>
            <span
              v-if="row.remark"
              class="card-remark"
            >备注：{{ row.remark }}</span>
            <span
              v-if="row.status === 'rejected'"
              class="card-reject"
            >驳回原因：{{ auditResultText(row) }}</span>
            <span
              v-else-if="row.settledAt"
              class="card-settled"
            >发放：{{ formatTime(row.settledAt) }}</span>
          </div>
          <div class="card-right">
            <span class="card-price">{{ displayProductPrice(row) }}</span>
            <el-tag
              :type="statusTagType(row.status)"
              size="small"
              round
            >
              {{ statusText(row.status) }}
            </el-tag>
          </div>
        </div>

        <BottomActionBar
          v-if="row.status === 'approved'"
        >
          <el-button
            type="primary"
            @click="emit('add-to-payment', row)"
          >
            添加到待发放
          </el-button>
        </BottomActionBar>
      </article>

      <!-- 待审核订单的左滑审核入口（44px 以上触控高度） -->
      <template #actions>
        <button
          type="button"
          class="swipe-action is-success"
          @click="handleAuditAction(row, 'approve')"
        >
          审核通过
        </button>
        <button
          type="button"
          class="swipe-action is-danger"
          @click="handleAuditAction(row, 'reject')"
        >
          驳回
        </button>
      </template>
    </SwipeActionCell>

    <p
      v-if="!loading && !loadError && data.length === 0"
      class="card-empty"
    >
      {{ onlyDuplicate ? '当前筛选条件下没有已合并去重的订单' : '暂无数据' }}
    </p>

    <!-- 移动端分页：总条数与每页条数单独一行，页码单独一行，窄屏下互不挤压 -->
    <div
      v-if="total > 0"
      class="pagination-container pagination-container--mobile"
    >
      <div class="pagination-meta">
        <span class="pagination-total">共 {{ total }} 条</span>
        <el-select
          :model-value="pageSize"
          class="page-size-select"
          size="small"
          aria-label="每页条数"
          @change="handleMobileSizeChange"
        >
          <el-option
            v-for="size in PAGE_SIZE_OPTIONS"
            :key="size"
            :label="`${size}条/页`"
            :value="size"
          />
        </el-select>
      </div>
      <el-pagination
        :current-page="page"
        :page-size="pageSize"
        :total="total"
        :pager-count="5"
        size="small"
        background
        layout="prev, pager, next"
        @current-change="handleMobilePageChange"
      />
    </div>
  </div>

  <!-- ===== 桌面端：保持原数据表格与分页 ===== -->
  <template v-else>
    <el-table
      v-loading="loading"
      :data="data"
      :default-sort="defaultSort"
      :empty-text="onlyDuplicate ? '当前筛选条件下没有已合并去重的订单' : '暂无数据'"
      border
      stripe
      style="width: 100%;"
      @sort-change="emit('sort-change', $event)"
    >
      <el-table-column
        prop="productName"
        label="产品名称"
        min-width="180"
        show-overflow-tooltip
      >
        <template #default="{ row }">
          <span>{{ row.productName }}</span>
          <el-tag
            v-if="row.optionLabel"
            size="small"
            type="info"
            style="margin-left: 6px;"
          >
            {{ row.optionLabel }}
          </el-tag>
          <el-tag
            v-if="row.isCompoundCode"
            size="small"
            type="warning"
            effect="plain"
            style="margin-left: 6px;"
          >
            复合码
          </el-tag>
          <!-- 已合并去重：可点击查看被合并的原始记录（只读） -->
          <button
            v-if="isMergedOrder(row)"
            type="button"
            class="merged-tag"
            style="margin-left: 6px;"
            @click.stop="emit('show-merged', row)"
          >
            <el-tag
              size="small"
              type="success"
            >
              {{ formatMergedOrderTag(row.mergedCount) }}
            </el-tag>
          </button>
        </template>
      </el-table-column>
      <el-table-column
        prop="remark"
        label="备注"
        min-width="160"
        show-overflow-tooltip
      >
        <template #default="{ row }">
          <span>{{ row.remark || '--' }}</span>
        </template>
      </el-table-column>
      <el-table-column
        prop="userName"
        label="用户姓名"
        width="120"
        sortable="custom"
        :sort-orders="USER_NAME_SORT_ORDERS"
        show-overflow-tooltip
      >
        <template #default="{ row }">
          <span>{{ row.userName }}</span>
        </template>
      </el-table-column>
      <el-table-column
        prop="userPhone"
        label="手机号"
        width="130"
        show-overflow-tooltip
      >
        <template #default="{ row }">
          <span>{{ maskPhone(row.userPhone) }}</span>
        </template>
      </el-table-column>
      <el-table-column
        prop="productPrice"
        label="推广费"
        width="100"
        align="right"
      >
        <template #default="{ row }">
          <span style="font-weight: 500;">{{ displayProductPrice(row) }}</span>
        </template>
      </el-table-column>
      <el-table-column
        prop="status"
        label="状态"
        width="100"
        align="center"
      >
        <template #default="{ row }">
          <el-tag :type="statusTagType(row.status)">
            {{ statusText(row.status) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column
        label="做单时间"
        width="170"
        align="center"
      >
        <template #default="{ row }">
          {{ formatTime(row.createdAt) }}
        </template>
      </el-table-column>
      <el-table-column
        label="审核结果"
        width="120"
        show-overflow-tooltip
      >
        <template #default="{ row }">
          <span :style="row.status === 'rejected' ? 'color: #f56c6c;' : ''">{{ auditResultText(row) }}</span>
        </template>
      </el-table-column>
      <el-table-column
        prop="settledAt"
        label="发放日期"
        width="170"
        align="center"
      >
        <template #default="{ row }">
          <span>{{ row.settledAt ? formatTime(row.settledAt) : '--' }}</span>
        </template>
      </el-table-column>
      <el-table-column
        label="操作"
        width="200"
        align="center"
        fixed="right"
      >
        <template #default="{ row }">
          <div class="table-actions">
            <template v-if="row.status === 'pending'">
              <el-button
                type="success"
                text
                size="small"
                @click="emit('approve', row)"
              >
                审核通过
              </el-button>
              <el-button
                type="danger"
                text
                size="small"
                @click="emit('reject', row)"
              >
                驳回
              </el-button>
            </template>
            <template v-else-if="row.status === 'approved'">
              <el-button
                type="primary"
                text
                size="small"
                @click="emit('add-to-payment', row)"
              >
                添加到待发放
              </el-button>
            </template>
            <template v-else>
              <span style="color: #909399; font-size: 13px;">--</span>
            </template>
          </div>
        </template>
      </el-table-column>
    </el-table>

    <div class="pagination-container">
      <el-pagination
        :current-page="page"
        :page-size="pageSize"
        :page-sizes="PAGE_SIZE_OPTIONS"
        :total="total"
        layout="total, sizes, prev, pager, next, jumper"
        background
        @update:current-page="emit('update:page', $event)"
        @size-change="handleSizeChange"
        @current-change="emit('page-change')"
      />
    </div>
  </template>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { isMergedOrder, formatMergedOrderTag } from '@promo/shared/utils/constants'
import { maskPhone, formatTime, statusTagType, statusText, displayProductPrice, auditResultText } from '../utils'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import BottomActionBar from '@/components/BottomActionBar.vue'
import SwipeActionCell from '@promo/shared/components/SwipeActionCell.vue'
import type { Order } from '@promo/shared/types'

const props = defineProps<{
  loading: boolean
  data: Order[]
  total: number
  page: number
  pageSize: number
  onlyDuplicate: boolean
  /** 姓名排序方向：'' 表示默认排序（服务端按做单时间倒序） */
  sortOrder?: '' | 'asc' | 'desc'
  /** 列表加载失败提示（移动端展示），空字符串表示无错误 */
  loadError?: string
}>()

const emit = defineEmits<{
  'update:page': [value: number]
  'update:pageSize': [value: number]
  'page-change': []
  'page-size-change': []
  'sort-change': [payload: { prop: string; order: 'ascending' | 'descending' | null }]
  retry: []
  approve: [row: Order]
  reject: [row: Order]
  'add-to-payment': [row: Order]
  'show-merged': [row: Order]
}>()

const { isMobile } = useIsMobile()

// 每页条数选项：与后台其他列表的切换文案（X条/页）保持一致
const PAGE_SIZE_OPTIONS = [10, 30, 50]

// 姓名列三态排序：升序 → 降序 → 取消（取消即回到默认做单时间倒序）
const USER_NAME_SORT_ORDERS: Array<'ascending' | 'descending' | null> = ['ascending', 'descending', null]

// 从移动端切回桌面端时，用当前排序状态初始化表头箭头
const defaultSort = computed<{ prop: string; order: 'ascending' | 'descending' } | undefined>(() => {
  if (!props.sortOrder) return undefined
  return {
    prop: 'userName',
    order: props.sortOrder === 'asc' ? 'ascending' : 'descending',
  }
})

// 移动端排序下拉的当前值：与桌面表头共享同一份排序状态
const mobileSortValue = computed(() => (props.sortOrder ? `userName-${props.sortOrder}` : ''))

const handleMobileSortChange = (value: string) => {
  const order = value === 'userName-asc'
    ? 'ascending'
    : value === 'userName-desc'
      ? 'descending'
      : null
  emit('sort-change', { prop: 'userName', order })
  scrollListToTop()
}

// 切换每页条数：先同步 pageSize，再由父级重置到第一页并刷新列表
const handleSizeChange = (size: number) => {
  emit('update:pageSize', size)
  emit('page-size-change')
}

// 移动端切换每页条数：额外回到列表顶部
const handleMobileSizeChange = (size: number) => {
  handleSizeChange(size)
  scrollListToTop()
}

// 首屏加载中（移动端展示骨架卡片）
const firstLoading = computed(() => props.loading && props.data.length === 0)

// 左滑审核：同一时刻只允许一张卡片展开
const openOrderId = ref<string | null>(null)

const handleSwipeOpen = (row: Order, open: boolean) => {
  if (open) {
    openOrderId.value = row.id
  } else if (openOrderId.value === row.id) {
    openOrderId.value = null
  }
}

// 审核入口复用父级原有逻辑（通过需确认、驳回需填写原因）
const handleAuditAction = (row: Order, action: 'approve' | 'reject') => {
  openOrderId.value = null
  if (action === 'approve') {
    emit('approve', row)
    return
  }
  emit('reject', row)
}

// 移动端翻页：更新页码后重新拉取，并回到列表顶部
const listRef = ref<HTMLElement | null>(null)

const handleMobilePageChange = (nextPage: number) => {
  emit('update:page', nextPage)
  emit('page-change')
  scrollListToTop()
}

// 移动端滚动容器是布局里的 .mobile-main，回到顶部避免翻页后停在半截
const scrollListToTop = () => {
  const scroller = listRef.value?.closest('.mobile-main')
  if (scroller) {
    scroller.scrollTo({ top: 0 })
    return
  }
  window.scrollTo({ top: 0 })
}
</script>

<style lang="scss" scoped>
.pagination-container {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

/* ===== 移动端卡片列表 ===== */
.order-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 120px;
}

// 左滑容器圆角由组件统一裁切，卡片自身描边保留在 .order-card；
// 卡片不得再写 border-radius：左滑展开时会露出右侧圆角边缘，与操作按钮之间形成断层漏底
.order-card {
  padding: 12px 14px;
  background-color: #ffffff;
  border: 1px solid #ebeef5;

  .card-main {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .card-left {
    flex: 1;
    min-width: 0;
  }

  .card-title {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin: 0 0 6px;
    font-size: 15px;
    font-weight: 600;
    line-height: 1.4;
    color: #303133;
  }

  .card-title-text {
    min-width: 0;
    max-width: 100%;
    word-break: break-all;
  }

  .card-user {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 8px;
    margin-bottom: 4px;
    font-size: 12px;
    line-height: 1.4;
    color: #909399;
  }

  .card-time {
    display: block;
    font-size: 12px;
    line-height: 1.4;
    color: #a8abb2;
  }

  /* 收单备注：管理后台为复合码订单补充的子任务名称 */
  .card-remark {
    display: block;
    margin-top: 2px;
    font-size: 12px;
    line-height: 1.4;
    color: #606266;
    word-break: break-all;
  }

  .card-reject {
    display: block;
    margin-top: 4px;
    font-size: 12px;
    line-height: 1.4;
    color: #f56c6c;
    word-break: break-all;
  }

  .card-settled {
    display: block;
    margin-top: 4px;
    font-size: 12px;
    line-height: 1.4;
    color: #909399;
  }

  .card-right {
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;
    max-width: 45%;
  }

  .card-price {
    font-size: 16px;
    font-weight: 600;
    line-height: 1.2;
    color: #303133;
    font-variant-numeric: tabular-nums;
    text-align: right;
    word-break: break-all;
  }
}

.card-empty {
  padding: 40px 0;
  font-size: 14px;
  color: #909399;
  text-align: center;
}

/* 移动端排序入口：与卡片同宽，右侧下拉展示当前排序 */
.card-sort-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  background-color: #ffffff;
  border: 1px solid #ebeef5;
  border-radius: 8px;

  .sort-label {
    flex: none;
    font-size: 13px;
    color: #606266;
  }

  .sort-select {
    width: 168px;
  }
}

// 首屏加载失败反馈（移动端）
.load-feedback {
  padding: 32px 16px;
  text-align: center;
  background: #ffffff;
  border-radius: 12px;

  .load-feedback-text {
    margin-bottom: 12px;
    font-size: 14px;
    line-height: 20px;
    color: #909399;
  }

  &.is-inline {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 12px;
    background: #fef0f0;

    .load-feedback-text {
      margin-bottom: 0;
      font-size: 13px;
      color: #f56c6c;
      text-align: left;
    }
  }
}

// 移动端分页：总条数/每页条数一行、页码一行，320px 下互不挤压
.pagination-container--mobile {
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  padding-bottom: 4px;

  :deep(.el-pagination) {
    flex-wrap: nowrap;
    white-space: nowrap;
    column-gap: 2px;
  }

  // 收窄翻页按钮与页码间距，保证 320px 下「5 个页码位」单行放下
  :deep(.btn-prev),
  :deep(.btn-next) {
    margin-left: 0;
    margin-right: 0;
  }

  :deep(.el-pager li) {
    margin: 0 2px;
  }

  .pagination-meta {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;

    .pagination-total {
      font-size: 12px;
      color: #909399;
      white-space: nowrap;
    }

    .page-size-select {
      width: 104px;
    }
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
