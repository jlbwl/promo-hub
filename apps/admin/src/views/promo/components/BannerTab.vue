<template>
  <div class="banner-tab">
    <div class="toolbar">
      <el-button
        type="primary"
        @click="openCreate"
      >
        新建轮播
      </el-button>
      <el-button
        :loading="loading"
        @click="loadList"
      >
        刷新
      </el-button>
      <span class="tip">首页轮播按排序升序展示；指向攻略的轮播，文案自动取攻略标题</span>
    </div>

    <el-table
      v-loading="loading"
      :data="list"
      row-key="id"
      class="desktop-only"
    >
      <el-table-column
        label="预览"
        width="180"
      >
        <template #default="{ row }">
          <div
            class="banner-thumb"
            :style="{ backgroundImage: `url(${row.imageUrl})` }"
          />
        </template>
      </el-table-column>
      <el-table-column
        label="备注"
        min-width="180"
      >
        <template #default="{ row }">
          {{ row.title || '-' }}
        </template>
      </el-table-column>
      <el-table-column
        label="点击跳转"
        min-width="200"
      >
        <template #default="{ row }">
          <template v-if="row.linkType === 'material'">
            <span>{{ row.materialTitle || '（攻略已删除）' }}</span>
            <el-tag
              v-if="row.materialStatus && row.materialStatus !== 'published'"
              type="info"
              size="small"
              class="inline-tag"
            >
              攻略未发布，轮播不展示
            </el-tag>
          </template>
          <template v-else-if="row.linkType === 'url'">
            <span class="link">{{ row.linkUrl }}</span>
          </template>
          <span
            v-else
            class="muted"
          >不可点击</span>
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
            :type="row.status === 'published' ? 'success' : row.status === 'draft' ? 'warning' : 'info'"
            size="small"
          >
            {{ statusLabel(row.status) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column
        label="更新时间"
        width="170"
      >
        <template #default="{ row }">
          {{ formatTime(row.updatedAt) }}
        </template>
      </el-table-column>
      <el-table-column
        label="操作"
        width="200"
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
          还没有后台轮播。未配置时用户端首页不展示轮播区
        </div>
      </template>
    </el-table>

    <!-- 移动端：横向滑动卡片，覆盖预览、备注、跳转、排序、状态与操作 -->
    <div
      v-loading="loading"
      class="mobile-list"
    >
      <article
        v-for="row in list"
        :key="row.id"
        class="promo-card banner-card"
      >
        <div
          class="card-cover"
          :style="{ backgroundImage: `url(${row.imageUrl})` }"
        />
        <div class="card-body">
          <div class="card-title">
            {{ row.title || '未填写备注' }}
          </div>
          <div class="card-jump">
            <template v-if="row.linkType === 'material'">
              <span>跳转攻略：{{ row.materialTitle || '（攻略已删除）' }}</span>
              <el-tag
                v-if="row.materialStatus && row.materialStatus !== 'published'"
                type="info"
                size="small"
              >
                攻略未发布，轮播不展示
              </el-tag>
            </template>
            <span
              v-else-if="row.linkType === 'url'"
              class="link"
            >外链：{{ row.linkUrl }}</span>
            <span
              v-else
              class="muted"
            >不可点击</span>
          </div>
          <div class="card-meta">
            <el-tag
              :type="row.status === 'published' ? 'success' : row.status === 'draft' ? 'warning' : 'info'"
              size="small"
            >
              {{ statusLabel(row.status) }}
            </el-tag>
            <span>排序 {{ row.sort }}</span>
          </div>
          <div class="card-time">
            更新 {{ formatTime(row.updatedAt) }}
          </div>
          <div class="card-actions">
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
          </div>
        </div>
      </article>
      <div
        v-if="!loading && list.length === 0"
        class="empty"
      >
        还没有后台轮播。未配置时用户端首页不展示轮播区
      </div>
    </div>

    <BannerEditDialog
      v-model="dialogVisible"
      :banner="editing"
      @saved="loadList"
    />
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatDate } from '@promo/shared/utils/helpers'
import BannerEditDialog from './BannerEditDialog.vue'
import {
  archiveBanner,
  fetchBanners,
  setBannerStatus,
  type AdminPromoBanner,
} from '../api'

const loading = ref(false)
const list = ref<AdminPromoBanner[]>([])
const dialogVisible = ref(false)
const editing = ref<AdminPromoBanner | null>(null)

const statusLabel = (value: string): string =>
  ({ draft: '草稿', published: '已上线', archived: '已归档' })[value] || value

const formatTime = (value: string): string => (value ? formatDate(value, 'YYYY-MM-DD HH:mm') : '-')

const loadList = async () => {
  loading.value = true
  try {
    list.value = await fetchBanners()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载轮播失败'))
  } finally {
    loading.value = false
  }
}

const openCreate = () => {
  editing.value = null
  dialogVisible.value = true
}

const openEdit = (row: AdminPromoBanner) => {
  editing.value = row
  dialogVisible.value = true
}

const handleToggleStatus = async (row: AdminPromoBanner, target: 'draft' | 'published') => {
  try {
    await setBannerStatus(row.id, target)
    ElMessage.success(target === 'published' ? '已上线' : '已下线')
    await loadList()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, target === 'published' ? '上线失败' : '下线失败'))
  }
}

const handleArchive = async (row: AdminPromoBanner) => {
  try {
    await ElMessageBox.confirm(
      `归档后该轮播在首页不再展示且不能恢复。确认归档？`,
      '归档轮播',
      { type: 'warning', confirmButtonText: '归档', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  try {
    await archiveBanner(row.id)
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
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.tip {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.banner-thumb {
  width: 160px;
  height: 80px;
  border-radius: 4px;
  background-size: cover;
  background-position: center;
  background-color: var(--el-fill-color-light);
}

.inline-tag {
  margin-left: 6px;
}

.link {
  word-break: break-all;
  font-size: 12px;
  color: var(--el-text-color-secondary);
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

/* 移动端卡片列表：默认隐藏，768px 以下启用横向吸附滑动 */
.mobile-list {
  display: none;
}

@media (max-width: 768px) {
  .desktop-only {
    display: none;
  }

  .tip {
    flex: 1 1 100%;
  }

  .mobile-list {
    display: flex;
    gap: 12px;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    overscroll-behavior-x: contain;
    -webkit-overflow-scrolling: touch;
    padding: 4px 2px 12px;
    scrollbar-width: none;
  }

  .mobile-list::-webkit-scrollbar {
    display: none;
  }

  .promo-card {
    flex: 0 0 82%;
    scroll-snap-align: start;
    background: #fff;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
    overflow: hidden;
    box-shadow: 0 1px 4px rgb(0 0 0 / 4%);
  }

  .card-cover {
    height: 118px;
    background-size: cover;
    background-position: center;
    background-color: var(--el-fill-color-light);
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

  .card-jump {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 6px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    word-break: break-all;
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

  .card-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 6px;
    border-top: 1px solid var(--el-border-color-lighter);
    padding-top: 6px;
    margin-bottom: 4px;
  }
}
</style>
