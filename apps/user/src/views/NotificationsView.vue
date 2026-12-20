<template>
  <div class="notifications-page">
    <PageMast>
      <template #title>
        <h1 class="notifications-title">
          消息通知
        </h1>
      </template>
      <template #subtitle>
        <p class="notifications-subtitle">
          <span v-if="unreadCount > 0">未读 {{ unreadCount }} 条 · </span>
          预付款与结算款打款结果会在这里提醒
        </p>
      </template>
    </PageMast>

    <van-pull-refresh
      v-model="refreshing"
      @refresh="onRefresh"
    >
      <div class="notifications-body">
        <div
          v-if="loading && notifications.length === 0"
          class="notifications-placeholder"
        >
          <van-loading size="20px">
            加载中...
          </van-loading>
        </div>

        <div
          v-else-if="loadError && notifications.length === 0"
          class="notifications-placeholder"
        >
          <p class="notifications-error">
            {{ loadError }}
          </p>
          <van-button
            size="small"
            plain
            type="primary"
            @click="loadNotifications"
          >
            重新加载
          </van-button>
        </div>

        <van-empty
          v-else-if="notifications.length === 0"
          description="暂无消息"
        />

        <ul
          v-else
          class="notification-list"
        >
          <li
            v-for="item in notifications"
            :key="item.id"
          >
            <button
              type="button"
              class="notification-item"
              :class="{ 'notification-item--unread': !item.isRead }"
              :aria-label="`${item.isRead ? '' : '未读，'}${item.title}：${item.content}`"
              @click="openNotification(item)"
            >
              <span
                class="notification-item__dot"
                aria-hidden="true"
              />
              <span class="notification-item__head">
                <span class="notification-item__title">{{ item.title }}</span>
                <span class="notification-item__time">{{ formatTime(item.createdAt) }}</span>
              </span>
              <span class="notification-item__content">{{ item.content }}</span>
              <span
                v-if="!item.isRead"
                class="notification-item__tag"
              >未读</span>
            </button>
          </li>
        </ul>

        <van-pagination
          v-if="total > pageSize"
          :model-value="page"
          :total-items="total"
          :items-per-page="pageSize"
          :show-page-size="3"
          force-ellipses
          class="notifications-pagination"
          @update:model-value="handlePageChange"
        />
      </div>
    </van-pull-refresh>
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { ref, onMounted } from 'vue'
import { showToast } from 'vant'
import { get, put } from '@promo/shared/utils/request'
import type { NotificationItem, NotificationListResult } from '@promo/shared/types'
import PageMast from '../components/PageMast.vue'
import {
  loadUnreadNotificationCount,
  setUnreadNotificationCount,
} from '../composables/useNotifications'

/** 每页条数：与后端 pageSize 默认口径保持一致 */
const pageSize = 20

const notifications = ref<NotificationItem[]>([])
const unreadCount = ref(0)
const total = ref(0)
const page = ref(1)
const loading = ref(false)
const refreshing = ref(false)
const loadError = ref('')

/** 时间展示统一为北京时间墙钟，避免不同 WebView 的 toLocaleString 差异 */
const formatTime = (iso: string): string => {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const loadNotifications = async (): Promise<void> => {
  loading.value = true
  loadError.value = ''
  try {
    const res = await get<NotificationListResult>('/users/me/notifications', {
      page: page.value,
      pageSize,
    })
    if (res.code === 0 && res.data) {
      notifications.value = res.data.list
      total.value = res.data.total
      unreadCount.value = res.data.unreadCount
      // 列表与底部角标同一口径：服务端未读数直接回写模块级状态
      setUnreadNotificationCount(res.data.unreadCount)
    }
  } catch (error) {
    loadError.value = getErrorMessage(error) || '加载消息失败，请稍后重试'
    logger.error('加载消息通知失败:', { error: getErrorMessage(error) })
  } finally {
    loading.value = false
  }
}

const onRefresh = async (): Promise<void> => {
  page.value = 1
  await loadNotifications()
  refreshing.value = false
}

const handlePageChange = (next: number): void => {
  if (next === page.value) return
  page.value = next
  void loadNotifications()
}

/**
 * 点击消息：未读先置为已读（乐观更新，失败回滚并提示）。
 * 已读消息只做展示，不重复请求。
 */
const openNotification = async (item: NotificationItem): Promise<void> => {
  if (item.isRead) return
  item.isRead = true
  unreadCount.value = Math.max(0, unreadCount.value - 1)
  setUnreadNotificationCount(unreadCount.value)
  try {
    await put(`/users/me/notifications/${encodeURIComponent(item.id)}/read`)
    // 通知底部角标重新拉取服务端口径，避免本地计数与服务端漂移
    window.dispatchEvent(new Event('notifications-changed'))
  } catch (error) {
    item.isRead = false
    unreadCount.value += 1
    setUnreadNotificationCount(unreadCount.value)
    showToast(getErrorMessage(error) || '标记已读失败，请稍后重试')
    logger.error('标记通知已读失败:', { notificationId: item.id, error: getErrorMessage(error) })
  }
}

onMounted(() => {
  void loadNotifications()
  // 首次进入同步一次角标（列表接口失败时也能拿到未读数）
  void loadUnreadNotificationCount()
})
</script>

<style scoped lang="scss">
.notifications-page {
  --mast-max: 880px;
  min-height: 100%;
  background: var(--paper);
}

.notifications-title {
  margin: 0;
  font-size: 19px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.notifications-subtitle {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}

.notifications-body {
  max-width: 880px;
  margin: 0 auto;
  padding: 8px 14px calc(24px + env(safe-area-inset-bottom));
}

.notifications-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 48px 0;
  color: var(--muted);
  font-size: 13px;
}

.notifications-error {
  margin: 0;
  color: var(--danger);
  font-size: 13px;
}

.notification-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.notification-item {
  display: flex;
  position: relative;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  padding: 14px 14px 14px 20px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
  color: var(--ink-2);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;

  &:hover {
    border-color: var(--brand);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

// 未读：左侧品牌色竖条 + 标题加粗 + 正文颜色加深，与已读形成明显区分
.notification-item--unread {
  border-color: var(--brand);
  background: var(--surface-2);

  .notification-item__title {
    font-weight: 700;
    color: var(--brand-deep);
  }

  .notification-item__content {
    color: var(--ink-2);
  }
}

.notification-item__dot {
  position: absolute;
  top: 16px;
  left: 8px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: transparent;
}

.notification-item--unread .notification-item__dot {
  background: var(--brand);
}

.notification-item__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.notification-item__title {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.01em;
}

.notification-item__time {
  flex: 0 0 auto;
  color: var(--faint);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.notification-item__content {
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.6;
  word-break: break-word;
}

.notification-item__tag {
  align-self: flex-start;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--brand);
  color: #fff8ed;
  font-size: 10.5px;
  font-weight: 650;
}

.notifications-pagination {
  margin-top: 16px;
}

@include desktop {
  .notifications-body {
    padding: 12px 24px 32px;
  }
}
</style>
