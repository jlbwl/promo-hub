<template>
  <div class="material-tab">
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
        :loading="loading"
        @click="loadList"
      >
        刷新
      </el-button>
    </div>

    <el-table
      v-loading="loading"
      :data="list"
      row-key="id"
      class="material-table"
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
  }
}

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
</style>
