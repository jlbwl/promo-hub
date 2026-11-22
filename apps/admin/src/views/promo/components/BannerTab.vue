<template>
  <div
    class="banner-tab"
    @touchstart="onTouchStart"
    @touchmove="onTouchMove"
    @touchend="onTouchEnd"
    @touchcancel="onTouchEnd"
  >
    <div class="toolbar">
      <el-button
        type="primary"
        @click="openCreate"
      >
        新建轮播
      </el-button>
      <el-button
        class="desktop-only"
        :loading="loading"
        @click="loadList"
      >
        刷新
      </el-button>
      <span class="tip">首页轮播按排序升序展示；指向攻略的轮播，文案自动取攻略标题</span>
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
          <template v-else-if="row.linkType === 'feedback'">
            <span>意见反馈页</span>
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

    <!-- 移动端：一列多行卡片，左滑露出操作菜单 -->
    <div
      v-loading="loading"
      class="mobile-list"
    >
      <article
        v-for="row in list"
        :key="row.id"
        class="promo-card banner-card"
        :class="{ 'is-dragging': dragState.tracking && dragState.id === row.id }"
      >
        <div
          class="swipe-content"
          :style="{ transform: `translateX(${offsetOf(row.id, panelWidthOf(row))}px)` }"
          @touchstart="onSwipeStart(row.id, $event, panelWidthOf(row))"
          @touchmove="onSwipeMove(row.id, $event)"
          @touchend="onSwipeEnd(row.id)"
          @touchcancel="onSwipeEnd(row.id)"
          @click="closeSwipe"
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
                v-else-if="row.linkType === 'feedback'"
              >跳转：意见反馈</span>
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
          </div>
        </div>
        <!-- 操作菜单：单行多列，与卡片等高，随左滑露出 -->
        <div
          class="swipe-actions"
          :style="{ width: `${panelWidthOf(row)}px` }"
          @click.stop
        >
          <el-button
            type="primary"
            size="small"
            class="swipe-btn"
            @click="editFromSwipe(row)"
          >
            编辑
          </el-button>
          <el-button
            v-if="row.status === 'published'"
            type="warning"
            size="small"
            class="swipe-btn"
            @click="toggleFromSwipe(row, 'draft')"
          >
            下线
          </el-button>
          <el-button
            v-else-if="row.status === 'draft'"
            type="success"
            size="small"
            class="swipe-btn"
            @click="toggleFromSwipe(row, 'published')"
          >
            上线
          </el-button>
          <el-button
            v-if="row.status !== 'archived'"
            type="danger"
            size="small"
            class="swipe-btn"
            @click="archiveFromSwipe(row)"
          >
            归档
          </el-button>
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
import { actionPanelWidth, useSwipeActions } from '../composables/useSwipeActions'
import { PULL_THRESHOLD, usePullRefresh } from '../composables/usePullRefresh'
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

// 移动端卡片左滑与下拉刷新
const {
  dragState,
  offsetOf,
  onTouchStart: onSwipeStart,
  onTouchMove: onSwipeMove,
  onTouchEnd: onSwipeEnd,
  close: closeSwipe,
} = useSwipeActions()

// 卡片操作数：已归档只剩编辑，其余为编辑 + 上下线 + 归档
const actionCountOf = (row: AdminPromoBanner): number => (row.status === 'archived' ? 1 : 3)
const panelWidthOf = (row: AdminPromoBanner): number => actionPanelWidth(actionCountOf(row))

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
    closeSwipe()
  }
}

// 下拉刷新沿用同一套列表加载逻辑
const { distance, refreshing, onTouchStart, onTouchMove, onTouchEnd } = usePullRefresh(loadList)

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

// 左滑菜单操作：执行前先收起，避免弹窗后卡片仍保持展开
const editFromSwipe = (row: AdminPromoBanner) => {
  closeSwipe()
  openEdit(row)
}

const toggleFromSwipe = async (row: AdminPromoBanner, target: 'draft' | 'published') => {
  closeSwipe()
  await handleToggleStatus(row, target)
}

const archiveFromSwipe = async (row: AdminPromoBanner) => {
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

/* 移动端卡片列表：默认隐藏，768px 以下启用纵向卡片 */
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

  .tip {
    flex: 1 1 100%;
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

  /* 纵向卡片：一列多行、宽度占满 */
  .promo-card {
    position: relative;
    overflow: hidden;
    background: #fff;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
    box-shadow: 0 1px 4px rgb(0 0 0 / 4%);
  }

  .promo-card + .promo-card {
    margin-top: 10px;
  }

  /* 卡片正文：压住右侧操作菜单，左滑时才露出；transform 会生成层叠上下文，需显式提层 */
  .swipe-content {
    position: relative;
    z-index: 1;
    background: #fff;
    transition: transform 0.22s ease;
    touch-action: pan-y;
    will-change: transform;
  }

  .promo-card.is-dragging .swipe-content {
    transition: none;
  }

  /* 操作菜单：单行多列铺满卡片高度，按钮宽度由 useSwipeActions 的 SWIPE_ACTION_ITEM_WIDTH 决定 */
  .swipe-actions {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    display: flex;
    box-sizing: border-box;
    background: #fef0f0;
  }

  .swipe-btn {
    flex: 1;
    min-width: 0;
    height: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    border: 0 !important;
    border-radius: 0 !important;
    font-size: 14px;
    font-weight: 600;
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
}
</style>
