<template>
  <div class="notifications-page">
    <section class="notifications-head">
      <div>
        <h2 class="notifications-title">
          消息中心
        </h2>
        <p class="notifications-subtitle">
          <span v-if="globalUnread > 0">有 {{ globalUnread }} 条未读 · </span>
          产品被同链接更高价产品替代下架等系统通知会汇总在这里
        </p>
      </div>
      <el-button
        v-if="pageUnreadCount > 0"
        type="primary"
        plain
        size="small"
        :loading="markingAll"
        @click="handleMarkAllRead"
      >
        本页全部已读
      </el-button>
    </section>

    <div
      v-if="loading && list.length === 0"
      class="notifications-placeholder"
    >
      <el-skeleton
        :rows="4"
        animated
      />
    </div>

    <div
      v-else-if="loadError && list.length === 0"
      class="notifications-placeholder"
    >
      <p class="notifications-error">
        {{ loadError }}
      </p>
      <el-button
        type="primary"
        size="small"
        @click="loadList"
      >
        重新加载
      </el-button>
    </div>

    <el-empty
      v-else-if="list.length === 0"
      description="暂无消息"
    />

    <template v-else>
      <ul class="notification-list">
        <li
          v-for="item in list"
          :key="item.id"
          class="notification-card"
          :class="{ 'is-unread': !item.isRead }"
          role="button"
          tabindex="0"
          @click="handleOpen(item)"
          @keydown.enter="handleOpen(item)"
        >
          <header class="notification-card__head">
            <span
              v-if="!item.isRead"
              class="notification-card__dot"
              aria-label="未读"
            />
            <span class="notification-card__title">{{ item.title }}</span>
            <span class="notification-card__time">{{ formatTime(item.createdAt) }}</span>
          </header>
          <p class="notification-card__content">
            {{ item.content }}
          </p>
        </li>
      </ul>

      <div
        v-if="total > pageSize"
        class="notifications-pager"
      >
        <el-pagination
          v-model:current-page="page"
          :page-size="pageSize"
          :total="total"
          layout="prev, pager, next"
          background
          small
          @current-change="loadList"
        />
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { get, put } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { logger } from '@promo/shared/utils/logger'
import { formatTime } from '@promo/shared/utils/helpers'
import type {
  ManagerNotificationItem,
  ManagerNotificationListResult,
} from '@promo/shared/types'
import {
  refreshManagerUnread,
  setManagerUnread,
} from '../../composables/useManagerUnread'

const list = ref<ManagerNotificationItem[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const markingAll = ref(false)
const loadError = ref('')

/** 本页未读条数：批量已读按钮只作用于当前页（分页加载，避免一次拉全量） */
const pageUnreadCount = computed(() => list.value.filter((item) => !item.isRead).length)
/** 顶栏角标以接口返回的全局未读数为准：本页未读可能少于全局未读 */
const globalUnread = ref(0)

const loadList = async (): Promise<void> => {
  loading.value = true
  loadError.value = ''
  try {
    const res = await get<ManagerNotificationListResult>('/managers/me/notifications', {
      page: page.value,
      pageSize: pageSize.value,
    })
    list.value = res.data?.list || []
    total.value = Number(res.data?.total) || 0
    globalUnread.value = Number(res.data?.unreadCount) || 0
    setManagerUnread(globalUnread.value)
  } catch (error) {
    loadError.value = getErrorMessage(error, '加载消息失败')
    logger.error('[经理消息] 列表加载失败', error)
  } finally {
    loading.value = false
  }
}

/** 点开即已读：先本地置为已读（即时反馈），再落库 */
const handleOpen = async (item: ManagerNotificationItem): Promise<void> => {
  if (item.isRead) return
  item.isRead = true
  try {
    const res = await put<{ id: string; isRead: boolean; unreadCount: number }>(
      `/managers/me/notifications/${item.id}/read`
    )
    const nextUnread = Number(res.data?.unreadCount)
    if (Number.isFinite(nextUnread)) {
      globalUnread.value = nextUnread
      setManagerUnread(nextUnread)
    } else {
      void refreshManagerUnread()
    }
  } catch (error) {
    // 落库失败回滚本地状态，避免误以为已读
    item.isRead = false
    ElMessage.error(getErrorMessage(error, '标记已读失败'))
  }
}

const handleMarkAllRead = async (): Promise<void> => {
  const unreadItems = list.value.filter((item) => !item.isRead)
  if (unreadItems.length === 0) return
  markingAll.value = true
  try {
    const res = await put<{ updated: number; unreadCount: number }>(
      '/managers/me/notifications/read',
      { ids: unreadItems.map((item) => item.id) }
    )
    unreadItems.forEach((item) => {
      item.isRead = true
    })
    const nextUnread = Number(res.data?.unreadCount)
    if (Number.isFinite(nextUnread)) {
      globalUnread.value = nextUnread
      setManagerUnread(nextUnread)
    } else {
      void refreshManagerUnread()
    }
    ElMessage.success('已全部标记为已读')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '标记已读失败'))
  } finally {
    markingAll.value = false
  }
}

onMounted(() => {
  void loadList()
})
</script>

<style lang="scss" scoped>
.notifications-page {
  max-width: 860px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.notifications-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.notifications-title {
  font-size: 18px;
  font-weight: 600;
  color: #303133;
}

.notifications-subtitle {
  margin-top: 4px;
  font-size: 12px;
  color: #909399;
}

.notifications-placeholder {
  padding: 16px;
  background: #ffffff;
  border-radius: 10px;
}

.notifications-error {
  margin-bottom: 12px;
  font-size: 13px;
  color: #f56c6c;
}

.notification-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.notification-card {
  background: #ffffff;
  border: 1px solid #ebeef5;
  border-radius: 10px;
  padding: 14px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  &.is-unread {
    border-color: #c6e2ff;
    background: #f5faff;
  }

  &:focus-visible {
    outline: 2px solid #409eff;
    outline-offset: 2px;
  }
}

.notification-card__head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.notification-card__dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #f56c6c;
}

.notification-card__title {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.notification-card__time {
  flex: none;
  font-size: 12px;
  color: #909399;
}

.notification-card__content {
  margin-top: 8px;
  font-size: 13px;
  line-height: 1.6;
  color: #606266;
  white-space: pre-wrap;
  word-break: break-word;
}

.notifications-pager {
  display: flex;
  justify-content: center;
  padding: 8px 0 4px;
}

@media (max-width: 768px) {
  /* 头部改纵向：标题一行、副标题两行、按钮右对齐，避免窄屏挤压换行 */
  .notifications-head {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }

  .notifications-title {
    font-size: 16px;
  }

  .notifications-subtitle {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow: hidden;
  }

  .notifications-head :deep(.el-button) {
    align-self: flex-end;
  }

  /* 标题最多两行，长标题不再被单行截断成「看不全也看不明白」 */
  .notification-card__title {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow: hidden;
    white-space: normal;
    line-height: 1.4;
  }
}
</style>
