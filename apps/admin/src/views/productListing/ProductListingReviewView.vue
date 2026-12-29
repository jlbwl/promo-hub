<template>
  <div
    ref="pageRef"
    class="listing-review-view"
  >
    <div class="toolbar">
      <el-select
        v-model="status"
        class="status-select"
        @change="handleFilter"
      >
        <el-option
          label="待审核"
          value="pending"
        />
        <el-option
          label="已通过"
          value="approved"
        />
        <el-option
          label="已驳回"
          value="rejected"
        />
        <el-option
          label="全部"
          value="all"
        />
      </el-select>
      <el-input
        v-model="keyword"
        class="keyword-input"
        placeholder="搜索商品标题 / 经理"
        clearable
        @keyup.enter="handleFilter"
        @clear="handleFilter"
      />
      <el-button
        type="primary"
        @click="handleFilter"
      >
        搜索
      </el-button>
      <el-button
        type="success"
        :loading="batchApproving"
        :disabled="batchApproving"
        @click="handleApproveAll"
      >
        一键通过
      </el-button>
      <el-button
        @click="openScopeDialog"
      >
        资源分配
      </el-button>
      <el-button
        class="desktop-only"
        :loading="loading"
        @click="loadList"
      >
        刷新
      </el-button>
    </div>

    <!-- 移动端下拉刷新指示器（桌面端隐藏） -->
    <div
      class="pull-refresh"
      :style="{ height: `${offset}px` }"
    >
      <span v-if="offset > 0">{{ hintText }}</span>
    </div>

    <el-table
      v-loading="loading"
      :data="list"
      row-key="id"
      class="desktop-only"
    >
      <el-table-column
        label="状态"
        width="90"
      >
        <template #default="{ row }">
          <el-tag
            :type="statusTagType(row.status)"
            size="small"
          >
            {{ statusLabel(row.status) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column
        label="商品"
        min-width="220"
      >
        <template #default="{ row }">
          <div class="product-title">
            {{ row.productTitle || '—' }}
            <el-tag
              v-if="row.source === 'ai_workbench'"
              class="source-tag"
              size="small"
              type="primary"
              effect="plain"
            >
              AI 工作台
            </el-tag>
          </div>
          <div class="muted">
            {{ row.productId }}
          </div>
        </template>
      </el-table-column>
      <el-table-column
        label="提交经理"
        min-width="140"
      >
        <template #default="{ row }">
          <div>{{ row.managerName || '—' }}</div>
          <div class="muted">
            {{ row.managerId }}
          </div>
        </template>
      </el-table-column>
      <el-table-column
        label="整改说明"
        min-width="160"
      >
        <template #default="{ row }">
          {{ row.requestNote || '—' }}
        </template>
      </el-table-column>
      <el-table-column
        label="提交时间"
        width="160"
      >
        <template #default="{ row }">
          {{ formatTime(row.createdAt) }}
        </template>
      </el-table-column>
      <el-table-column
        label="审核信息"
        width="180"
      >
        <template #default="{ row }">
          <template v-if="row.status !== 'pending'">
            <div>{{ row.handledBy || '—' }}</div>
            <div class="muted">
              {{ formatTime(row.handledAt) }}
            </div>
            <div
              v-if="row.adminRemark"
              class="remark"
            >
              {{ row.adminRemark }}
            </div>
          </template>
          <span
            v-else
            class="muted"
          >—</span>
        </template>
      </el-table-column>
      <el-table-column
        label="操作"
        width="210"
        fixed="right"
      >
        <template #default="{ row }">
          <el-button
            link
            type="primary"
            @click="openDetail(row)"
          >
            查看商品
          </el-button>
          <template v-if="row.status === 'pending'">
            <el-button
              link
              type="success"
              @click="handleReview(row, 'approve')"
            >
              通过
            </el-button>
            <el-button
              link
              type="danger"
              @click="handleReview(row, 'reject')"
            >
              驳回
            </el-button>
          </template>
        </template>
      </el-table-column>
      <template #empty>
        <div class="empty">
          暂无上架审核工单
        </div>
      </template>
    </el-table>

    <!-- 移动端：单列卡片，保留查看与审核入口 -->
    <div
      v-loading="loading"
      class="mobile-list"
    >
      <article
        v-for="row in list"
        :key="row.id"
        class="review-card"
        @click="openDetail(row)"
      >
        <div class="card-head">
          <el-tag
            :type="statusTagType(row.status)"
            size="small"
          >
            {{ statusLabel(row.status) }}
          </el-tag>
          <span class="card-time">{{ formatTime(row.createdAt) }}</span>
        </div>
        <div class="card-title">
          {{ row.productTitle || '—' }}
        </div>
        <div class="card-meta">
          <span>来源：{{ sourceLabel(row.source) }}</span>
          <span>经理：{{ row.managerName || row.managerId || '—' }}</span>
          <span v-if="row.requestNote">整改：{{ row.requestNote }}</span>
          <span v-if="row.adminRemark">审核：{{ row.adminRemark }}</span>
        </div>
        <div class="card-actions">
          <el-button
            size="small"
            @click.stop="openDetail(row)"
          >
            查看商品
          </el-button>
          <template v-if="row.status === 'pending'">
            <el-button
              size="small"
              type="success"
              @click.stop="handleReview(row, 'approve')"
            >
              通过
            </el-button>
            <el-button
              size="small"
              type="danger"
              @click.stop="handleReview(row, 'reject')"
            >
              驳回
            </el-button>
          </template>
        </div>
      </article>
      <div
        v-if="!loading && list.length === 0"
        class="empty"
      >
        暂无上架审核工单
      </div>
    </div>

    <div
      v-if="total > 0"
      class="pagination"
    >
      <el-pagination
        v-model:current-page="page"
        :page-size="pageSize"
        :total="total"
        layout="total, prev, pager, next"
        @current-change="loadList"
      />
    </div>

    <el-dialog
      v-model="detailVisible"
      title="商品审核详情"
      width="640px"
    >
      <div
        v-if="detail"
        v-loading="detailLoading"
        class="detail-body"
      >
        <div class="detail-head">
          <el-image
            v-if="productDetail?.coverImage"
            :src="productDetail.coverImage"
            :preview-src-list="[productDetail.coverImage]"
            fit="contain"
            class="detail-cover"
            preview-teleported
          />
          <div class="detail-main">
            <div class="detail-title">
              {{ productDetail?.title || detail.productTitle }}
            </div>
            <div class="detail-meta">
              <span>推广费：¥{{ Number(productDetail?.price || 0).toFixed(2) }}</span>
              <span>分类：{{ productDetail?.categoryNameSnapshot || productDetail?.category || '—' }}</span>
              <span>状态：{{ productStatusLabel(productDetail?.status) }}</span>
            </div>
            <div class="detail-meta">
              <span>提交经理：{{ detail.managerName || detail.managerId || '—' }}</span>
              <span>提交时间：{{ formatTime(detail.createdAt) }}</span>
              <span>来源：{{ sourceLabel(detail.source) }}</span>
            </div>
          </div>
        </div>
        <div
          v-if="productDetail?.offlineReason"
          class="detail-block is-warning"
        >
          <div class="detail-label">
            最近下架理由
          </div>
          <div class="detail-text">
            {{ productDetail.offlineReason }}
          </div>
        </div>
        <div
          v-if="productOptions.length > 0"
          class="detail-block"
        >
          <div class="detail-label">
            选项与跳转链接
          </div>
          <div class="detail-text">
            <div
              v-for="(option, index) in productOptions"
              :key="index"
              class="option-row"
            >
              <span class="option-label">{{ option.label || '—' }}</span>
              <span
                v-if="option.limit"
                class="muted"
              >限量 {{ option.limit }}</span>
              <a
                v-if="option.redirectUrl"
                :href="option.redirectUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="option-link"
              >{{ option.redirectUrl }}</a>
              <span
                v-if="!option.redirectUrl && !option.scanImageUrl"
                class="muted"
              >无跳转链接</span>
              <!-- 小程序码解不出网址：审核时看原图确认是不是开户码 -->
              <img
                v-if="option.scanImageUrl"
                :src="option.scanImageUrl"
                alt="开户小程序码"
                class="option-scan-image"
              >
            </div>
          </div>
        </div>
        <div class="detail-block">
          <div class="detail-label">
            订单资源分配
          </div>
          <ProductTeamScopeEditor
            v-if="detail.status === 'pending'"
            v-model="reviewScope"
            :teams="teamOptions"
          />
          <div
            v-else
            class="detail-text"
          >
            {{ reviewScopeSummary }}
          </div>
        </div>
        <div class="detail-block">
          <div class="detail-label">
            商品描述
          </div>
          <div class="detail-text">
            {{ plainDescription }}
          </div>
        </div>
        <div
          v-if="detail.status !== 'pending'"
          class="detail-block"
        >
          <div class="detail-label">
            审核结果
          </div>
          <div class="detail-text">
            {{ statusLabel(detail.status) }}
            <template v-if="detail.handledBy">
              · {{ detail.handledBy }} {{ formatTime(detail.handledAt) }}
            </template>
            <template v-if="detail.adminRemark">
              · {{ detail.adminRemark }}
            </template>
          </div>
        </div>
      </div>
      <template #footer>
        <el-button @click="detailVisible = false">
          关闭
        </el-button>
        <template v-if="detail?.status === 'pending'">
          <el-button
            type="danger"
            @click="handleReview(detail, 'reject')"
          >
            驳回
          </el-button>
          <el-button
            type="success"
            @click="handleReview(detail, 'approve')"
          >
            审核通过并上架
          </el-button>
        </template>
      </template>
    </el-dialog>

    <!-- 已上架产品调整订单资源分配：审核列表只包含工单，已上架产品走这里调整 -->
    <el-dialog
      v-model="scopeDialogVisible"
      title="订单资源分配"
      width="560px"
    >
      <div class="scope-dialog-body">
        <div class="detail-label">
          选择已上架产品
        </div>
        <el-select
          v-model="scopeProductId"
          class="scope-product-select"
          filterable
          remote
          clearable
          reserve-keyword
          :remote-method="searchScopeProducts"
          :loading="scopeProductsLoading"
          placeholder="输入产品标题搜索"
          @change="handleScopeProductChange"
        >
          <el-option
            v-for="item in scopeProducts"
            :key="item.id"
            :label="item.title"
            :value="item.id"
          />
        </el-select>

        <template v-if="scopeProductId">
          <div class="detail-label">
            可见团队
          </div>
          <ProductTeamScopeEditor
            v-model="scopeValue"
            :teams="teamOptions"
            :disabled="scopeLoading"
          />
        </template>
        <div
          v-else
          class="muted"
        >
          先选择需要调整的产品；分配变更会写入操作日志。
        </div>
      </div>
      <template #footer>
        <el-button @click="scopeDialogVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :disabled="!scopeProductId"
          :loading="scopeSaving"
          @click="handleSaveScope"
        >
          保存分配
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, h, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatDate } from '@promo/shared/utils/helpers'
import type { Product } from '@promo/shared/types'
import {
  EMPTY_TEAM_SCOPE,
  approveAllPendingProductListingRequests,
  fetchPendingProductListingCount,
  fetchProductListingRequests,
  fetchProductTeamScopes,
  fetchTeamOptions,
  reviewProductListingRequest,
  updateProductTeamScope,
  type AdminProductListingRequest,
  type ProductListingRequestStatus,
  type ProductListingReviewAction,
  type ProductTeamScopeValue,
} from './api'
import ProductTeamScopeEditor from './components/ProductTeamScopeEditor.vue'
import { refreshListingReviewUnread } from './useListingReviewUnread'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'

const loading = ref(false)
const list = ref<AdminProductListingRequest[]>([])
const status = ref('pending')
const keyword = ref('')
const page = ref(1)
const pageSize = 20
const total = ref(0)

const detailVisible = ref(false)
const detail = ref<AdminProductListingRequest | null>(null)
const detailLoading = ref(false)
const productDetail = ref<Product | null>(null)

// 订单资源分配：审核弹窗内的分配结果 + 团队下拉选项
const reviewScope = ref<ProductTeamScopeValue>({ ...EMPTY_TEAM_SCOPE })
/** reviewScope 对应的产品ID：移动端列表直接点「通过」时用来判断是否需要重新回显 */
const reviewScopeProductId = ref('')
const teamOptions = ref<string[]>([])
const teamOptionsLoaded = ref(false)

/** 分配结果文案：全部团队可见 / 指定团队可见（N 个）：A、B */
const formatScopeLabel = (scope: ProductTeamScopeValue): string => {
  if (scope.mode !== 'specified') return '全部团队可见'
  if (scope.teamNames.length === 0) return '指定团队可见（未选择团队）'
  return `指定团队可见（${scope.teamNames.length} 个）：${scope.teamNames.join('、')}`
}

const reviewScopeSummary = computed(() => formatScopeLabel(reviewScope.value))

const ensureTeamOptions = async (): Promise<void> => {
  if (teamOptionsLoaded.value) return
  try {
    teamOptions.value = await fetchTeamOptions()
    teamOptionsLoaded.value = true
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载团队列表失败'))
  }
}

/** 分配校验：指定团队时必须至少勾选一个，与服务端口径一致 */
const validateScope = (scope: ProductTeamScopeValue): string => {
  if (scope.mode === 'specified' && scope.teamNames.length === 0) return '请至少勾选一个可见团队'
  return ''
}

const formatTime = (value: string | null | undefined): string =>
  value ? formatDate(value, 'YYYY-MM-DD HH:mm') : '—'

const statusLabel = (value: ProductListingRequestStatus): string =>
  ({ pending: '待审核', approved: '已通过', rejected: '已驳回' })[value] || value

const statusTagType = (value: ProductListingRequestStatus): 'warning' | 'success' | 'info' =>
  ({ pending: 'warning', approved: 'success', rejected: 'info' } as const)[value] || 'info'

/** 工单来源文案：AI 工作台生成草稿 / 经理提交 */
const sourceLabel = (value?: string): string =>
  value === 'ai_workbench' ? 'AI 工作台生成草稿' : '经理提交'

const productOptions = computed(() => productDetail.value?.options || [])

const productStatusLabel = (value?: string): string => {
  if (value === 'published') return '已上架'
  if (value === 'offline') return '已下架'
  if (value === 'admin_offline') return '被管理员下架'
  if (value === 'draft') return '草稿'
  return value || '—'
}

const plainDescription = computed(() =>
  (productDetail.value?.description || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || '—'
)

const loadList = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await fetchProductListingRequests({
      status: status.value,
      keyword: keyword.value.trim() || undefined,
      page: page.value,
      pageSize,
    })
    list.value = result.list
    total.value = result.total
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载上架审核工单失败'))
  } finally {
    loading.value = false
  }
}

// 移动端下拉刷新：复用 loadList（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(loadList, pageRef)

const handleFilter = (): void => {
  page.value = 1
  void loadList()
}

/** 回显某个产品当前的分配结果 */
const loadReviewScope = async (productId: string): Promise<void> => {
  reviewScope.value = { ...EMPTY_TEAM_SCOPE }
  reviewScopeProductId.value = productId
  try {
    const scopes = await fetchProductTeamScopes([productId])
    const scope = scopes[productId]
    if (scope) {
      // 只在仍是同一个产品时回填，避免快速切换时串台
      if (reviewScopeProductId.value !== productId) return
      reviewScope.value = { mode: scope.mode, teamNames: [...scope.teamNames] }
    }
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '读取订单资源分配失败'))
  }
}

const openDetail = async (row: AdminProductListingRequest): Promise<void> => {
  detail.value = row
  productDetail.value = null
  detailVisible.value = true
  detailLoading.value = true
  void ensureTeamOptions()
  void loadReviewScope(row.productId)
  try {
    const res = await get<Product>(`/products/${row.productId}`)
    productDetail.value = res.data
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '获取商品详情失败'))
  } finally {
    detailLoading.value = false
  }
}

const handleReview = async (
  row: AdminProductListingRequest,
  action: ProductListingReviewAction
): Promise<void> => {
  const approved = action === 'approve'
  if (approved) {
    // 列表卡片可直接「通过」：先按当前产品回显分配，避免提交上一个产品的选择
    if (reviewScopeProductId.value !== row.productId) {
      await loadReviewScope(row.productId)
    }
    const invalidScope = validateScope(reviewScope.value)
    if (invalidScope) {
      ElMessage.warning(invalidScope)
      return
    }
  }
  try {
    const { value } = await ElMessageBox.prompt(
      approved
        ? `确认商品「${row.productTitle}」符合上架条件并完成上架？`
        : `请填写驳回「${row.productTitle}」的原因，将同步展示给所属经理：`,
      approved ? '审核通过' : '驳回上架申请',
      {
        confirmButtonText: approved ? '通过并上架' : '确认驳回',
        cancelButtonText: '取消',
        type: approved ? 'success' : 'warning',
        inputType: 'textarea',
        inputPlaceholder: approved ? '审核意见（选填）' : '请输入驳回原因',
        inputValidator: (value: string) =>
          approved || value?.trim() ? true : '请输入驳回原因',
      }
    )
    await reviewProductListingRequest(
      row.id,
      action,
      value || '',
      approved ? reviewScope.value : undefined
    )
    ElMessage.success(approved ? '审核通过，商品已上架' : '已驳回上架申请')
    detailVisible.value = false
    await loadList()
    void refreshListingReviewUnread()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(getErrorMessage(error, '审核失败'))
    }
  }
}

// ---------- 一键通过当前所有待审核工单 ----------
const batchApproving = ref(false)

const handleApproveAll = async (): Promise<void> => {
  if (batchApproving.value) return

  let pendingCount = 0
  try {
    pendingCount = await fetchPendingProductListingCount()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '读取待审核数量失败'))
    return
  }
  if (pendingCount === 0) {
    ElMessage.info('当前没有待审核的上架申请')
    return
  }

  try {
    await ElMessageBox.confirm(
      `当前有 ${pendingCount} 条待审核上架申请，确认全部通过并上架？`,
      '一键通过审核',
      {
        confirmButtonText: '全部通过',
        cancelButtonText: '取消',
        type: 'warning',
      }
    )
  } catch {
    return
  }

  batchApproving.value = true
  try {
    const result = await approveAllPendingProductListingRequests()
    if (result.total === 0) {
      ElMessage.info('当前没有待审核的上架申请')
    } else if (result.failureCount === 0) {
      ElMessage.success(`已通过 ${result.successCount} 条上架申请`)
    } else {
      // 失败原因逐条展示，方便直接排查；列表刷新后剩余待审核即为失败项
      const text = [
        `成功 ${result.successCount} 条，失败 ${result.failureCount} 条：`,
        ...result.failures.map(
          (item, index) => `${index + 1}. ${item.productTitle || item.productId}：${item.reason}`
        ),
      ].join('\n')
      await ElMessageBox.alert(
        h('div', { style: 'white-space: pre-line; line-height: 20px; max-height: 320px; overflow-y: auto' }, text),
        '一键通过结果',
        { confirmButtonText: '知道了', type: 'warning' }
      )
    }
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '一键通过失败'))
  } finally {
    batchApproving.value = false
    await loadList()
    void refreshListingReviewUnread()
  }
}

// ---------- 已上架产品调整订单资源分配 ----------
const scopeDialogVisible = ref(false)
const scopeProductId = ref('')
const scopeProducts = ref<Array<{ id: string; title: string }>>([])
const scopeProductsLoading = ref(false)
const scopeLoading = ref(false)
const scopeSaving = ref(false)
const scopeValue = ref<ProductTeamScopeValue>({ ...EMPTY_TEAM_SCOPE })

/** 已上架产品搜索：复用产品列表接口的 adminMode（管理员可见全部上架产品） */
const searchScopeProducts = async (query: string): Promise<void> => {
  scopeProductsLoading.value = true
  try {
    const res = await get<{ list: Array<{ id: string; title: string }> }>('/products', {
      adminMode: 'true',
      status: 'published',
      pageSize: 100,
      keyword: query || '',
    })
    scopeProducts.value = (res.data.list || []).map((item) => ({ id: item.id, title: item.title }))
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载已上架产品失败'))
  } finally {
    scopeProductsLoading.value = false
  }
}

const openScopeDialog = (): void => {
  scopeDialogVisible.value = true
  scopeProductId.value = ''
  scopeValue.value = { ...EMPTY_TEAM_SCOPE }
  scopeProducts.value = []
  void ensureTeamOptions()
  void searchScopeProducts('')
}

/** 选中产品后回显当前分配 */
const handleScopeProductChange = async (productId: string): Promise<void> => {
  if (!productId) {
    scopeValue.value = { ...EMPTY_TEAM_SCOPE }
    return
  }
  scopeLoading.value = true
  try {
    const scopes = await fetchProductTeamScopes([productId])
    const scope = scopes[productId]
    scopeValue.value = scope
      ? { mode: scope.mode, teamNames: [...scope.teamNames] }
      : { ...EMPTY_TEAM_SCOPE }
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '读取订单资源分配失败'))
  } finally {
    scopeLoading.value = false
  }
}

const handleSaveScope = async (): Promise<void> => {
  if (!scopeProductId.value) return
  const invalidScope = validateScope(scopeValue.value)
  if (invalidScope) {
    ElMessage.warning(invalidScope)
    return
  }
  scopeSaving.value = true
  try {
    await updateProductTeamScope(scopeProductId.value, scopeValue.value)
    ElMessage.success('订单资源分配已更新')
    scopeDialogVisible.value = false
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '保存订单资源分配失败'))
  } finally {
    scopeSaving.value = false
  }
}

onMounted(() => {
  void loadList()
  void refreshListingReviewUnread()
})
</script>

<style scoped>
/* 移动端下拉刷新指示器（桌面端隐藏） */
.pull-refresh {
  display: none;
}

.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.status-select {
  width: 120px;
}

.keyword-input {
  width: 280px;
}

.product-title {
  color: var(--el-text-color-primary);
  font-size: 13px;
  line-height: 20px;
  word-break: break-word;
}

.source-tag {
  margin-left: 6px;
}

.muted {
  color: var(--el-text-color-placeholder);
  font-size: 12px;
}

.remark {
  margin-top: 2px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  word-break: break-word;
}

.empty {
  padding: 24px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.pagination {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

.mobile-list {
  display: none;
}

.detail-body {
  min-height: 120px;
}

.detail-head {
  display: flex;
  gap: 16px;
}

.detail-cover {
  flex: none;
  width: 160px;
  height: 80px;
  border-radius: 6px;
  background: var(--el-fill-color-light);
}

.detail-main {
  flex: 1;
  min-width: 0;
}

.detail-title {
  color: var(--el-text-color-primary);
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
  word-break: break-word;
}

.detail-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin-top: 8px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.detail-block {
  margin-top: 14px;
}

.detail-block.is-warning {
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--el-color-warning-light-9);
}

.detail-label {
  margin-bottom: 4px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.detail-text {
  max-height: 220px;
  overflow-y: auto;
  color: var(--el-text-color-primary);
  font-size: 13px;
  line-height: 20px;
  white-space: pre-wrap;
  word-break: break-word;
}

.option-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  align-items: baseline;
}

.option-row + .option-row {
  margin-top: 4px;
}

.option-label {
  color: var(--el-text-color-primary);
}

.option-link {
  color: var(--el-color-primary);
  word-break: break-all;
}

.option-scan-image {
  width: 84px;
  height: 84px;
  object-fit: contain;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 4px;
  background: #fff;
}

.scope-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scope-product-select {
  width: 100%;
}

@media (max-width: 768px) {
  .desktop-only {
    display: none;
  }

  .pull-refresh {
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    transition: height 0.2s ease;
  }

  .status-select {
    width: 100px;
  }

  .keyword-input {
    flex: 1 1 160px;
    width: auto;
  }

  .mobile-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .review-card {
    padding: 12px;
    border-radius: 10px;
    background: var(--el-bg-color);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.06);
  }

  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .card-time {
    color: var(--el-text-color-placeholder);
    font-size: 12px;
  }

  .card-title {
    margin-top: 8px;
    color: var(--el-text-color-primary);
    font-size: 14px;
    line-height: 20px;
    word-break: break-word;
  }

  .card-meta {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: 6px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    word-break: break-word;
  }

  .card-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 10px;
  }
}
</style>
