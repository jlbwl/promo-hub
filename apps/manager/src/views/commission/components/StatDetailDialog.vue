<template>
  <!-- ====== 通用数据查看模态框：移动端全屏 + 卡片列表，服务端分页 ====== -->
  <el-dialog
    v-model="statDialogVisible"
    :title="statDialogTitle"
    :width="isMobile ? '100%' : '950px'"
    :fullscreen="isMobile"
    class="stat-detail-dialog"
    body-class="stat-detail-body"
    append-to-body
    destroy-on-close
  >
    <div class="stat-dialog-content">
      <div class="stat-dialog-scroll">
        <el-alert
          v-if="loadError"
          type="error"
          :closable="false"
          show-icon
          style="margin-bottom: 12px;"
        >
          <template #title>
            {{ loadError }}
            <el-button
              link
              type="primary"
              @click="fetchPage"
            >
              重试
            </el-button>
          </template>
        </el-alert>

        <div
          class="stat-summary"
          :class="{ 'is-mobile': isMobile }"
        >
          <span>共 <strong>{{ statDialogTotalCount }}</strong> 条记录</span>
          <span class="stat-summary-total">
            本页合计推广费：<strong>{{ statDialogPageTotal }}</strong>
          </span>
        </div>

        <!-- 移动端：单列明细，避免弹窗内再横向滚动 -->
        <div
          v-if="isMobile"
          v-loading="loading"
          class="stat-list"
        >
          <!-- 「待审核」明细复用列表页的左滑审核交互；其它明细禁用滑动 -->
          <SwipeActionCell
            v-for="(row, index) in statDialogOrders"
            :key="row.id"
            class="stat-swipe-cell"
            :open="openOrderId === row.id"
            :disabled="!auditEnabled"
            @update:open="value => handleSwipeOpen(row, value)"
          >
            <div class="stat-item">
              <div class="stat-item-head">
                <span class="stat-item-index">{{ pageStartIndex + index }}</span>
                <span class="stat-item-name">{{ row.productName }}</span>
                <el-tag
                  :type="statusTagType(row.status)"
                  size="small"
                >
                  {{ statusText(row.status) }}
                </el-tag>
              </div>
              <div
                v-if="row.optionLabel"
                class="stat-item-tags"
              >
                <el-tag
                  v-if="row.optionLabel"
                  size="small"
                  type="info"
                >
                  {{ row.optionLabel }}
                </el-tag>
              </div>
              <div class="stat-item-row">
                <span>{{ row.userName || '--' }} · {{ maskPhone(row.userPhone) }}</span>
                <span class="stat-item-price">{{ displayProductPrice(row) }}</span>
              </div>
              <div class="stat-item-row is-muted">
                <span>做单 {{ formatTime(row.createdAt) }}</span>
                <span>结算 {{ row.settledAt ? formatTime(row.settledAt) : '--' }}</span>
              </div>
              <div class="stat-item-row is-muted">
                <span>审核结果</span>
                <span :class="{ 'is-danger': row.status === 'rejected' }">{{ auditResultText(row) }}</span>
              </div>
            </div>

            <template
              v-if="auditEnabled"
              #actions
            >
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
            v-if="!loading && statDialogOrders.length === 0"
            class="stat-empty"
          >
            暂无数据
          </p>
        </div>

        <!-- 桌面端：保持原表格 -->
        <el-table
          v-else
          v-loading="loading"
          :data="statDialogOrders"
          border
          size="small"
          max-height="450"
          style="width: 100%;"
        >
          <el-table-column
            type="index"
            label="#"
            width="40"
          />
          <el-table-column
            prop="productName"
            label="产品名称"
            min-width="140"
            show-overflow-tooltip
          >
            <template #default="{ row }">
              <span>{{ row.productName }}</span>
              <el-tag
                v-if="row.optionLabel"
                size="small"
                type="info"
                style="margin-left: 4px;"
              >
                {{ row.optionLabel }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column
            prop="userName"
            label="姓名"
            width="80"
            show-overflow-tooltip
          >
            <template #default="{ row }">
              <span>{{ row.userName }}</span>
            </template>
          </el-table-column>
          <el-table-column
            prop="userPhone"
            label="手机号"
            width="100"
            show-overflow-tooltip
          >
            <template #default="{ row }">
              <span>{{ maskPhone(row.userPhone) }}</span>
            </template>
          </el-table-column>
          <el-table-column
            prop="productPrice"
            label="推广费"
            width="70"
            align="right"
          >
            <template #default="{ row }">
              <span style="font-weight: 600;">{{ displayProductPrice(row) }}</span>
            </template>
          </el-table-column>
          <el-table-column
            prop="status"
            label="状态"
            width="70"
            align="center"
          >
            <template #default="{ row }">
              <el-tag
                :type="statusTagType(row.status)"
                size="small"
              >
                {{ statusText(row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column
            label="做单时间"
            width="130"
            align="center"
          >
            <template #default="{ row }">
              {{ formatTime(row.createdAt) }}
            </template>
          </el-table-column>
          <el-table-column
            label="审核结果"
            width="100"
            show-overflow-tooltip
          >
            <template #default="{ row }">
              <span :style="row.status === 'rejected' ? 'color: #f56c6c;' : ''">{{ auditResultText(row) }}</span>
            </template>
          </el-table-column>
          <el-table-column
            prop="settledAt"
            label="结算日期"
            width="130"
            align="center"
          >
            <template #default="{ row }">
              <span>{{ row.settledAt ? formatTime(row.settledAt) : '--' }}</span>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <!-- 分页：统计卡片数字与明细 total 同源，明细不再一次性全量拉取 -->
      <div
        v-if="statDialogTotalCount > 0"
        class="stat-pagination"
        :class="{ 'is-mobile': isMobile }"
      >
        <template v-if="isMobile">
          <div class="stat-pagination-meta">
            <span class="stat-pagination-total">共 {{ statDialogTotalCount }} 条</span>
            <el-select
              :model-value="pageSize"
              class="stat-page-size"
              size="small"
              aria-label="每页条数"
              @change="handlePageSizeChange"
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
            :total="statDialogTotalCount"
            :pager-count="5"
            size="small"
            background
            layout="prev, pager, next"
            @current-change="handlePageChange"
          />
        </template>
        <el-pagination
          v-else
          :current-page="page"
          :page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="statDialogTotalCount"
          background
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handlePageSizeChange"
          @current-change="handlePageChange"
        />
      </div>

      <BottomActionBar
        class="payment-actions"
        fixed
        align="end"
      >
        <el-button @click="statDialogVisible = false">
          关闭
        </el-button>
      </BottomActionBar>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { get } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { maskPhone, formatTime, statusTagType, statusText, getManagerId, displayProductPrice, sumDisplayProductPrice, auditResultText } from '../utils'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import BottomActionBar from '@/components/BottomActionBar.vue'
import SwipeActionCell from '@promo/shared/components/SwipeActionCell.vue'
import type { Order, PaginatedResponse } from '@promo/shared/types'

const emit = defineEmits<{
  approve: [row: Order]
  reject: [row: Order]
}>()

const { isMobile } = useIsMobile()

// 每页条数选项：与列表页保持一致的分页口径
const PAGE_SIZE_OPTIONS = [10, 20, 50]

const statDialogVisible = ref(false)
const statDialogTitle = ref('')
const statDialogOrders = ref<Order[]>([])
// 后端总条数：与统计卡片同源，分页只在当前页取数
const statDialogTotalCount = ref(0)
// 当前明细的状态口径（''=全部，多状态用逗号分隔）
const statusParam = ref('')

const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const loadError = ref('')

// 仅「待审核」明细提供左滑审核入口，其余明细禁用滑动
const auditEnabled = computed(() => statusParam.value === 'pending')

// 同一时刻只允许一张卡片展开
const openOrderId = ref<string | null>(null)

const handleSwipeOpen = (row: Order, open: boolean) => {
  if (open) openOrderId.value = row.id
  else if (openOrderId.value === row.id) openOrderId.value = null
}

// 审核入口复用页面既有逻辑（通过需确认、驳回需填写原因）
const handleAuditAction = (row: Order, action: 'approve' | 'reject') => {
  openOrderId.value = null
  if (action === 'approve') emit('approve', row)
  else emit('reject', row)
}

// 本页合计：分页后只能给出当前页合计，口径与列表页一致（驳回单按 0）
const statDialogPageTotal = computed(() => sumDisplayProductPrice(statDialogOrders.value).toFixed(2))

// 移动端序号延续分页绝对位置，翻页后不会每页都从 1 开始
const pageStartIndex = computed(() => (page.value - 1) * pageSize.value + 1)

// 拉取当前页明细；审核后末页可能变空，页码越界时回退到最后一个有效页
const fetchPage = async (): Promise<void> => {
  loading.value = true
  loadError.value = ''
  try {
    const res = await get<PaginatedResponse<Order>>('/orders', {
      managerId: getManagerId() || undefined,
      status: statusParam.value || undefined,
      page: page.value,
      pageSize: pageSize.value,
    })
    const data = res.data
    const list = data?.list || []
    statDialogTotalCount.value = Number(data?.total) || 0
    const lastPage = Math.max(1, Math.ceil(statDialogTotalCount.value / pageSize.value))
    if (page.value > lastPage) {
      page.value = lastPage
      // 必须等内层请求结束再复位 loading
      await fetchPage()
      return
    }
    statDialogOrders.value = list
  } catch (error) {
    loadError.value = getErrorMessage(error, '获取明细失败，请稍后重试')
  } finally {
    loading.value = false
  }
}

// 打开通用数据查看弹窗；status 支持逗号分隔的多状态（如 settled,rejected），'all' 表示不筛状态
const open = async (status: string, title: string) => {
  statDialogTitle.value = title + '明细'
  statusParam.value = status && status !== 'all' ? status : ''
  statDialogOrders.value = []
  statDialogTotalCount.value = 0
  loadError.value = ''
  openOrderId.value = null
  page.value = 1
  statDialogVisible.value = true
  await fetchPage()
}

const handlePageChange = (nextPage: number) => {
  if (nextPage === page.value) return
  page.value = nextPage
  fetchPage()
}

const handlePageSizeChange = (size: number) => {
  if (size === pageSize.value) return
  pageSize.value = size
  page.value = 1
  fetchPage()
}

// 审核/驳回成功后由页面回调刷新当前页，保持明细与卡片数字一致
const refresh = async () => {
  if (!statDialogVisible.value) return
  await fetchPage()
}

defineExpose({ open, refresh })
</script>

<style lang="scss" scoped>
.stat-dialog-content {
  overflow: hidden;
}

.stat-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px;
  margin-bottom: 12px;
  font-size: 14px;
  color: #606266;
  background-color: #f5f7fa;
  border-radius: 10px;

  .stat-summary-total {
    color: #409eff;
    font-size: 16px;
  }

  &.is-mobile {
    font-size: 14px;
  }
}

/* ===== 移动端明细列表 ===== */
.stat-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

// 圆角由 SwipeActionCell 统一裁切，卡片自身不再写 border-radius
.stat-item {
  padding: 12px 14px;
  background-color: #ffffff;
  border: 1px solid #ebeef5;
}

.stat-item-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;

  .stat-item-index {
    flex: none;
    min-width: 18px;
    font-size: 12px;
    line-height: 20px;
    color: #c0c4cc;
  }

  .stat-item-name {
    flex: 1;
    min-width: 0;
    font-size: 15px;
    font-weight: 600;
    line-height: 1.4;
    color: #303133;
    word-break: break-all;
  }
}

.stat-item-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 8px 0 0 26px;
}

.stat-item-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-top: 6px;
  padding-left: 26px;
  font-size: 13px;
  color: #303133;

  &.is-muted {
    font-size: 12px;
    color: #909399;
  }

  .is-danger {
    color: #f56c6c;
  }
}

.stat-item-price {
  flex: none;
  font-size: 15px;
  font-weight: 600;
  color: #409eff;
}

.stat-empty {
  padding: 40px 0;
  font-size: 14px;
  color: #909399;
  text-align: center;
}

/* ===== 分页 ===== */
.stat-pagination {
  display: flex;
  justify-content: flex-end;
  padding: 12px 0 0;

  &.is-mobile {
    flex-direction: column;
    align-items: center;
    gap: 8px;

    :deep(.el-pagination) {
      flex-wrap: nowrap;
      white-space: nowrap;
      column-gap: 2px;
    }

    :deep(.btn-prev),
    :deep(.btn-next) {
      margin-left: 0;
      margin-right: 0;
    }

    :deep(.el-pager li) {
      margin: 0 2px;
    }
  }

  .stat-pagination-meta {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;

    .stat-pagination-total {
      font-size: 12px;
      color: #909399;
      white-space: nowrap;
    }

    .stat-page-size {
      width: 104px;
    }
  }
}
</style>

<style lang="scss">
/* 全屏弹窗由 teleport 渲染，容器结构用全局样式控制 */
.stat-detail-dialog.is-fullscreen {
  display: flex;
  flex-direction: column;
  margin: 0;
  overflow: hidden;
  border-radius: 0;
}

.stat-detail-dialog.is-fullscreen .stat-detail-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 12px 14px 0;
}

.stat-detail-dialog.is-fullscreen .stat-dialog-content {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.stat-detail-dialog.is-fullscreen .stat-dialog-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}
</style>
