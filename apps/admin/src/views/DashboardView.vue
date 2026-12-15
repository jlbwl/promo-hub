<template>
  <div class="dashboard">
    <!-- 统计卡片 -->
    <el-row
      :gutter="20"
      class="stat-row"
    >
      <el-col
        :xs="24"
        :sm="8"
      >
        <el-card
          shadow="hover"
          class="stat-card"
        >
          <el-statistic
            title="渠道经理总数"
            :value="stats.managerCount"
          >
            <template #prefix>
              <el-icon style="color: #409eff;">
                <User />
              </el-icon>
            </template>
          </el-statistic>
        </el-card>
      </el-col>
      <el-col
        :xs="24"
        :sm="8"
      >
        <el-card
          shadow="hover"
          class="stat-card"
        >
          <el-statistic
            title="用户总数"
            :value="stats.userCount"
          >
            <template #prefix>
              <el-icon style="color: #67c23a;">
                <UserFilled />
              </el-icon>
            </template>
          </el-statistic>
        </el-card>
      </el-col>
      <!-- 上架产品 - 可点击按钮 -->
      <el-col
        :xs="24"
        :sm="8"
      >
        <el-card
          shadow="hover"
          class="stat-card clickable"
          @click="openProductDialog"
        >
          <el-statistic
            title="上架产品"
            :value="stats.publishedProductCount"
          >
            <template #prefix>
              <el-icon style="color: #e6a23c;">
                <Goods />
              </el-icon>
            </template>
          </el-statistic>
          <div
            v-if="stats.publishedProductCount > 0"
            class="card-badge"
          >
            查看
          </div>
        </el-card>
      </el-col>
    </el-row>

    <!-- 快捷入口：视觉与栅格沿用上方统计卡片 -->
    <el-row
      :gutter="20"
      class="entry-row"
    >
      <el-col
        :xs="24"
        :sm="12"
        :md="8"
      >
        <el-card
          shadow="hover"
          class="entry-card"
          role="link"
          tabindex="0"
          @click="goDailyOrders"
          @keydown.enter.prevent="goDailyOrders"
          @keydown.space.prevent="goDailyOrders"
        >
          <span class="entry-icon">
            <el-icon><Tickets /></el-icon>
          </span>
          <span class="entry-content">
            <span class="entry-title">每日收单</span>
            <span class="entry-desc">按渠道经理查看指定日期做单数据</span>
          </span>
          <el-icon class="entry-arrow">
            <ArrowRight />
          </el-icon>
        </el-card>
      </el-col>
    </el-row>

    <!-- 每日派单：进入派单管理页并自动展开「一键派单」下拉 -->
    <el-row
      :gutter="20"
      class="entry-row"
    >
      <el-col
        :xs="24"
        :sm="12"
        :md="8"
      >
        <el-card
          shadow="hover"
          class="entry-card"
          role="link"
          tabindex="0"
          @click="goDispatchManage"
          @keydown.enter.prevent="goDispatchManage"
          @keydown.space.prevent="goDispatchManage"
        >
          <span class="entry-icon">
            <el-icon><Grid /></el-icon>
          </span>
          <span class="entry-content">
            <span class="entry-title">每日派单</span>
            <span class="entry-desc">导出派单表或生成派单图片</span>
          </span>
          <el-icon class="entry-arrow">
            <ArrowRight />
          </el-icon>
        </el-card>
      </el-col>
    </el-row>

    <!-- ====== 上架产品模态框 ====== -->
    <el-dialog
      v-model="productDialogVisible"
      title="上架产品列表"
      width="980px"
      class="mobile-fullscreen-dialog"
      append-to-body
      destroy-on-close
    >
      <div class="product-dialog-content">
        <div class="payment-summary">
          <span>
            当前上架 <strong>{{ stats.publishedProductCount }}</strong> 个产品
            <template v-if="stats.publishedProductCount > publishedProducts.length">
              （列表仅展示前 {{ publishedProducts.length }} 个）
            </template>
          </span>
        </div>

        <div
          v-loading="productLoading"
          class="desktop-only product-groups"
        >
          <section
            v-for="group in productGroups"
            :key="group.key"
            class="product-group"
            :class="{ 'is-unassigned': group.key === UNASSIGNED_MANAGER_KEY }"
          >
            <header class="product-group-header">
              <div class="product-group-title">
                <span class="product-group-name">{{ group.managerName }}</span>
                <span
                  v-if="group.teamName && group.teamName !== group.managerName"
                  class="product-group-team"
                >{{ group.teamName }}</span>
              </div>
              <span class="product-group-count">共 {{ group.products.length }} 个产品</span>
            </header>
            <el-table
              :data="group.products"
              border
              size="small"
              style="width: 100%;"
            >
              <el-table-column
                type="index"
                label="#"
                width="40"
              />
              <el-table-column
                prop="coverImage"
                label="封面"
                width="70"
                align="center"
              >
                <template #default="{ row }">
                  <el-image
                    v-if="row.coverImage"
                    :src="row.coverImage"
                    style="width: 56px; height: 42px; border-radius: 4px; background: #f5f7fa;"
                    fit="contain"
                    :preview-src-list="[row.coverImage]"
                    preview-teleported
                  />
                  <span
                    v-else
                    style="color: #ccc;"
                  >无图</span>
                </template>
              </el-table-column>
              <el-table-column
                prop="title"
                label="产品名称"
                min-width="140"
                show-overflow-tooltip
              />
              <el-table-column
                prop="price"
                label="推广费"
                width="70"
                align="right"
              >
                <template #default="{ row }">
                  <span style="font-weight: 600;">{{ row.price }}</span>
                </template>
              </el-table-column>
              <el-table-column
                label="预付比例"
                width="86"
                align="center"
              >
                <template #default="{ row }">
                  <span :class="{ 'prepay-off': isPrepayOff(row.prepayRatio) }">
                    {{ formatPrepayRatio(row.prepayRatio) }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column
                prop="stock"
                label="库存"
                width="60"
                align="center"
              >
                <template #default="{ row }">
                  <span :style="{ color: row.stock === 0 ? '#f56c6c' : row.stock > 0 ? '#e6a23c' : '#67c23a' }">
                    {{ row.stock === 0 ? '售罄' : row.stock > 0 ? row.stock : '不限' }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column
                prop="category"
                label="分类"
                width="90"
                show-overflow-tooltip
              >
                <template #default="{ row }">
                  <el-tag size="small">
                    {{ getCategoryName(row.category) }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column
                prop="publishedAt"
                label="上架时间"
                width="140"
                align="center"
              >
                <template #default="{ row }">
                  <span>{{ formatTime(row.publishedAt || row.createdAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column
                label="操作"
                width="120"
                align="center"
              >
                <template #default="{ row }">
                  <el-button
                    type="primary"
                    text
                    size="small"
                    @click="openPrepayDialog(row)"
                  >
                    预付
                  </el-button>
                  <el-button
                    type="danger"
                    text
                    size="small"
                    @click="handleOffline(row)"
                  >
                    下架
                  </el-button>
                </template>
              </el-table-column>
            </el-table>
          </section>
        </div>

        <!-- 移动端：纵向卡片列表，信息与表格列一致，封面完整展示 -->
        <div
          v-loading="productLoading"
          class="mobile-list product-cards"
        >
          <section
            v-for="group in productGroups"
            :key="group.key"
            class="product-group"
            :class="{ 'is-unassigned': group.key === UNASSIGNED_MANAGER_KEY }"
          >
            <header class="product-group-header">
              <div class="product-group-title">
                <span class="product-group-name">{{ group.managerName }}</span>
                <span
                  v-if="group.teamName && group.teamName !== group.managerName"
                  class="product-group-team"
                >{{ group.teamName }}</span>
              </div>
              <span class="product-group-count">共 {{ group.products.length }} 个产品</span>
            </header>
            <SwipeActionCell
              v-for="(row, index) in group.products"
              :key="row.id"
              class="product-swipe"
              :open="openProductId === row.id"
              @update:open="handleSwipeOpen(row.id, $event)"
            >
              <!-- 左滑露出操作区，手势与吸附参数由共享组件统一 -->
              <article class="product-card">
                <div class="product-cover">
                  <el-image
                    v-if="row.coverImage"
                    :src="row.coverImage"
                    fit="contain"
                    :preview-src-list="[row.coverImage]"
                    preview-teleported
                    class="product-cover-img"
                  />
                  <span
                    v-else
                    class="muted"
                  >无图</span>
                </div>
                <div class="product-main">
                  <div class="product-title">
                    <span class="product-index">{{ index + 1 }}</span>
                    {{ row.title }}
                  </div>
                  <div class="product-meta">
                    <span>推广费 <strong>{{ row.price }}</strong></span>
                    <span :class="{ 'prepay-off': isPrepayOff(row.prepayRatio) }">
                      预付 {{ formatPrepayRatio(row.prepayRatio) }}
                    </span>
                    <span :style="{ color: stockColor(row.stock) }">
                      库存 {{ stockText(row.stock) }}
                    </span>
                    <el-tag size="small">
                      {{ getCategoryName(row.category) }}
                    </el-tag>
                  </div>
                  <div class="product-sub">
                    上架时间：{{ formatTime(row.publishedAt || row.createdAt) }}
                  </div>
                </div>
              </article>
              <template #actions>
                <button
                  type="button"
                  class="swipe-action is-payment"
                  @click="openPrepayDialog(row)"
                >
                  预付
                </button>
                <button
                  type="button"
                  class="swipe-action is-offline"
                  @click="handleOffline(row)"
                >
                  下架
                </button>
              </template>
            </SwipeActionCell>
          </section>
          <div
            v-if="!productLoading && publishedProducts.length === 0"
            class="muted"
          >
            暂无上架产品
          </div>
        </div>

        <div class="payment-actions">
          <el-button @click="productDialogVisible = false">
            关闭
          </el-button>
        </div>
      </div>
    </el-dialog>

    <!-- ====== 设置预付比例 ====== -->
    <el-dialog
      v-model="prepayDialogVisible"
      title="设置预付比例"
      width="min(440px, 92vw)"
      append-to-body
    >
      <div
        v-if="prepayTarget"
        class="prepay-dialog"
      >
        <p class="prepay-product">
          {{ prepayTarget.title }}
        </p>
        <el-form label-width="88px">
          <el-form-item label="预付设置">
            <el-radio-group v-model="prepayForm.enabled">
              <el-radio :label="false">
                不开启
              </el-radio>
              <el-radio :label="true">
                开启
              </el-radio>
            </el-radio-group>
          </el-form-item>
          <el-form-item
            v-if="prepayForm.enabled"
            label="比例（%）"
          >
            <el-input-number
              v-model="prepayForm.value"
              :min="0"
              :max="100"
              :precision="2"
              :step="1"
              controls-position="right"
              style="width: 100%;"
            />
          </el-form-item>
        </el-form>
        <p class="prepay-tip">
          0 表示不生成预付。保存后只影响之后下单生成的佣金快照，历史订单比例不变。
        </p>
      </div>
      <template #footer>
        <el-button @click="prepayDialogVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="prepaySaving"
          @click="submitPrepayRatio"
        >
          保存
        </el-button>
      </template>
    </el-dialog>

    <!-- ====== 下架整改建议模态框 ====== -->
    <el-dialog
      v-model="offlineResultVisible"
      title="整改建议"
      width="500px"
      append-to-body
    >
      <div class="offline-result">
        <el-result
          icon="warning"
          title="产品已下架"
          sub-title="请通知所属经理进行以下整改后重新上架"
        />
        <div class="suggestion-card">
          <h4>📋 整改建议</h4>
          <ul>
            <li>检查产品信息是否完整、准确</li>
            <li>确认产品售价和库存设置合理</li>
            <li>核实产品分类是否正确</li>
            <li>确保产品封面图片清晰有效</li>
            <li>检查产品描述是否包含违规内容</li>
            <li>确认产品推广链接有效可访问</li>
          </ul>
        </div>
        <div
          v-if="offlineProduct"
          class="offline-info"
        >
          <p><strong>下架产品：</strong>{{ offlineProduct.title }}</p>
          <p><strong>所属经理：</strong>{{ getManagerName(offlineProduct.managerId) }}</p>
          <p><strong>下架时间：</strong>{{ formatTime(new Date().toISOString()) }}</p>
          <p><strong>下架理由：</strong><span style="color: #f56c6c;">{{ offlineProduct.offlineReason }}</span></p>
        </div>
      </div>
      <template #footer>
        <el-button
          type="primary"
          @click="offlineResultVisible = false"
        >
          知道了
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { formatTime as formatTimeBase } from '@promo/shared/utils/helpers'
import { computed, reactive, ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { User, UserFilled, Goods, Tickets, Grid, ArrowRight } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get, put } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { Manager, PaginatedResponse, Product } from '@promo/shared/types'
import SwipeActionCell from '@promo/shared/components/SwipeActionCell.vue'

// /admin/stats 响应结构
interface AdminStats {
  managerCount: number
  userCount: number
  publishedProductCount: number
  totalCommission: number
}

// 统计数据
const stats = reactive({
  managerCount: 0,
  userCount: 0,
  publishedProductCount: 0,
  totalCommission: 0
})

const router = useRouter()

// 每日收单：进入独立查看页（日期切换与导出在页面上完成）
const goDailyOrders = () => {
  router.push('/daily-orders')
}

// 每日派单：进入派单管理页，由页面根据 action 参数自动展开「一键派单」下拉
const goDispatchManage = () => {
  router.push({ path: '/categories', query: { action: 'dispatch' } })
}

// 上架产品弹窗
const productDialogVisible = ref(false)
const productLoading = ref(false)
const publishedProducts = ref<Product[]>([])

// 上架产品移动端卡片：左滑操作（同时只展开一张），手势由 SwipeActionCell 统一承载
const openProductId = ref<string | null>(null)

const handleSwipeOpen = (id: string, open: boolean) => {
  if (open) {
    openProductId.value = id
  } else if (openProductId.value === id) {
    openProductId.value = null
  }
}

// 下架结果弹窗
const offlineResultVisible = ref(false)
const offlineProduct = ref<Product | null>(null)

// 经理列表（用于显示经理姓名）
const managers = ref<Manager[]>([])

// 分类映射：以分类管理的数据为准；接口异常时退回内置默认值
const DEFAULT_CATEGORY_NAMES: Record<string, string> = {
  'comprehensive-instant': '综合-立返',
  'comprehensive-data': '综合-数据',
  'personal-insurance': '个养和加挂',
  'limit3-instant': '限三-立返',
  'limit3-data': '限三-数据',
  'no-limit3-instant': '不限三-立返',
  'no-limit3-data': '不限三-数据',
  'third-party-instant': '三方-立返',
  'third-party-data': '三方-数据',
  'other': '其它',
}
const categoryNames = ref<Record<string, string>>({ ...DEFAULT_CATEGORY_NAMES })

const getCategoryName = (category: string) =>
  categoryNames.value[category] || category || '--'

// 分类名称随「分类管理」变更，这里拉取最新映射，避免新增分类显示原始 slug
const fetchCategoryNames = async () => {
  try {
    const res = await get<{ list: Array<{ name: string; value: string }> }>('/categories')
    const list = res.data?.list
    if (Array.isArray(list) && list.length > 0) {
      const latest: Record<string, string> = {}
      list.forEach((item) => {
        if (item.value) latest[item.value] = item.name
      })
      categoryNames.value = { ...DEFAULT_CATEGORY_NAMES, ...latest }
    }
  } catch (error) {
    logger.error('获取分类映射失败，使用默认分类名:', error)
  }
}

// 经理映射：一次构建，分组标题与缺省名称都复用，避免逐行查找
const managerMap = computed(() => {
  const map = new Map<string, Manager>()
  managers.value.forEach((manager) => map.set(manager.id, manager))
  return map
})

// 下架结果弹窗等单条展示仍复用同一份经理映射
const getManagerName = (managerId?: string) => {
  if (!managerId) return '--'
  const manager = managerMap.value.get(managerId)
  return manager?.name || manager?.username || managerId.slice(0, 8)
}

const UNASSIGNED_MANAGER_KEY = 'unassigned'
const UNASSIGNED_MANAGER_LABEL = '未归属经理'

interface ProductManagerGroup {
  key: string
  managerName: string
  teamName?: string
  products: Product[]
}

/**
 * 上架产品按所属经理分组：
 * - 同一经理的产品保持接口返回顺序（上架时间倒序）；
 * - 分组按经理名称 zh-CN 升序排列，未归属经理的固定排在最后；
 * - 经理已被删除但产品仍保留 managerId 时，回退展示 ID 前缀，不并入未归属分组。
 */
const productGroups = computed<ProductManagerGroup[]>(() => {
  const groups = new Map<string, ProductManagerGroup>()

  publishedProducts.value.forEach((product) => {
    const managerId = product.managerId || ''
    const key = managerId || UNASSIGNED_MANAGER_KEY
    let group = groups.get(key)
    if (!group) {
      const manager = managerId ? managerMap.value.get(managerId) : undefined
      group = {
        key,
        managerName: managerId ? getManagerName(managerId) : UNASSIGNED_MANAGER_LABEL,
        teamName: manager?.teamName || undefined,
        products: [],
      }
      groups.set(key, group)
    }
    group.products.push(product)
  })

  return [...groups.values()].sort((a, b) => {
    const aUnassigned = a.key === UNASSIGNED_MANAGER_KEY
    const bUnassigned = b.key === UNASSIGNED_MANAGER_KEY
    if (aUnassigned !== bUnassigned) return aUnassigned ? 1 : -1
    return a.managerName.localeCompare(b.managerName, 'zh-CN')
  })
})

// 格式化时间（shared 统一北京时区实现）
const formatTime = (iso: string) => formatTimeBase(iso, '--')

/** 库存展示：0 售罄、正数为剩余、未设置视为不限（与表格口径一致） */
const stockText = (stock?: number): string => {
  if (stock === 0) return '售罄'
  return stock && stock > 0 ? String(stock) : '不限'
}

const stockColor = (stock?: number): string => {
  if (stock === 0) return '#f56c6c'
  return stock && stock > 0 ? '#e6a23c' : '#67c23a'
}

// 预付比例：仅管理后台可见可改，经理端不展示
const prepayDialogVisible = ref(false)
const prepaySaving = ref(false)
const prepayTarget = ref<Product | null>(null)
const prepayForm = reactive({ enabled: false, value: 30 })

const formatPrepayRatio = (value?: number | null): string => {
  if (value === null || value === undefined) return '未开启'
  return `${Number(value).toFixed(2).replace(/\.?0+$/, '')}%`
}

const isPrepayOff = (value?: number | null): boolean =>
  value === null || value === undefined || Number(value) <= 0

const openPrepayDialog = (row: Product) => {
  prepayTarget.value = row
  const current = row.prepayRatio
  prepayForm.enabled = current !== null && current !== undefined
  prepayForm.value = current === null || current === undefined ? 30 : Number(current)
  prepayDialogVisible.value = true
}

const submitPrepayRatio = async () => {
  const target = prepayTarget.value
  if (!target) return

  let ratio: number | null = null
  if (prepayForm.enabled) {
    ratio = Number(prepayForm.value)
    if (!Number.isFinite(ratio) || ratio < 0 || ratio > 100) {
      ElMessage.error('预付比例需在 0-100 之间')
      return
    }
    if (Math.abs(ratio * 100 - Math.round(ratio * 100)) > 1e-6) {
      ElMessage.error('预付比例最多保留两位小数')
      return
    }
  }

  prepaySaving.value = true
  try {
    await put(`/admin/products/${target.id}/prepay-ratio`, { prepayRatio: ratio })
    const row = publishedProducts.value.find((item: Product) => item.id === target.id)
    if (row) row.prepayRatio = ratio
    ElMessage.success(ratio === null ? '已关闭预付比例' : `预付比例已设为 ${ratio}%`)
    prepayDialogVisible.value = false
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '设置预付比例失败'))
  } finally {
    prepaySaving.value = false
  }
}

// 获取全局统计数据
const fetchStats = async () => {
  try {
    const res = await get<AdminStats>('/admin/stats')
    if (res.data) {
      stats.managerCount = res.data.managerCount || 0
      stats.userCount = res.data.userCount || 0
      stats.publishedProductCount = res.data.publishedProductCount || 0
      stats.totalCommission = res.data.totalCommission || 0
    }
  } catch (error) {
    logger.error('获取统计数据失败:', error)
    ElMessage.error(getErrorMessage(error, '获取统计数据失败，请稍后重试'))
  }
}

// 打开上架产品弹窗
const openProductDialog = async () => {
  if (stats.publishedProductCount === 0) {
    ElMessage.info('当前没有上架产品')
    return
  }
  productDialogVisible.value = true
  openProductId.value = null
  productLoading.value = true
  try {
    // 同时获取产品列表和经理列表
    // adminMode=true 让管理员能看到所有上架产品，不受活跃经理限制
    // 后端单页上限 100，超出部分仅用于统计总数
    const [productsRes, managersRes] = await Promise.all([
      get<PaginatedResponse<Product>>('/products', { status: 'published', pageSize: 100, adminMode: true }),
      get<Manager[]>('/managers')
    ])
    publishedProducts.value = productsRes.data?.list || []
    managers.value = managersRes.data || []
  } catch {
    ElMessage.error('获取数据失败')
  } finally {
    productLoading.value = false
  }
}

// 下架产品
const handleOffline = async (row: Product) => {
  try {
    const { value: reason } = await ElMessageBox.prompt(
      `请输入下架「${row.title}」的理由（将同步通知所属经理）：`,
      '下架确认',
      {
        confirmButtonText: '确认下架',
        cancelButtonText: '取消',
        type: 'warning',
        inputPlaceholder: '请输入下架理由，例如：产品信息不完整、涉嫌违规内容等',
        inputType: 'textarea',
        inputValidator: (val: string) => {
          if (!val || !val.trim()) return '请输入下架理由'
          return true
        }
      }
    )
    await put(`/admin/products/${row.id}/offline`, { reason })
    ElMessage.success('已下架')
    // 刷新列表和统计
    publishedProducts.value = publishedProducts.value.filter((p: Product) => p.id !== row.id)
    openProductId.value = null
    stats.publishedProductCount = Math.max(0, stats.publishedProductCount - 1)
    // 显示整改建议
    offlineProduct.value = { ...row, offlineReason: reason }
    offlineResultVisible.value = true
  } catch (e) {
    const msg = getErrorMessage(e, '')
    if (e !== 'cancel' && msg) ElMessage.error(msg)
  }
}

onMounted(() => {
  fetchStats()
  fetchCategoryNames()
})
</script>

<style lang="scss" scoped>
.dashboard {
  .stat-row {
    .stat-card {
      text-align: center;
      position: relative;
      cursor: default;

      :deep(.el-statistic__head) {
        font-size: 14px;
        color: #909399;
      }

      :deep(.el-statistic__content) {
        font-size: 28px;
        font-weight: 600;
      }

      &.clickable {
        cursor: pointer;
        transition: all 0.3s;
        border: 2px solid transparent;

        &:hover {
          transform: translateY(-2px);
          box-shadow: 0 4px 16px rgba(230, 162, 60, 0.3);
          border-color: #e6a23c;
        }
      }

      .card-badge {
        position: absolute;
        top: 12px;
        right: 12px;
        padding: 2px 8px;
        border-radius: 10px;
        font-size: 11px;
        color: #fff;
        background: linear-gradient(135deg, #e6a23c, #f5c77e);
      }
    }
  }

  .entry-row {
    margin-top: 20px;
  }

  // 快捷入口卡片：沿用统计卡片的圆角、悬浮与栅格，整卡可点击
  .entry-card {
    min-height: 44px;
    cursor: pointer;
    border: 2px solid transparent;
    transition: all 0.3s;

    :deep(.el-card__body) {
      display: flex;
      align-items: center;
      gap: 12px;
      min-height: 44px;
      padding: 16px;
    }

    &:hover,
    &:focus-visible {
      border-color: #409eff;
      box-shadow: 0 4px 16px rgba(64, 158, 255, 0.25);
      outline: none;
      transform: translateY(-2px);
    }

    .entry-icon {
      display: flex;
      flex-shrink: 0;
      align-items: center;
      justify-content: center;
      width: 44px;
      height: 44px;
      font-size: 22px;
      color: #409eff;
      background: #ecf5ff;
      border-radius: 10px;
    }

    .entry-content {
      display: flex;
      flex: 1;
      flex-direction: column;
      min-width: 0;
    }

    .entry-title {
      font-size: 16px;
      font-weight: 600;
      color: #303133;
    }

    .entry-desc {
      margin-top: 4px;
      overflow-wrap: anywhere;
      font-size: 12px;
      color: #909399;
    }

    .entry-arrow {
      flex-shrink: 0;
      color: #c0c4cc;
    }
  }
}

.product-dialog-content {
  .payment-summary {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 12px 16px;
    background: #f5f7fa;
    border-radius: 8px;
    margin-bottom: 16px;
    font-size: 14px;
    color: #606266;
  }

  .payment-actions {
    display: flex;
    justify-content: flex-end;
    gap: 12px;
    margin-top: 20px;
    padding-top: 16px;
    border-top: 1px solid #ebeef5;
  }

  // 按经理分组的卡片：组头沿用每日收单的浅灰底与信息层级
  .product-groups {
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-height: 450px;
    overflow-x: hidden;
    overflow-y: auto;
    // 固定预留滚动条槽位；只用 ::-webkit-* 定制，避免 scrollbar-width/color
    // 覆盖自定义滚动条后回退成 macOS 自动隐藏的覆盖式滚动条
    scrollbar-gutter: stable;

    &::-webkit-scrollbar {
      width: 8px;
    }

    &::-webkit-scrollbar-track {
      background: #f5f7fa;
      border-radius: 4px;
    }

    &::-webkit-scrollbar-thumb {
      background: #c0c4cc;
      border-radius: 4px;

      &:hover {
        background: #909399;
      }
    }
  }

  .product-group {
    // flex-shrink 默认 1 + overflow:hidden 会让各组被压扁到 450px 内，
    // 外层因此永远不产生溢出；固定为内容高度，限高交给 .product-groups 滚动
    flex: 0 0 auto;
    overflow: hidden;
    background: #fff;
    border: 1px solid #ebeef5;
    border-radius: 8px;
  }

  .product-group-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    padding: 10px 16px;
    background: #f5f7fa;
  }

  .product-group-title {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: baseline;
    min-width: 0;
  }

  .product-group-name {
    overflow-wrap: anywhere;
    font-size: 15px;
    font-weight: 600;
    color: #303133;
  }

  .product-group-team {
    overflow-wrap: anywhere;
    font-size: 12px;
    color: #909399;
  }

  .product-group-count {
    flex-shrink: 0;
    font-size: 13px;
    color: #606266;
    white-space: nowrap;
  }

  // 未归属经理不是真实渠道，视觉上弱化，避免与正常分组混淆
  .product-group.is-unassigned .product-group-name {
    color: #909399;
  }
}

.offline-result {
  .suggestion-card {
    background: #fdf6ec;
    border: 1px solid #faecd8;
    border-radius: 8px;
    padding: 16px;
    margin: 16px 0;

    h4 {
      margin-bottom: 12px;
      color: #e6a23c;
    }

    ul {
      padding-left: 20px;
      margin: 0;

      li {
        font-size: 14px;
        color: #606266;
        line-height: 2;
      }
    }
  }

  .offline-info {
    background: #f5f7fa;
    border-radius: 8px;
    padding: 12px 16px;

    p {
      font-size: 13px;
      color: #909399;
      margin: 4px 0;

      strong {
        color: #606266;
      }
    }
  }
}

.mobile-list {
  display: none;
}

.muted {
  color: var(--el-text-color-placeholder);
  font-size: 12px;
}

@media (max-width: 768px) {
  // .product-groups 在 .product-dialog-content 内声明了 display: flex（特异性 0,3,0），
  // 单靠 .desktop-only（0,2,0）无法隐藏；此处补同级选择器，避免窄屏表格与卡片同时渲染
  .desktop-only,
  .product-dialog-content .product-groups {
    display: none;
  }

  .mobile-list {
    display: block;
  }

  // 左滑卡片外框挂在组件根节点，与每日订单/渠道列表同一套结构；圆角由组件统一裁切
  .product-swipe {
    border: 1px solid var(--el-border-color-lighter);

    & + .product-swipe {
      margin-top: 10px;
    }
  }

  .product-card {
    display: flex;
    gap: 10px;
    padding: 10px;
  }

  // 封面用固定容器 + contain：原图比例变化时留白，不裁切、不撑塌卡片
  .product-cover {
    display: flex;
    flex: 0 0 88px;
    align-items: center;
    justify-content: center;
    height: 66px;
    overflow: hidden;
    background: #f5f7fa;
    border-radius: 6px;

    :deep(.el-image) {
      width: 100%;
      height: 100%;
    }
  }

  .product-main {
    flex: 1;
    min-width: 0;
  }

  .product-title {
    overflow: hidden;
    color: #303133;
    font-size: 13px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .product-index {
    display: inline-block;
    min-width: 16px;
    margin-right: 4px;
    color: #c0c4cc;
    font-weight: 400;
  }

  .product-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 6px;
    color: #606266;
    font-size: 12px;
  }

  .product-sub {
    margin-top: 2px;
    overflow: hidden;
    color: #909399;
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  // 移动端分组只做标题分隔，卡片本身已有边框，不再叠加整组外框
  .product-cards {
    .product-group {
      overflow: visible;
      background: transparent;
      border: none;
      border-radius: 0;

      & + .product-group {
        margin-top: 14px;
      }
    }

    .product-group-header {
      padding: 0 2px 8px;
      background: transparent;
    }
  }

  .dashboard {
    .stat-row {
      :deep(.el-col) {
        margin-bottom: 12px;
      }

      .stat-card {
        // 移动端数据卡片改为横向：标题在左、数值在右
        :deep(.el-statistic) {
          display: flex;
          align-items: center;
          justify-content: space-between;
        }

        :deep(.el-statistic__head) {
          margin: 0;
          font-size: 12px;
        }

        :deep(.el-statistic__content) {
          font-size: 22px;
        }

        // 角标不再绝对定位，改为随流排在数值右侧，任何宽度都不遮挡数值
        &.clickable :deep(.el-card__body) {
          display: flex;
          align-items: center;
          gap: 8px;
        }

        &.clickable :deep(.el-statistic) {
          flex: 1;
          min-width: 0;
        }

        .card-badge {
          position: static;
          flex: 0 0 auto;
          white-space: nowrap;
        }
      }
    }

    .entry-row {
      margin-top: 12px;
    }

    .entry-card {
      :deep(.el-card__body) {
        padding: 12px;
      }

      .entry-title {
        font-size: 15px;
      }
    }
  }

  .product-dialog-content {
    .payment-summary {
      font-size: 13px;
    }
  }
}

/* 预付比例：仅管理后台展示与设置 */
.prepay-off {
  color: #909399;
}

.prepay-dialog {
  .prepay-product {
    margin: 0 0 12px;
    font-size: 13px;
    font-weight: 600;
    color: #303133;
    word-break: break-all;
  }

  .prepay-tip {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: #909399;
  }
}
</style>
