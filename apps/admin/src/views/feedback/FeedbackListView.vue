<template>
  <div
    ref="pageRef"
    class="feedback-view"
  >
    <div class="toolbar">
      <el-select
        v-model="status"
        class="status-select"
        @change="handleFilter"
      >
        <el-option
          label="全部"
          value="all"
        />
        <el-option
          label="未读"
          value="unread"
        />
        <el-option
          label="已处理"
          value="processed"
        />
      </el-select>
      <el-input
        v-model="keyword"
        class="keyword-input"
        placeholder="搜索内容 / 昵称 / 手机号 / 团队"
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
            :type="row.status === 'unread' ? 'warning' : 'success'"
            size="small"
          >
            {{ row.status === 'unread' ? '未读' : '已处理' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column
        label="反馈内容"
        min-width="240"
      >
        <template #default="{ row }">
          <div
            class="feedback-content"
            @click="openDetail(row)"
          >
            {{ row.content }}
          </div>
          <el-button
            link
            type="primary"
            size="small"
            @click="openDetail(row)"
          >
            查看全文
          </el-button>
        </template>
      </el-table-column>
      <el-table-column
        label="提交人"
        min-width="140"
      >
        <template #default="{ row }">
          <div>{{ row.submitterName || '—' }}</div>
          <div class="muted">
            {{ row.submitterPhone || '—' }}
          </div>
        </template>
      </el-table-column>
      <el-table-column
        label="身份"
        width="100"
      >
        <template #default="{ row }">
          {{ roleLabel(row.submitterRole) }}
        </template>
      </el-table-column>
      <el-table-column
        label="团队"
        min-width="120"
      >
        <template #default="{ row }">
          {{ row.teamName || '—' }}
        </template>
      </el-table-column>
      <el-table-column
        label="联系方式"
        min-width="130"
      >
        <template #default="{ row }">
          {{ row.contact || '—' }}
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
        label="处理信息"
        width="170"
      >
        <template #default="{ row }">
          <template v-if="row.status === 'processed'">
            <div>{{ row.handledBy || '—' }}</div>
            <div class="muted">
              {{ formatTime(row.handledAt) }}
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
        width="120"
        fixed="right"
      >
        <template #default="{ row }">
          <el-button
            link
            :type="row.status === 'unread' ? 'success' : 'warning'"
            @click="toggleStatus(row)"
          >
            {{ row.status === 'unread' ? '标记已处理' : '撤销处理' }}
          </el-button>
        </template>
      </el-table-column>
      <template #empty>
        <div class="empty">
          还没有收到反馈
        </div>
      </template>
    </el-table>

    <!-- 移动端：单列卡片，只保留查看全文与状态切换 -->
    <div
      v-loading="loading"
      class="mobile-list"
    >
      <article
        v-for="row in list"
        :key="row.id"
        class="feedback-card"
        @click="openDetail(row)"
      >
        <div class="card-head">
          <el-tag
            :type="row.status === 'unread' ? 'warning' : 'success'"
            size="small"
          >
            {{ row.status === 'unread' ? '未读' : '已处理' }}
          </el-tag>
          <span class="card-time">{{ formatTime(row.createdAt) }}</span>
        </div>
        <div class="card-content">
          {{ row.content }}
        </div>
        <div class="card-meta">
          <span>{{ row.submitterName || '—' }}</span>
          <span>{{ roleLabel(row.submitterRole) }}</span>
          <span>{{ row.teamName || '—' }}</span>
        </div>
        <div
          v-if="row.contact || row.submitterPhone"
          class="card-contact"
        >
          联系方式：{{ row.contact || row.submitterPhone }}
        </div>
        <div class="card-actions">
          <el-button
            size="small"
            :type="row.status === 'unread' ? 'success' : 'warning'"
            @click.stop="toggleStatus(row)"
          >
            {{ row.status === 'unread' ? '标记已处理' : '撤销处理' }}
          </el-button>
        </div>
      </article>
      <div
        v-if="!loading && list.length === 0"
        class="empty"
      >
        还没有收到反馈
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
      title="反馈详情"
      width="560px"
    >
      <template v-if="detail">
        <div class="detail-meta">
          <span>提交人：{{ detail.submitterName || '—' }}</span>
          <span>身份：{{ roleLabel(detail.submitterRole) }}</span>
          <span>团队：{{ detail.teamName || '—' }}</span>
          <span>手机号：{{ detail.submitterPhone || '—' }}</span>
          <span>联系方式：{{ detail.contact || '—' }}</span>
          <span>提交时间：{{ formatTime(detail.createdAt) }}</span>
          <span
            v-if="detail.status === 'processed'"
          >处理：{{ detail.handledBy || '—' }} {{ formatTime(detail.handledAt) }}</span>
        </div>
        <div class="detail-content">
          {{ detail.content }}
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatDate } from '@promo/shared/utils/helpers'
import {
  fetchFeedback,
  setFeedbackStatus,
  type AdminFeedback,
  type FeedbackSubmitterRole,
} from './api'
import { refreshFeedbackUnread } from './useFeedbackUnread'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'

const loading = ref(false)
const list = ref<AdminFeedback[]>([])
const status = ref('all')
const keyword = ref('')
const page = ref(1)
const pageSize = 20
const total = ref(0)

const detailVisible = ref(false)
const detail = ref<AdminFeedback | null>(null)

const roleLabel = (role: FeedbackSubmitterRole): string =>
  ({ user: '团队主账户', employee: '员工', guest: '游客' })[role] || '游客'

const formatTime = (value: string | null | undefined): string =>
  value ? formatDate(value, 'YYYY-MM-DD HH:mm') : '—'

const loadList = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await fetchFeedback({
      status: status.value,
      keyword: keyword.value.trim() || undefined,
      page: page.value,
      pageSize,
    })
    list.value = result.list
    total.value = result.total
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载意见反馈失败'))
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

const openDetail = (row: AdminFeedback): void => {
  detail.value = row
  detailVisible.value = true
}

const toggleStatus = async (row: AdminFeedback): Promise<void> => {
  const target = row.status === 'unread' ? 'processed' : 'unread'
  try {
    await setFeedbackStatus(row.id, target)
    ElMessage.success(target === 'processed' ? '已标记为已处理' : '已撤销处理')
    await loadList()
    void refreshFeedbackUnread()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '操作失败'))
  }
}

onMounted(() => {
  void loadList()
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

.feedback-content {
  display: -webkit-box;
  overflow: hidden;
  color: var(--el-text-color-primary);
  font-size: 13px;
  line-height: 20px;
  word-break: break-word;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  cursor: pointer;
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

.pagination {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

.detail-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-bottom: 12px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.detail-content {
  max-height: 360px;
  overflow-y: auto;
  padding: 12px;
  border-radius: 6px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  font-size: 14px;
  line-height: 22px;
  white-space: pre-wrap;
  word-break: break-word;
}

.mobile-list {
  display: none;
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
    display: block;
  }

  .feedback-card {
    padding: 12px;
    background: #fff;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
    box-shadow: 0 1px 4px rgb(0 0 0 / 4%);
  }

  .feedback-card + .feedback-card {
    margin-top: 10px;
  }

  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .card-time {
    color: var(--el-text-color-placeholder);
    font-size: 12px;
  }

  .card-content {
    display: -webkit-box;
    overflow: hidden;
    margin-top: 8px;
    color: var(--el-text-color-primary);
    font-size: 13px;
    line-height: 20px;
    word-break: break-word;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
  }

  .card-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 12px;
    margin-top: 8px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
  }

  .card-contact {
    margin-top: 6px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    word-break: break-all;
  }

  .card-actions {
    margin-top: 10px;
    text-align: right;
  }
}
</style>
