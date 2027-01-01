<template>
  <div
    ref="pageRef"
    class="product-list-page"
  >
    <!-- 移动端下拉刷新指示器（桌面端不触发） -->
    <PullRefreshHint
      :offset="pullOffset"
      :text="pullHint"
      :dragging="pullPulling"
      :refreshing="pullRefreshing"
    />
    <!-- 搜索栏（桌面） -->
    <div
      v-if="!isMobile"
      class="search-bar"
    >
      <el-input
        v-model="searchKeyword"
        placeholder="请输入产品标题搜索"
        prefix-icon="Search"
        clearable
        style="width: 260px;"
        @clear="handleSearch"
        @keyup.enter="handleSearch"
      />
      <el-select
        v-model="searchStatus"
        placeholder="产品状态"
        clearable
        style="width: 140px;"
        @change="handleSearch"
      >
        <el-option
          label="全部"
          value=""
        />
        <el-option
          label="草稿"
          value="draft"
        />
        <el-option
          label="已发布"
          value="published"
        />
        <el-option
          label="已下架"
          value="offline"
        />
        <el-option
          label="被管理员下架"
          value="admin_offline"
        />
      </el-select>
      <el-button
        type="primary"
        icon="Search"
        @click="handleSearch"
      >
        搜索
      </el-button>
      <el-button
        icon="Refresh"
        @click="handleReset"
      >
        重置
      </el-button>
      <div style="flex: 1;" />
      <el-button
        v-if="!hideOfflineAll"
        type="warning"
        plain
        :loading="offlineAllLoading"
        :disabled="offlineAllLoading"
        @click="handleOfflineAll"
      >
        一键下架
      </el-button>
      <el-button
        type="primary"
        icon="Plus"
        :disabled="quotaFull"
        :title="quotaFull ? PUBLISHER_QUOTA_FULL_HINT : undefined"
        @click="$router.push('/products/create')"
      >
        新建产品
      </el-button>
      <span
        v-if="quotaFull"
        class="quota-full-hint"
      >{{ PUBLISHER_QUOTA_FULL_HINT }}</span>
    </div>

    <!-- 搜索栏（移动端）：纵向堆叠，筛选与新建按钮铺满宽度 -->
    <div
      v-else
      class="search-bar search-bar--mobile"
    >
      <el-input
        v-model="searchKeyword"
        placeholder="请输入产品标题搜索"
        prefix-icon="Search"
        clearable
        @clear="handleSearch"
        @keyup.enter="handleSearch"
      />
      <div class="mobile-filter-row">
        <el-select
          v-model="searchStatus"
          placeholder="产品状态"
          clearable
          @change="handleSearch"
        >
          <el-option
            label="全部"
            value=""
          />
          <el-option
            label="草稿"
            value="draft"
          />
          <el-option
            label="已发布"
            value="published"
          />
          <el-option
            label="已下架"
            value="offline"
          />
          <el-option
            label="被管理员下架"
            value="admin_offline"
          />
        </el-select>
        <el-button
          type="primary"
          icon="Search"
          @click="handleSearch"
        >
          搜索
        </el-button>
        <el-button
          icon="Refresh"
          @click="handleReset"
        >
          重置
        </el-button>
      </div>
      <el-button
        type="primary"
        icon="Plus"
        class="mobile-create-btn"
        :disabled="quotaFull"
        :title="quotaFull ? PUBLISHER_QUOTA_FULL_HINT : undefined"
        @click="$router.push('/products/create')"
      >
        新建产品
      </el-button>
      <p
        v-if="quotaFull"
        class="quota-full-hint"
      >
        {{ PUBLISHER_QUOTA_FULL_HINT }}
      </p>
      <el-button
        v-if="!hideOfflineAll"
        type="warning"
        plain
        class="mobile-offline-btn"
        :loading="offlineAllLoading"
        :disabled="offlineAllLoading"
        @click="handleOfflineAll"
      >
        一键下架
      </el-button>
    </div>

    <!-- 数据表格（桌面） -->
    <el-table
      v-if="!isMobile"
      v-loading="loading"
      :data="tableData"
      border
      stripe
      style="width: 100%;"
    >
      <el-table-column
        label="封面"
        width="100"
        align="center"
      >
        <template #default="{ row }">
          <el-image
            :src="row.cover"
            :preview-src-list="[row.cover]"
            fit="contain"
            style="width: 80px; height: 40px; border-radius: 4px; background: #f5f7fa;"
            preview-teleported
          >
            <template #error>
              <div class="image-placeholder is-cover">
                <el-icon><Picture /></el-icon>
              </div>
            </template>
          </el-image>
        </template>
      </el-table-column>
      <el-table-column
        prop="title"
        label="标题"
        min-width="220"
      >
        <template #default="{ row }">
          <div class="title-with-category">
            <span class="title-text">{{ row.title }}</span>
            <el-tag
              v-if="getCategoryLabel(row)"
              type="primary"
              size="small"
              class="category-tag"
            >
              {{ getCategoryLabel(row) }}
            </el-tag>
          </div>
        </template>
      </el-table-column>
      <el-table-column
        prop="price"
        label="推广费"
        width="100"
        align="right"
      >
        <template #default="{ row }">
          <span style="color: #f56c6c; font-weight: 500;">{{ Number(row.price || 0).toFixed(2) }}</span>
        </template>
      </el-table-column>

      <el-table-column
        prop="status"
        label="状态"
        width="130"
        align="center"
      >
        <template #default="{ row }">
          <el-tag :type="statusTagType(row.status)">
            {{ statusText(row.status) }}
          </el-tag>
          <el-button
            v-if="(row.status === 'admin_offline' || row.status === 'offline') && row.offlineReason"
            type="info"
            text
            size="small"
            style="margin-left: 4px;"
            @click="showOfflineReason(row)"
          >
            查看理由
          </el-button>
        </template>
      </el-table-column>
      <el-table-column
        prop="createdAt"
        label="发布时间"
        width="170"
        align="center"
      />
      <el-table-column
        label="操作"
        width="220"
        align="center"
        fixed="right"
      >
        <template #default="{ row }">
          <div class="table-actions">
            <el-button
              type="primary"
              text
              size="small"
              @click="handleEdit(row)"
            >
              编辑
            </el-button>
            <el-button
              v-if="row.status === 'admin_offline'"
              type="success"
              text
              size="small"
              @click="handleToggleStatus(row, 'published')"
            >
              申请上架
            </el-button>
            <el-button
              v-else-if="row.status === 'draft' || row.status === 'offline'"
              type="success"
              text
              size="small"
              @click="handleToggleStatus(row, 'published')"
            >
              发布
            </el-button>
            <el-button
              v-if="row.status === 'published'"
              type="warning"
              text
              size="small"
              @click="handleToggleStatus(row, 'offline')"
            >
              下架
            </el-button>
            <el-button
              type="danger"
              text
              size="small"
              @click="handleDelete(row)"
            >
              删除
            </el-button>
          </div>
        </template>
      </el-table-column>
    </el-table>

    <!-- 移动端：卡片列表 + 加载更多 -->
    <div
      v-else
      class="product-cards"
    >
      <!-- 首屏骨架：与其它列表页共用统一加载态 -->
      <SkeletonList
        v-if="firstLoading"
        variant="media"
      />

      <!-- 首屏失败：整块给出可重试反馈 -->
      <div
        v-else-if="loadError && !tableData.length"
        class="load-feedback"
      >
        <p class="load-feedback-text">
          {{ loadError }}
        </p>
        <el-button
          type="primary"
          @click="handleRetry"
        >
          重新加载
        </el-button>
      </div>

      <!-- 空态 -->
      <el-empty
        v-else-if="!tableData.length"
        description="暂无产品"
        :image-size="96"
      >
        <el-button
          type="primary"
          @click="$router.push('/products/create')"
        >
          新建产品
        </el-button>
      </el-empty>

      <template v-else>
        <!-- 已有数据时的失败提示，保留列表并允许重试 -->
        <div
          v-if="loadError"
          class="load-feedback is-inline"
        >
          <span class="load-feedback-text">{{ loadError }}</span>
          <el-button
            type="primary"
            plain
            size="small"
            @click="handleRetry"
          >
            重试
          </el-button>
        </div>

        <SwipeActionCell
          v-for="row in tableData"
          :key="row.id"
          class="product-swipe-cell"
          :data-product-id="row.id"
          :open="openProductId === row.id"
          @update:open="value => handleSwipeOpen(row, value)"
        >
          <div class="product-card">
            <div class="card-body">
              <el-image
                class="card-cover"
                :src="row.cover"
                :preview-src-list="row.cover ? [row.cover] : []"
                fit="contain"
                preview-teleported
              >
                <template #error>
                  <div class="image-placeholder">
                    <el-icon><Picture /></el-icon>
                  </div>
                </template>
              </el-image>
              <div class="card-main">
                <div class="card-title">
                  {{ row.title }}
                </div>
                <div class="card-meta">
                  <el-tag
                    type="primary"
                    size="small"
                    effect="plain"
                  >
                    {{ getCategoryLabel(row) }}
                  </el-tag>
                  <el-tag
                    :type="statusTagType(row.status)"
                    size="small"
                  >
                    {{ statusText(row.status) }}
                  </el-tag>
                  <el-button
                    v-if="(row.status === 'admin_offline' || row.status === 'offline') && row.offlineReason"
                    type="info"
                    link
                    size="small"
                    @click="showOfflineReason(row)"
                  >
                    下架理由
                  </el-button>
                </div>
                <div class="card-figures">
                  <span class="card-price">¥{{ Number(row.price || 0).toFixed(2) }}</span>
                  <span class="card-time">{{ formatTime(row.createdAt) }}</span>
                </div>
              </div>
            </div>
          </div>

          <!-- 左滑露出的操作项：44px 以上触控高度 -->
          <template #actions>
            <button
              type="button"
              class="swipe-action is-edit"
              @click="handleSwipeAction(row, 'edit')"
            >
              编辑
            </button>
            <button
              v-if="row.status === 'admin_offline'"
              type="button"
              class="swipe-action is-publish"
              @click="handleSwipeAction(row, 'toggle')"
            >
              申请上架
            </button>
            <button
              v-else-if="row.status === 'draft' || row.status === 'offline'"
              type="button"
              class="swipe-action is-publish"
              @click="handleSwipeAction(row, 'toggle')"
            >
              发布
            </button>
            <button
              v-else-if="row.status === 'published'"
              type="button"
              class="swipe-action is-offline"
              @click="handleSwipeAction(row, 'toggle')"
            >
              下架
            </button>
            <button
              type="button"
              class="swipe-action is-danger"
              @click="handleSwipeAction(row, 'delete')"
            >
              删除
            </button>
          </template>
        </SwipeActionCell>

        <!-- 移动端分页：每页固定 10 条，展示总条数与页码 -->
        <div class="pagination-container pagination-container--mobile">
          <el-pagination
            v-model:current-page="pagination.page"
            :page-size="pagination.pageSize"
            :total="pagination.total"
            :pager-count="5"
            size="small"
            background
            layout="total, prev, pager, next"
            @current-change="handleMobilePageChange"
          />
        </div>
      </template>
    </div>

    <!-- 分页（桌面） -->
    <div
      v-if="!isMobile"
      class="pagination-container"
    >
      <el-pagination
        v-model:current-page="pagination.page"
        v-model:page-size="pagination.pageSize"
        :page-sizes="[10, 20, 50, 100]"
        :total="pagination.total"
        layout="total, sizes, prev, pager, next, jumper"
        background
        @size-change="() => fetchData()"
        @current-change="() => fetchData()"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { ref, reactive, computed, onMounted, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Picture } from '@element-plus/icons-vue'
import { get, put, del } from '@promo/shared/utils/request'
import { formatTime, getManagerId } from '@promo/shared/utils/helpers'
import type { PaginatedResponse, ProductCategory } from '@promo/shared/types'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import PullRefreshHint from '@promo/shared/components/PullRefreshHint.vue'
import SwipeActionCell from '@promo/shared/components/SwipeActionCell.vue'
import { isPublisherProductActionHidden } from '../../composables/publisherSession'
import { PUBLISHER_QUOTA_FULL_HINT, usePublisherQuota } from './composables/usePublisherQuota'

const router = useRouter()
const route = useRoute()
const { isMobile } = useIsMobile()

/**
 * 团队放单按钮级收口（纯视觉，不放宽服务端 403）：
 * 批量下架对团队放单不可用，直接不渲染，避免点了才报错。
 */
const hideOfflineAll = isPublisherProductActionHidden('batch-offline-all')

// 团队放单名额：新建产品按钮置灰与提示文案，canCreate 只认服务端返回
const { quotaFull, refresh: refreshPublisherQuota } = usePublisherQuota()

const pageRef = ref<HTMLElement | null>(null)

// 加载状态
const loading = ref(false)
// 一键下架进行中：按钮 loading + 防连点
const offlineAllLoading = ref(false)
const categoriesLoading = ref(false)
// 列表加载失败信息（移动端展示可重试提示）
const loadError = ref('')

// 搜索条件
const searchKeyword = ref('')
const searchStatus = ref('')

// 仪表盘统计入口通过 query 带入状态筛选；只接受列表支持的状态值
const PRODUCT_STATUS_FILTERS = ['draft', 'published', 'offline', 'admin_offline']

// 应用路由 query 中的状态筛选，返回是否发生变化
const applyRouteStatusFilter = () => {
  const queryStatus = typeof route.query.status === 'string' ? route.query.status : ''
  const next = PRODUCT_STATUS_FILTERS.includes(queryStatus) ? queryStatus : ''
  if (next === searchStatus.value) return false
  searchStatus.value = next
  return true
}

// 分类数据
const categories = ref<ProductCategory[]>([])

// 分页数据
const pagination = reactive({
  page: 1,
  pageSize: 10,
  total: 0
})

// 产品状态类型
type ProductStatus = 'draft' | 'published' | 'offline' | 'admin_offline'

// 产品数据接口
interface Product {
  id: string
  title: string
  cover: string
  coverImage: string
  price: number
  commission: number
  status: ProductStatus
  createdAt: string
  publishedAt?: string
  offlineReason?: string
  category?: string
  categoryId?: string
  categoryNameSnapshot?: string
  listingReviewSubmitted?: boolean
}

// 产品列表接口返回的原始数据结构
interface ProductApiItem {
  id: string
  title: string
  coverImage: string
  price: number
  status: ProductStatus
  createdAt: string
  cover?: string
  commission?: number
  publishedAt?: string
  offlineReason?: string
  category?: string
  categoryId?: string
  categoryNameSnapshot?: string
}

// 获取分类中文名称
const getCategoryLabel = (product: Product): string => {
  // 优先使用分类名称快照
  if (product.categoryNameSnapshot) {
    return product.categoryNameSnapshot
  }
  // 其次查找分类数据
  if (product.category) {
    const category = categories.value.find(c => c.value === product.category)
    if (category) return category.name
  }
  // 未分类
  return '未分类'
}

// 表格数据
const tableData = ref<Product[]>([])

// 首屏加载中（用于移动端骨架屏）
const firstLoading = computed(() => loading.value && tableData.value.length === 0)

// 获取状态标签类型
const statusTagType = (status: ProductStatus) => {
  const map: Record<ProductStatus, 'info' | 'success' | 'danger'> = {
    draft: 'info',
    published: 'success',
    offline: 'danger',
    admin_offline: 'danger'
  }
  return map[status]
}

// 获取状态文本
const statusText = (status: ProductStatus) => {
  const map: Record<ProductStatus, string> = {
    draft: '草稿',
    published: '已发布',
    offline: '已下架',
    admin_offline: '被管理员下架'
  }
  return map[status]
}

// 当前经理 ID 统一使用 shared 实现

// 获取分类列表
const fetchCategories = async () => {
  categoriesLoading.value = true
  try {
    const res = await get<{ list: ProductCategory[] }>('/categories')
    if (res.data?.list) {
      categories.value = res.data.list
    }
  } catch (error) {
    logger.error('获取分类失败:', error)
  } finally {
    categoriesLoading.value = false
  }
}

// 获取产品列表数据（移动端与桌面端均按当前页码整页加载）
const fetchData = async (): Promise<boolean> => {
  loading.value = true
  loadError.value = ''
  try {
    const currentManagerId = getManagerId()
    logger.debug('[fetchData] 正在获取产品列表，managerId:', currentManagerId)
    
    const res = await get<PaginatedResponse<ProductApiItem>>('/products', {
      page: pagination.page,
      pageSize: pagination.pageSize,
      status: searchStatus.value || undefined,
      managerId: currentManagerId,
      keyword: searchKeyword.value || undefined,
    })
    
    const { list, total } = res.data
    logger.debug('[fetchData] 获取到产品列表:', { listCount: list.length, total })
    
    // 映射字段：coverImage -> cover
    const mapped = list.map((p: ProductApiItem) => ({
      ...p,
      cover: p.coverImage || p.cover || '',
      commission: p.commission || 0,
    }))
    tableData.value = mapped
    pagination.total = total
    loadError.value = ''
    // 删除末页最后一条后页码可能越界，回退到最后一个有效页
    const lastPage = Math.max(1, Math.ceil(total / pagination.pageSize))
    if (pagination.page > lastPage) {
      pagination.page = lastPage
      return fetchData()
    }
    return true
  } catch (error) {
    logger.error('获取产品列表失败:', error)
    loadError.value = getErrorMessage(error, '获取产品列表失败，请检查网络后重试')
    // 桌面端保持原有错误提示；移动端在列表区域给出可重试反馈
    if (!isMobile.value) ElMessage.error(loadError.value)
    return false
  } finally {
    loading.value = false
  }
}

// 移动端翻页：加载目标页并回到列表顶部
const handleMobilePageChange = (page: number) => {
  pagination.page = page
  fetchData()
  scrollListToTop()
}

// 移动端滚动容器是布局里的 .mobile-main，回到顶部避免翻页后停在半截
const scrollListToTop = () => {
  const scroller = pageRef.value?.closest('.mobile-main')
  if (scroller) {
    scroller.scrollTo({ top: 0 })
    return
  }
  window.scrollTo({ top: 0 })
}

// 失败重试：重新拉取当前页
const handleRetry = () => {
  fetchData()
}

// 下拉刷新：保持在当前页重新拉取
const handleRefresh = async () => {
  await Promise.all([fetchData(), refreshPublisherQuota()])
}

const {
  offset: pullOffset,
  pulling: pullPulling,
  refreshing: pullRefreshing,
  hintText: pullHint,
} = usePullToRefresh(handleRefresh, pageRef)

// 搜索
const handleSearch = () => {
  pagination.page = 1
  fetchData()
}

// 重置搜索
const handleReset = () => {
  searchKeyword.value = ''
  searchStatus.value = ''
  pagination.page = 1
  fetchData()
}

// 编辑产品
const handleEdit = (row: Product) => {
  router.push(`/products/${row.id}/edit`)
}

// 切换产品状态（发布/下架；被管理员下架的商品改为提交上架审核）
const handleToggleStatus = async (row: Product, newStatus: ProductStatus) => {
  const needsReview = row.status === 'admin_offline' && newStatus === 'published'
  const statusLabel = needsReview ? '申请上架' : newStatus === 'published' ? '发布' : '下架'
  try {
    await ElMessageBox.confirm(
      needsReview
        ? `确定要提交产品「${row.title}」的上架审核吗？管理员审核通过后才会重新上架。`
        : `确定要${statusLabel}产品「${row.title}」吗？`,
      '提示',
      {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )
    const res = await put<Product>(`/products/${row.id}`, { status: newStatus, managerId: getManagerId() })
    ElMessage.success(
      res.data?.listingReviewSubmitted
        ? '已提交上架审核，请等待管理员审核'
        : `${statusLabel}成功`
    )
    fetchData()
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(getErrorMessage(error, '操作失败'))
    }
  }
}

// 一键下架结果：与服务端返回同源，前端只负责展示数量
interface BatchOfflineResult {
  total: number
  successCount: number
  failureCount: number
}

/**
 * 一键下架：把本人名下全部已发布产品置为下架。
 * 操作范围由服务端按登录态（token）中的经理身份限定，前端不传 managerId；
 * 这里先用列表接口取已发布总数，用于二次确认时明确告知影响范围。
 */
const handleOfflineAll = async () => {
  if (offlineAllLoading.value) return
  offlineAllLoading.value = true
  try {
    const countRes = await get<PaginatedResponse<ProductApiItem>>('/products', {
      status: 'published',
      page: 1,
      pageSize: 1,
    })
    const publishedTotal = countRes.data?.total || 0
    if (publishedTotal <= 0) {
      ElMessage.info('当前没有已发布的产品')
      return
    }

    await ElMessageBox.confirm(
      `将下架您名下全部 ${publishedTotal} 个已发布产品，下架后用户端将无法下单。`,
      '一键下架',
      {
        confirmButtonText: '确定下架',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )

    const res = await put<BatchOfflineResult>('/products/offline-all')
    const result = res.data
    if (result?.failureCount) {
      ElMessage.warning(`已下架 ${result.successCount} 个，${result.failureCount} 个失败`)
    } else {
      ElMessage.success(`已下架 ${result?.successCount ?? 0} 个产品`)
    }
    fetchData()
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(getErrorMessage(error, '一键下架失败'))
    }
  } finally {
    offlineAllLoading.value = false
  }
}

// 查看下架理由：管理员下架与系统同链接冲突强制下架都写下架原因
const showOfflineReason = (row: Product) => {
  const title = row.status === 'admin_offline' ? '管理员下架理由' : '下架理由'
  ElMessageBox.alert(row.offlineReason || '未提供理由', title, {
    confirmButtonText: '知道了',
    type: 'warning',
  })
}

// 删除产品
const handleDelete = async (row: Product) => {
  try {
    await ElMessageBox.confirm(
      `确定要删除产品「${row.title}」吗？删除后不可恢复。`,
      '警告',
      {
        confirmButtonText: '确定删除',
        cancelButtonText: '取消',
        type: 'error'
      }
    )
    const url = `/products/${row.id}?managerId=${getManagerId()}`
    logger.debug('[删除产品] 发送请求:', url)
    const res = await del<unknown>(url)
    logger.debug('[删除产品] 响应:', res)
    ElMessage.success('删除成功')
    fetchData()
    // 删除即释放名额：重新问服务端 canCreate，避免按钮仍停在置灰态
    void refreshPublisherQuota()
  } catch (error) {
    logger.error('[删除产品] 失败:', error)
    if (error !== 'cancel') {
      ElMessage.error(getErrorMessage(error, '删除失败'))
    }
  }
}

// 移动端卡片左滑展开：同一时刻只允许一张卡片展开
const openProductId = ref<string | null>(null)

const handleSwipeOpen = (row: Product, open: boolean) => {
  if (open) {
    openProductId.value = row.id
  } else if (openProductId.value === row.id) {
    openProductId.value = null
  }
}

// 左滑操作项：复用原有的编辑/上下架/删除逻辑（含二次确认）
const handleSwipeAction = (row: Product, action: 'edit' | 'toggle' | 'delete') => {
  openProductId.value = null
  if (action === 'edit') {
    handleEdit(row)
    return
  }
  if (action === 'delete') {
    handleDelete(row)
    return
  }
  handleToggleStatus(row, row.status === 'published' ? 'offline' : 'published')
}

onMounted(() => {
  logger.debug('[ProductListView] onMounted 触发')
  // 先应用路由带入的状态筛选，再拉取列表，避免先用默认条件请求一次
  applyRouteStatusFilter()
  fetchCategories()
  fetchData()
  refreshPublisherQuota()
})

// 监听路由变化，确保每次进入页面都重新获取数据
watch(
  () => route.fullPath,
  (newPath) => {
    logger.debug('[ProductListView] 路由变化:', newPath)
    if (route.path !== '/products') return
    // query 带入的状态与当前筛选一致时不重复请求（用户改筛选时自己会刷新）
    if (!applyRouteStatusFilter()) return
    pagination.page = 1
    fetchData()
  }
)

// 用户手动改状态筛选时同步到 URL，保证筛选可取消、刷新后仍与页面一致
watch(searchStatus, (status) => {
  const current = typeof route.query.status === 'string' ? route.query.status : ''
  if (status === current) return
  const query = { ...route.query }
  if (status) query.status = status
  else delete query.status
  router.replace({ path: route.path, query })
})
</script>

<style lang="scss" scoped>
.product-list-page {
  .image-placeholder {
    width: 60px;
    height: 60px;
    display: flex;
    align-items: center;
    justify-content: center;
    background-color: #f5f7fa;
    border-radius: 4px;
    color: #c0c4cc;
    font-size: 24px;

    // 桌面表格封面为 2:1，占位图与容器保持一致，避免溢出
    &.is-cover {
      width: 80px;
      height: 40px;
      font-size: 20px;
    }
  }

  .pagination-container {
    display: flex;
    justify-content: flex-end;
    margin-top: 16px;
  }

  // 团队放单名额已满：新建产品置灰时在按钮旁给出原因
  .quota-full-hint {
    margin: 0 0 0 8px;
    font-size: 12px;
    line-height: 1.4;
    color: #e6a23c;
  }

  .search-bar--mobile .quota-full-hint {
    margin: 8px 0 0;
  }

  // 移动端分页：居中、单行不换行，320px 下也不溢出
  .pagination-container--mobile {
    justify-content: center;
    margin-top: 12px;
    padding-bottom: 4px;
    overflow: hidden;

    :deep(.el-pagination) {
      flex-wrap: nowrap;
      white-space: nowrap;
      column-gap: 2px;
    }

    :deep(.el-pagination__total) {
      margin-right: 2px;
      font-size: 12px;
    }

    // 收窄翻页按钮与页码间距，保证 320px 下「总条数 + 5 个页码位」单行放下
    :deep(.btn-prev),
    :deep(.btn-next) {
      margin-left: 0;
      margin-right: 0;
    }

    :deep(.el-pager li) {
      margin: 0 2px;
    }
  }

  .title-with-category {
    display: flex;
    flex-direction: column;
    gap: 4px;

    .title-text {
      font-size: 14px;
      color: #303133;
    }

    .category-tag {
      font-size: 12px;
      padding: 2px 8px;
      border-radius: 2px;
    }
  }
}

// ===== 移动端：纵向搜索栏、卡片列表、加载更多与失败重试 =====
@media (max-width: 768px) {
  .product-list-page {
    .search-bar--mobile {
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
      margin-bottom: 12px;

      .mobile-filter-row {
        display: flex;
        align-items: center;
        gap: 8px;

        .el-select {
          flex: 1;
          min-width: 0;
        }

        .el-button {
          flex: none;
          margin-left: 0;
        }
      }

      .mobile-create-btn {
        width: 100%;
        margin-left: 0;
      }

      // 一键下架为批量危险操作，与新建按钮同宽并保持描边样式，避免误触
      .mobile-offline-btn {
        width: 100%;
        margin-left: 0;
      }
    }

    .product-cards {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    // 左滑卡片的圆角与裁切由组件统一承接，页面只保留投影
    .product-swipe-cell {
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.06);
    }

    .product-card {
      padding: 12px;
      background: #ffffff;
      // 圆角由 SwipeActionCell 根节点统一裁切：卡片自带圆角会在左滑展开时
      // 露出右侧圆角边缘，与操作按钮之间形成断层漏底
    }

    .card-body {
      display: flex;
      gap: 12px;
    }

    // 产品封面为 2:1（自动生成的封面为 800×400），容器保持同比例并 contain，
    // 避免方形裁切把封面左侧的标题文字切掉
    .card-cover {
      flex: none;
      align-self: center;
      width: 96px;
      height: 48px;
      border-radius: 8px;
      overflow: hidden;
      background: #f5f7fa;

      :deep(img) {
        object-fit: contain;
      }

      :deep(.image-placeholder) {
        width: 96px;
        height: 48px;
        font-size: 20px;
      }
    }

    .card-main {
      flex: 1;
      min-width: 0;
    }

    .card-title {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
      font-size: 15px;
      line-height: 20px;
      color: #303133;
    }

    .card-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-top: 6px;
    }

    .card-figures {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      margin-top: 6px;

      .card-price {
        color: #f56c6c;
        font-size: 15px;
        font-weight: 600;
      }

      .card-time {
        overflow: hidden;
        font-size: 12px;
        color: #909399;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }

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
  }
}
</style>
