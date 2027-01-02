<template>
  <div class="publisher-list">
    <el-card
      shadow="never"
      class="toolbar-card"
    >
      <div class="toolbar-main">
        <div class="toolbar-text">
          <h3 class="toolbar-title">
            团队放单管理
          </h3>
          <p class="toolbar-tip">
            团队放单是用户端「我要放单」开通的经理账号子类型（不属于渠道列表），名额固定 1 个；停用会同时下架其已上架产品。
          </p>
        </div>
        <el-button
          class="toolbar-refresh"
          icon="Refresh"
          :loading="loading"
          @click="loadData"
        >
          刷新
        </el-button>
      </div>
    </el-card>

    <el-card
      shadow="never"
      class="table-card"
    >
      <div
        v-if="loadError && !list.length"
        class="load-feedback"
      >
        <span>{{ loadError }}</span>
        <el-button
          type="primary"
          size="small"
          :loading="loading"
          @click="loadData"
        >
          重新加载
        </el-button>
      </div>
      <el-empty
        v-else-if="!loading && !list.length"
        description="暂无团队放单"
        :image-size="96"
      />
      <template v-else>
        <div
          v-if="!isMobile"
          class="table-scroll"
        >
          <el-table
            v-loading="loading"
            :data="list"
            stripe
            border
            style="width: 100%"
          >
            <el-table-column
              prop="phoneMasked"
              label="手机号"
              width="150"
            />
            <el-table-column
              prop="userName"
              label="用户"
              min-width="130"
              show-overflow-tooltip
            />
            <el-table-column
              label="开通来源"
              width="120"
              align="center"
            >
              <template #default="{ row }">
                <el-tag
                  :type="row.source === 'apply' ? 'success' : 'info'"
                  size="small"
                >
                  {{ sourceText(row.source) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column
              label="开通时间"
              width="170"
            >
              <template #default="{ row }">
                {{ formatTime(row.enabledAt || row.openedAt) }}
              </template>
            </el-table-column>
            <el-table-column
              label="状态"
              width="100"
              align="center"
            >
              <template #default="{ row }">
                <el-tag
                  :type="row.status === 'active' ? 'success' : 'info'"
                  size="small"
                >
                  {{ row.status === 'active' ? '已开通' : '已停用' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column
              label="名下产品及状态"
              min-width="260"
            >
              <template #default="{ row }">
                <span
                  v-if="!row.products.length"
                  class="muted"
                >暂无产品</span>
                <div
                  v-else
                  class="product-lines"
                >
                  <div
                    v-for="product in row.products"
                    :key="product.id"
                    class="product-line"
                  >
                    <span class="product-title">{{ product.title || '未命名产品' }}</span>
                    <el-tag
                      :type="productStatusTagType(product.status)"
                      size="small"
                    >
                      {{ productStatusText(product.status) }}
                    </el-tag>
                  </div>
                </div>
              </template>
            </el-table-column>
            <el-table-column
              label="操作"
              width="110"
              align="center"
              fixed="right"
            >
              <template #default="{ row }">
                <el-button
                  v-if="row.status === 'active'"
                  type="danger"
                  text
                  size="small"
                  @click="handleToggle(row, 'disabled')"
                >
                  停用
                </el-button>
                <el-button
                  v-else
                  type="success"
                  text
                  size="small"
                  @click="handleToggle(row, 'active')"
                >
                  恢复
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <!-- 移动端：卡片列表，字段与桌面表格一一对应，操作收进卡片底部单一入口 -->
        <div
          v-else
          class="publisher-card-list"
        >
          <SkeletonList
            v-if="loading && !list.length"
            :rows="3"
          />
          <article
            v-for="row in list"
            :key="row.managerId"
            class="publisher-card"
          >
            <div class="card-header">
              <span class="publisher-name">{{ row.userName || row.phoneMasked }}</span>
              <el-tag
                :type="row.status === 'active' ? 'success' : 'info'"
                size="small"
              >
                {{ row.status === 'active' ? '已开通' : '已停用' }}
              </el-tag>
            </div>

            <div class="card-body">
              <div class="info-row">
                <span class="info-label">手机号</span>
                <span class="info-value">{{ row.phoneMasked }}</span>
              </div>
              <div class="info-row">
                <span class="info-label">开通来源</span>
                <span class="info-value">
                  <el-tag
                    :type="row.source === 'apply' ? 'success' : 'info'"
                    size="small"
                  >
                    {{ sourceText(row.source) }}
                  </el-tag>
                </span>
              </div>
              <div class="info-row">
                <span class="info-label">开通时间</span>
                <span class="info-value">{{ formatTime(row.enabledAt || row.openedAt) }}</span>
              </div>
              <div class="info-row is-products">
                <span class="info-label">名下产品及状态</span>
                <div class="info-value">
                  <span
                    v-if="!row.products.length"
                    class="muted"
                  >暂无产品</span>
                  <div
                    v-else
                    class="product-lines"
                  >
                    <div
                      v-for="product in row.products"
                      :key="product.id"
                      class="product-line"
                    >
                      <span class="product-title">{{ product.title || '未命名产品' }}</span>
                      <el-tag
                        :type="productStatusTagType(product.status)"
                        size="small"
                      >
                        {{ productStatusText(product.status) }}
                      </el-tag>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div class="card-actions">
              <el-button
                v-if="row.status === 'active'"
                type="danger"
                plain
                @click="handleToggle(row, 'disabled')"
              >
                停用
              </el-button>
              <el-button
                v-else
                type="success"
                plain
                @click="handleToggle(row, 'active')"
              >
                恢复
              </el-button>
            </div>
          </article>
        </div>

        <div
          v-if="pagination.total > 0"
          class="pagination-container"
        >
          <span
            v-if="isMobile"
            class="pagination-total"
          >共 {{ pagination.total }} 条</span>
          <el-pagination
            v-model:current-page="pagination.page"
            v-model:page-size="pagination.pageSize"
            :page-sizes="[10, 20, 50, 100]"
            :total="pagination.total"
            :layout="paginationLayout"
            :pager-count="isMobile ? 5 : 7"
            :size="isMobile ? 'small' : 'default'"
            background
            @size-change="handleSearch"
            @current-change="loadData"
          />
        </div>
      </template>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { formatTime as formatTimeBase } from '@promo/shared/utils/helpers'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import {
  fetchPublishers,
  updatePublisherAccountStatus,
  type AdminPublisherItem,
  type PublisherAccountStatus,
} from './api'

/** 团队放单管理：列表 + 停用/恢复（停用联动下架产品，服务端同一事务） */

const { isMobile } = useIsMobile()
// 移动端隐藏每页条数与跳页：窄屏放不下，页宽信息改由上方「共 N 条」承担
const paginationLayout = computed(() =>
  isMobile.value ? 'prev, pager, next' : 'total, sizes, prev, pager, next, jumper',
)

const list = ref<AdminPublisherItem[]>([])
const loading = ref(false)
const loadError = ref('')
const pagination = reactive({ page: 1, pageSize: 20, total: 0 })

const formatTime = (value?: string | null): string => (value ? formatTimeBase(value, '--') : '--')

const sourceText = (source: string): string => (source === 'apply' ? '入驻申请' : '后台开通')

const PRODUCT_STATUS_TEXT: Record<string, string> = {
  draft: '草稿',
  published: '已发布',
  offline: '已下架',
  admin_offline: '被管理员下架',
}

const PRODUCT_STATUS_TAG: Record<string, 'success' | 'info' | 'warning' | 'danger'> = {
  draft: 'info',
  published: 'success',
  offline: 'warning',
  admin_offline: 'danger',
}

const productStatusText = (status: string): string => PRODUCT_STATUS_TEXT[status] || status || '未知'
const productStatusTagType = (status: string) => PRODUCT_STATUS_TAG[status] || 'info'

const loadData = async (): Promise<void> => {
  loading.value = true
  loadError.value = ''
  try {
    const data = await fetchPublishers({
      page: pagination.page,
      pageSize: pagination.pageSize,
    })
    list.value = data.list || []
    pagination.total = data.total || 0
  } catch (error) {
    loadError.value = getErrorMessage(error, '团队放单列表加载失败')
    ElMessage.error(loadError.value)
  } finally {
    loading.value = false
  }
}

const handleSearch = (): void => {
  pagination.page = 1
  void loadData()
}

const handleToggle = async (
  row: AdminPublisherItem,
  status: PublisherAccountStatus
): Promise<void> => {
  const action = status === 'active' ? '恢复' : '停用'
  const message =
    status === 'active'
      ? `恢复后「${row.phoneMasked}」可再次进入放单工作台；停用期间被下架的产品不会自动恢复上架。确定恢复放单资格吗？`
      : `停用后「${row.phoneMasked}」将无法进入放单工作台，名下已上架产品会同时下架。确定停用放单资格吗？`

  try {
    await ElMessageBox.confirm(message, `${action}放单资格`, {
      confirmButtonText: `确定${action}`,
      cancelButtonText: '取消',
      type: 'warning',
    })
    await updatePublisherAccountStatus(row.managerId, status)
    ElMessage.success(`已${action}放单资格`)
    await loadData()
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(getErrorMessage(error, `${action}放单资格失败`))
    }
  }
}

onMounted(loadData)
</script>

<style scoped>
.publisher-list {
  padding: 16px;
}

.toolbar-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.toolbar-text {
  min-width: 0;
}

.toolbar-title {
  margin: 0;
  font-size: 16px;
  color: #303133;
}

.toolbar-tip {
  margin: 6px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: #909399;
}

.table-card {
  margin-top: 16px;
}

.table-scroll {
  width: 100%;
  overflow-x: auto;
}

.muted {
  color: #c0c4cc;
}

.product-lines {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.product-line {
  display: flex;
  align-items: center;
  gap: 8px;
}

.product-title {
  overflow: hidden;
  color: #303133;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.load-feedback {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 40px 0;
  color: #909399;
}

.pagination-container {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

/* 移动端卡片列表默认不参与桌面渲染，样式仅用于 ≤768px 分支 */
.publisher-card-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.publisher-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
  border: 1px solid var(--el-border-color-light);
  border-radius: 12px;
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px;
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.publisher-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 15px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
}

.info-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.info-label {
  flex-shrink: 0;
}

.info-value {
  min-width: 0;
  max-width: 68%;
  font-weight: 600;
  color: var(--el-text-color-primary);
  text-align: right;
  word-break: break-all;
}

.card-actions {
  display: flex;
  gap: 8px;
  padding: 0 14px 14px;
}

.card-actions :deep(.el-button) {
  flex: 1;
  min-height: 44px;
  margin-left: 0;
}

@media (max-width: 768px) {
  /* 主区域已有 15px 内边距，页面不再叠加，避免窄屏内容被挤成两列宽 */
  .publisher-list {
    padding: 0;
  }

  .toolbar-main {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }

  .toolbar-title {
    font-size: 15px;
  }

  .toolbar-tip {
    font-size: 12px;
  }

  .toolbar-refresh {
    width: 100%;
    min-height: 44px;
  }

  .table-card {
    margin-top: 12px;
  }

  .load-feedback {
    flex-direction: column;
    padding: 32px 0;
  }

  /* 产品多时按行铺满卡片宽度，长名称换行不裁切 */
  .info-row.is-products {
    flex-direction: column;
    gap: 6px;
  }

  .info-row.is-products .info-value {
    max-width: none;
    text-align: left;
  }

  .product-line {
    align-items: flex-start;
  }

  .product-title {
    flex: 1;
    min-width: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .pagination-container {
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin-top: 12px;
  }

  .pagination-total {
    font-size: 12px;
    color: #909399;
  }

  /* 翻页按钮放大到 44px 触控热区：5 个页码 + 前后共 7 个仍能在 375 宽内一行放下 */
  .pagination-container :deep(.el-pagination button),
  .pagination-container :deep(.el-pager li) {
    min-width: 44px;
    height: 44px;
    margin: 0;
    font-size: 13px;
    line-height: 44px;
  }
}
</style>
