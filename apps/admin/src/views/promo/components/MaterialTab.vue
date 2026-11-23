<template>
  <div
    class="material-tab"
    @touchstart="onTouchStart"
    @touchmove="onTouchMove"
    @touchend="onTouchEnd"
    @touchcancel="onTouchEnd"
  >
    <div class="toolbar">
      <el-input
        v-model="keyword"
        placeholder="搜索标题"
        clearable
        class="toolbar-search"
        @keyup.enter="handleSearch"
        @clear="handleSearch"
      />
      <el-select
        v-model="status"
        class="toolbar-status"
        @change="handleSearch"
      >
        <el-option
          label="全部状态"
          value="all"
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
          label="已归档"
          value="archived"
        />
      </el-select>
      <el-button
        type="primary"
        @click="openCreate"
      >
        新建攻略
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
      :style="{ height: `${distance}px` }"
    >
      <span v-if="refreshing || distance > 0">
        {{ refreshing ? '正在刷新…' : distance >= PULL_THRESHOLD ? '松开刷新' : '下拉刷新' }}
      </span>
    </div>

    <el-table
      v-loading="loading"
      :data="list"
      row-key="id"
      class="material-table desktop-only"
    >
      <el-table-column
        label="封面"
        width="120"
      >
        <template #default="{ row }">
          <div
            v-if="row.coverImage"
            class="cover-thumb"
            :style="{ backgroundImage: `url(${row.coverImage})` }"
          />
          <span
            v-else
            class="muted"
          >未上传</span>
        </template>
      </el-table-column>
      <el-table-column
        label="标题"
        min-width="200"
      >
        <template #default="{ row }">
          <div class="cell-title">
            {{ row.title }}
          </div>
          <div
            v-if="row.summary"
            class="cell-sub"
          >
            {{ row.summary }}
          </div>
        </template>
      </el-table-column>
      <el-table-column
        label="排序"
        width="80"
        prop="sort"
      />
      <el-table-column
        label="状态"
        width="100"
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
        label="轮播引用"
        width="100"
      >
        <template #default="{ row }">
          {{ row.bannerRefCount || 0 }} 张
        </template>
      </el-table-column>
      <el-table-column
        label="更新时间"
        width="180"
      >
        <template #default="{ row }">
          {{ formatTime(row.updatedAt) }}
        </template>
      </el-table-column>
      <el-table-column
        label="操作"
        width="220"
        fixed="right"
      >
        <template #default="{ row }">
          <el-button
            link
            type="primary"
            @click="openEdit(row)"
          >
            编辑
          </el-button>
          <el-button
            v-if="row.status === 'published'"
            link
            type="warning"
            @click="handleToggleStatus(row, 'draft')"
          >
            下线
          </el-button>
          <el-button
            v-else-if="row.status === 'draft'"
            link
            type="success"
            @click="handleToggleStatus(row, 'published')"
          >
            上线
          </el-button>
          <el-button
            v-if="row.status !== 'archived'"
            link
            type="danger"
            @click="handleArchive(row)"
          >
            归档
          </el-button>
          <span
            v-else
            class="muted"
          >已归档</span>
        </template>
      </el-table-column>
      <template #empty>
        <div class="empty">
          还没有攻略，先「新建攻略」并上传封面与正文
        </div>
      </template>
    </el-table>

    <!-- 移动端：一列多行卡片，左滑露出操作菜单 -->
    <div
      v-loading="loading"
      class="mobile-list"
    >
      <SwipeActionCell
        v-for="row in list"
        :key="row.id"
        class="promo-swipe"
        :open="openId === row.id"
        @update:open="handleSwipeOpen(row.id, $event)"
      >
        <article class="promo-card material-card">
          <div
            v-if="row.coverImage"
            class="card-cover"
            :style="{ backgroundImage: `url(${row.coverImage})` }"
          />
          <div
            v-else
            class="card-cover card-cover-empty"
          >
            未上传封面
          </div>
          <div class="card-body">
            <div class="card-title">
              {{ row.title }}
            </div>
            <div
              v-if="row.summary"
              class="card-sub"
            >
              {{ row.summary }}
            </div>
            <div class="card-meta">
              <el-tag
                :type="statusTagType(row.status)"
                size="small"
              >
                {{ statusLabel(row.status) }}
              </el-tag>
              <span>排序 {{ row.sort }}</span>
              <span>引用 {{ row.bannerRefCount || 0 }} 张</span>
            </div>
            <div class="card-time">
              更新 {{ formatTime(row.updatedAt) }}
            </div>
          </div>
        </article>
        <!-- 操作菜单：按当前状态给出可执行项，宽度由组件按按钮实际宽度测量 -->
        <template #actions="{ open }">
          <button
            type="button"
            class="swipe-action is-edit"
            :tabindex="open ? 0 : -1"
            @click="editFromSwipe(row)"
          >
            编辑
          </button>
          <button
            v-if="row.status === 'published'"
            type="button"
            class="swipe-action is-offline"
            :tabindex="open ? 0 : -1"
            @click="toggleFromSwipe(row, 'draft')"
          >
            下线
          </button>
          <button
            v-else-if="row.status === 'draft'"
            type="button"
            class="swipe-action is-publish"
            :tabindex="open ? 0 : -1"
            @click="toggleFromSwipe(row, 'published')"
          >
            上线
          </button>
          <button
            v-if="row.status !== 'archived'"
            type="button"
            class="swipe-action is-danger"
            :tabindex="open ? 0 : -1"
            @click="archiveFromSwipe(row)"
          >
            归档
          </button>
        </template>
      </SwipeActionCell>
      <div
        v-if="!loading && list.length === 0"
        class="empty"
      >
        还没有攻略，先「新建攻略」并上传封面与正文
      </div>
    </div>

    <div class="pager">
      <el-pagination
        v-model:current-page="page"
        v-model:page-size="pageSize"
        :total="total"
        :page-sizes="[10, 20, 50]"
        layout="total, sizes, prev, pager, next"
        @current-change="loadList"
        @size-change="handleSizeChange"
      />
    </div>

    <MaterialEditDialog
      v-model="dialogVisible"
      :material="editing"
      @saved="loadList"
    />
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatDate } from '@promo/shared/utils/helpers'
import MaterialEditDialog from './MaterialEditDialog.vue'
import SwipeActionCell from '@promo/shared/components/SwipeActionCell.vue'
import { PULL_THRESHOLD, usePullRefresh } from '../composables/usePullRefresh'
import {
  archiveMaterial,
  fetchMaterials,
  setMaterialStatus,
  type AdminPromoMaterial,
} from '../api'

const loading = ref(false)
const list = ref<AdminPromoMaterial[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const keyword = ref('')
const status = ref('all')

const dialogVisible = ref(false)
const editing = ref<AdminPromoMaterial | null>(null)

// 移动端卡片左滑与下拉刷新
const openId = ref<string | null>(null)

const handleSwipeOpen = (id: string, open: boolean) => {
  if (open) {
    openId.value = id
  } else if (openId.value === id) {
    openId.value = null
  }
}

/** 列表重载或发起操作前复位展开态，避免弹窗背后留着已滑走的卡片 */
const closeSwipe = () => {
  openId.value = null
}

const statusLabel = (value: string): string =>
  ({ draft: '草稿', published: '已发布', archived: '已归档' })[value] || value

const statusTagType = (value: string): 'success' | 'info' | 'warning' => {
  if (value === 'published') return 'success'
  if (value === 'draft') return 'warning'
  return 'info'
}

/** 后端返回的时间是 UTC ISO，统一按北京时间展示到分钟 */
const formatTime = (value: string): string => (value ? formatDate(value, 'YYYY-MM-DD HH:mm') : '-')

const loadList = async () => {
  loading.value = true
  try {
    const result = await fetchMaterials({
      keyword: keyword.value.trim() || undefined,
      status: status.value,
      page: page.value,
      pageSize: pageSize.value,
    })
    list.value = result.list
    total.value = result.total
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载攻略列表失败'))
  } finally {
    loading.value = false
    closeSwipe()
  }
}

// 下拉刷新沿用同一套列表加载逻辑（保留当前筛选与分页）
const { distance, refreshing, onTouchStart, onTouchMove, onTouchEnd } = usePullRefresh(loadList)

const handleSearch = () => {
  page.value = 1
  void loadList()
}

const handleSizeChange = () => {
  page.value = 1
  void loadList()
}

const openCreate = () => {
  editing.value = null
  dialogVisible.value = true
}

const openEdit = (row: AdminPromoMaterial) => {
  editing.value = row
  dialogVisible.value = true
}

const handleToggleStatus = async (row: AdminPromoMaterial, target: 'draft' | 'published') => {
  try {
    await setMaterialStatus(row.id, target)
    ElMessage.success(target === 'published' ? '已上线' : '已下线')
    await loadList()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, target === 'published' ? '上线失败' : '下线失败'))
  }
}

const handleArchive = async (row: AdminPromoMaterial) => {
  try {
    await ElMessageBox.confirm(
      `归档后「${row.title}」在用户端不可见，且不能恢复。确认归档？`,
      '归档攻略',
      { type: 'warning', confirmButtonText: '归档', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  try {
    await archiveMaterial(row.id)
    ElMessage.success('已归档')
    await loadList()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '归档失败'))
  }
}

// 左滑菜单操作：执行前先收起，避免弹窗后卡片仍保持展开
const editFromSwipe = (row: AdminPromoMaterial) => {
  closeSwipe()
  openEdit(row)
}

const toggleFromSwipe = async (row: AdminPromoMaterial, target: 'draft' | 'published') => {
  closeSwipe()
  await handleToggleStatus(row, target)
}

const archiveFromSwipe = async (row: AdminPromoMaterial) => {
  closeSwipe()
  await handleArchive(row)
}

onMounted(() => {
  void loadList()
})
</script>

<style scoped>
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.toolbar-search {
  width: 220px;
}

.toolbar-status {
  width: 130px;
}

.cover-thumb {
  width: 96px;
  height: 48px;
  border-radius: 4px;
  background-size: cover;
  background-position: center;
  background-color: var(--el-fill-color-light);
}

.cell-title {
  font-weight: 500;
}

.cell-sub {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.muted {
  color: var(--el-text-color-placeholder);
  font-size: 12px;
}

.empty {
  padding: 24px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

/* 移动端卡片列表：默认不渲染占位，断点内才显示 */
.mobile-list {
  display: none;
}

/* 移动端下拉刷新指示器：桌面端隐藏 */
.pull-refresh {
  display: none;
}

@media (max-width: 768px) {
  .desktop-only {
    display: none;
  }

  .mobile-list {
    display: block;
    padding: 0 0 12px;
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

  /* 纵向卡片：一列多行、宽度占满；外框挂在组件根节点，圆角由组件统一裁切 */
  .promo-swipe {
    border: 1px solid var(--el-border-color-lighter);
    box-shadow: 0 1px 4px rgb(0 0 0 / 4%);
  }

  .promo-swipe + .promo-swipe {
    margin-top: 10px;
  }

  .card-cover {
    height: 120px;
    background-size: cover;
    background-position: center;
    background-color: var(--el-fill-color-light);
  }

  .card-cover-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--el-text-color-placeholder);
    font-size: 12px;
  }

  .card-body {
    padding: 10px 12px 6px;
  }

  .card-title {
    font-size: 14px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .card-sub {
    margin-top: 2px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .card-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 8px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
  }

  .card-time {
    margin-top: 6px;
    color: var(--el-text-color-placeholder);
    font-size: 12px;
  }

  .toolbar-search,
  .toolbar-status {
    width: auto;
    flex: 1 1 140px;
  }

  .pager {
    justify-content: center;
  }
}
</style>
