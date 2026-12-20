<template>
  <div class="notifications-page">
    <PageMast>
      <template #title>
        <h1 class="notifications-title">
          结算中心
        </h1>
      </template>
      <template #subtitle>
        <p class="notifications-subtitle">
          <span v-if="unreconciledCount > 0">有 {{ unreconciledCount }} 个批次未对账 · </span>
          预付款与尾款结算按批次汇总在这里
        </p>
      </template>
    </PageMast>

    <div
      class="batch-tabs"
      role="tablist"
      aria-label="结算通知分类"
    >
      <button
        v-for="tab in tabs"
        :key="tab.value"
        type="button"
        role="tab"
        class="batch-tabs__item"
        :class="{ 'batch-tabs__item--active': activeTab === tab.value }"
        :aria-selected="activeTab === tab.value"
        @click="switchTab(tab.value)"
      >
        {{ tab.label }}
      </button>
    </div>

    <!-- 一键对账已下放到每个批次标题右侧，只确认该批次；这里不再保留分类级横条 -->

    <van-pull-refresh
      v-model="refreshing"
      @refresh="onRefresh"
    >
      <div class="notifications-body">
        <div
          v-if="loading && batches.length === 0"
          class="notifications-placeholder"
        >
          <van-loading size="20px">
            加载中...
          </van-loading>
        </div>

        <div
          v-else-if="loadError && batches.length === 0"
          class="notifications-placeholder"
        >
          <p class="notifications-error">
            {{ loadError }}
          </p>
          <van-button
            size="small"
            plain
            type="primary"
            @click="loadBatches"
          >
            重新加载
          </van-button>
        </div>

        <van-empty
          v-else-if="batches.length === 0"
          :description="emptyText()"
        />

        <ul
          v-else
          class="batch-list"
        >
          <li
            v-for="(batch, batchIndex) in batches"
            :key="`${batch.batchType}|${batch.batchNo}`"
          >
            <article
              class="batch-card"
              :class="{
                'batch-card--unread': batch.unreadCount > 0,
                'batch-card--unreconciled': showReconcileTag(batch) && !batch.reconciled,
              }"
            >
              <header class="batch-card__head">
                <button
                  type="button"
                  class="batch-card__toggle"
                  :aria-expanded="isExpanded(batch)"
                  :aria-controls="batchItemsId(batchIndex)"
                  @click="toggleBatch(batch)"
                >
                  <span class="batch-card__title">
                    <span class="batch-card__kind">{{ batchKindLabel(batch.batchType) }}</span>
                    <span class="batch-card__no">{{ batch.batchNo || '历史补记' }}</span>
                  </span>
                </button>
                <div class="batch-card__actions">
                  <!-- 未对账：可点击的一键对账（只作用于本批次）；已对账：同位置只读状态文本 -->
                  <template v-if="showReconcileTag(batch)">
                    <van-button
                      v-if="!batch.reconciled"
                      class="batch-card__reconcile-btn"
                      type="primary"
                      size="mini"
                      round
                      :loading="reconcilingKey === batchKey(batch)"
                      @click="reconcileBatch(batch)"
                    >
                      一键对账
                    </van-button>
                    <span
                      v-else
                      class="batch-card__reconciled"
                    >已对账</span>
                  </template>
                </div>
                <!-- 折叠开关的视觉部分：点击与标题按钮同效，键盘可达性由标题按钮保证 -->
                <span
                  class="batch-card__caret"
                  :class="{ 'batch-card__caret--collapsed': !isExpanded(batch) }"
                  aria-hidden="true"
                  @click="toggleBatch(batch)"
                />
                <span class="batch-card__meta">
                  <span>{{ formatTime(batch.latestAt) }}</span>
                  <span>{{ batch.count }} 条</span>
                  <span v-if="batch.amountCents > 0">合计 ¥{{ formatAmount(batch.amountCents) }}</span>
                  <span
                    v-if="batch.unreadCount > 0"
                    class="batch-card__unread"
                  >{{ batch.unreadCount }} 条未读</span>
                </span>
                <button
                  v-if="batch.unreadCount > 0"
                  type="button"
                  class="batch-card__read-all"
                  @click="markBatchRead(batch)"
                >
                  全部已读
                </button>
              </header>

              <ul
                v-show="isExpanded(batch)"
                :id="batchItemsId(batchIndex)"
                class="batch-card__items"
              >
                <li
                  v-for="item in batch.list"
                  :key="item.id"
                >
                  <button
                    type="button"
                    class="notification-item"
                    :class="{ 'notification-item--unread': !item.isRead }"
                    :aria-label="`${item.isRead ? '' : '未读，'}${item.title}：${item.content}`"
                    @click="openNotification(batch, item)"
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
            </article>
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
import { showConfirmDialog, showToast } from 'vant'
import { get, post, put } from '@promo/shared/utils/request'
import type {
  NotificationBatch,
  NotificationBatchListResult,
  NotificationBatchType,
  NotificationReconcileResult,
  NotificationReadResult,
} from '@promo/shared/types'
import PageMast from '../components/PageMast.vue'
import {
  loadUnreadNotificationCount,
  setUnreadNotificationCount,
  useNotifications,
} from '../composables/useNotifications'

const { notificationState } = useNotifications()

/** 每页批次数：与后端默认口径保持一致 */
const pageSize = 10

type TabValue = NotificationBatchType

const tabs: Array<{ value: TabValue; label: string }> = [
  { value: 'prepay', label: '预付款' },
  { value: 'settlement', label: '尾款结算' },
  { value: 'system', label: '其他通知' },
]

const activeTab = ref<TabValue>('prepay')
const batches = ref<NotificationBatch[]>([])
/** 未对账批次数（服务端口径，含两个分类；系统通知不参与） */
const unreconciledCount = ref(0)
const total = ref(0)
const page = ref(1)
const loading = ref(false)
const refreshing = ref(false)
/** 正在对账的批次 key：只让当前批次按钮进入 loading，其他批次仍可独立操作 */
const reconcilingKey = ref('')
const loadError = ref('')

const emptyText = (): string =>
  activeTab.value === 'prepay'
    ? '暂无预付款通知'
    : activeTab.value === 'settlement'
      ? '暂无尾款结算通知'
      : '暂无其他通知'

/** 系统通知不参与对账，不展示对账标识 */
const showReconcileTag = (batch: NotificationBatch): boolean => batch.batchType !== 'system'

/** 折叠状态：按批次号记录「已收起」，默认全部展开（不落盘、不跨会话记忆） */
const collapsedBatches = ref<Record<string, boolean>>({})

const batchKey = (target: NotificationBatch): string => `${target.batchType}|${target.batchNo || ''}`

const isExpanded = (target: NotificationBatch): boolean => !collapsedBatches.value[batchKey(target)]

const toggleBatch = (target: NotificationBatch): void => {
  const key = batchKey(target)
  collapsedBatches.value = { ...collapsedBatches.value, [key]: !collapsedBatches.value[key] }
}

/** 明细列表 id：与批次头 aria-controls 对应，保证读屏能定位被折叠区域 */
const batchItemsId = (index: number): string => `notification-batch-items-${index}`

const batchKindLabel = (type: NotificationBatchType): string => {
  if (type === 'settlement') return '结算批次'
  if (type === 'system') return '系统通知'
  return '预付款批次'
}

/** 时间展示统一为北京时间墙钟，避免不同 WebView 的 toLocaleString 差异 */
const formatTime = (iso: string): string => {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const formatAmount = (cents: number): string => (cents / 100).toFixed(2)

const loadBatches = async (): Promise<void> => {
  loading.value = true
  loadError.value = ''
  try {
    const res = await get<NotificationBatchListResult>('/users/me/notifications/batches', {
      page: page.value,
      pageSize,
      type: activeTab.value,
    })
    if (res.code === 0 && res.data) {
      batches.value = res.data.list
      total.value = res.data.total
      unreconciledCount.value = res.data.unreconciledCount
      // 列表与底部角标同一口径：服务端未对账批次数直接回写模块级状态
      setUnreadNotificationCount(res.data.unreconciledCount)
    }
  } catch (error) {
    loadError.value = getErrorMessage(error) || '加载结算通知失败，请稍后重试'
    logger.error('加载结算通知失败:', { error: getErrorMessage(error) })
  } finally {
    loading.value = false
  }
}

const switchTab = (next: TabValue): void => {
  if (next === activeTab.value) return
  activeTab.value = next
  page.value = 1
  batches.value = []
  // 换页签回到默认展开，避免新页签沿用上一组批次的折叠态
  collapsedBatches.value = {}
  void loadBatches()
}

const onRefresh = async (): Promise<void> => {
  page.value = 1
  await loadBatches()
  refreshing.value = false
}

const handlePageChange = (next: number): void => {
  if (next === page.value) return
  page.value = next
  void loadBatches()
}

/** 标记已读后回服务端重取角标：同批次还有未读时角标不会被本地错误清零 */
const syncAfterRead = async (): Promise<void> => {
  await loadUnreadNotificationCount()
  unreconciledCount.value = notificationState.unreconciled
  window.dispatchEvent(new Event('notifications-changed'))
}

/**
 * 点击单条消息：未读先置为已读（失败回滚并提示）。
 * 只标记当前这一条，同批次其余未读仍保持未读。
 */
const openNotification = async (batch: NotificationBatch, item: NotificationBatch['list'][number]): Promise<void> => {
  if (item.isRead) return
  item.isRead = true
  batch.unreadCount = Math.max(0, batch.unreadCount - 1)
  try {
    await put(`/users/me/notifications/${encodeURIComponent(item.id)}/read`)
    await syncAfterRead()
  } catch (error) {
    item.isRead = false
    batch.unreadCount += 1
    showToast(getErrorMessage(error) || '标记已读失败，请稍后重试')
    logger.error('标记通知已读失败:', { notificationId: item.id, error: getErrorMessage(error) })
  }
}

/** 整批已读：一次请求提交本批次所有未读 ID */
const markBatchRead = async (batch: NotificationBatch): Promise<void> => {
  const ids = batch.list.filter((item) => !item.isRead).map((item) => item.id)
  if (ids.length === 0) return
  const snapshot = batch.list.map((item) => item.isRead)
  batch.list.forEach((item) => { item.isRead = true })
  batch.unreadCount = 0
  try {
    const res = await put<NotificationReadResult>('/users/me/notifications/read', { ids })
    if (res.code === 0 && res.data) {
      setUnreadNotificationCount(res.data.unreconciledCount)
      unreconciledCount.value = res.data.unreconciledCount
      window.dispatchEvent(new Event('notifications-changed'))
    } else {
      await syncAfterRead()
    }
  } catch (error) {
    batch.list.forEach((item, index) => { item.isRead = snapshot[index] })
    batch.unreadCount = ids.length
    showToast(getErrorMessage(error) || '标记已读失败，请稍后重试')
    logger.error('批量标记通知已读失败:', { count: ids.length, error: getErrorMessage(error) })
  }
}

/**
 * 批次对账：只确认当前这一个批次（服务端按 batchType + batchNo 精确更新）。
 * 二次确认明确「只影响该批次」；成功后本地立即切换为已对账并回服务端重取批次与角标。
 */
const reconcileBatch = async (batch: NotificationBatch): Promise<void> => {
  if (batch.batchType === 'system' || batch.reconciled || !batch.batchNo) return
  const key = batchKey(batch)
  if (reconcilingKey.value) return
  const type = batch.batchType
  try {
    await showConfirmDialog({
      title: '批次对账',
      message: `确认${batchKindLabel(type)}「${batch.batchNo}」已查收？只对账该批次，其他批次不受影响。`,
      confirmButtonText: '确认对账',
      cancelButtonText: '取消',
      teleport: 'body',
    })
  } catch {
    // 用户取消：不做任何请求
    return
  }

  reconcilingKey.value = key
  batch.reconciled = true
  try {
    const res = await post<NotificationReconcileResult>('/users/me/notifications/reconcile', {
      type,
      batchNo: batch.batchNo,
    })
    if (res.code === 0 && res.data) {
      setUnreadNotificationCount(res.data.unreconciledCount)
      unreconciledCount.value = res.data.unreconciledCount
      window.dispatchEvent(new Event('notifications-changed'))
      showToast(
        res.data.reconciledRows > 0
          ? `「${batch.batchNo}」已对账`
          : '没有待对账批次'
      )
    }
    // 回服务端重取，让该批次标识与角标都以服务端口径为准
    await loadBatches()
  } catch (error) {
    batch.reconciled = false
    showToast(getErrorMessage(error) || '对账失败，请稍后重试')
    logger.error('批次对账失败:', { batchNo: batch.batchNo, error: getErrorMessage(error) })
  } finally {
    reconcilingKey.value = ''
  }
}

onMounted(() => {
  void loadBatches()
  // 首次进入同步一次角标（批次接口失败时也能拿到未对账数）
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

.batch-tabs {
  display: flex;
  gap: 6px;
  max-width: 880px;
  margin: 0 auto;
  padding: 8px 14px 0;
}

.batch-tabs__item {
  flex: 1;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
  color: var(--muted);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;

  &--active {
    border-color: var(--brand);
    background: var(--surface-2);
    color: var(--brand-deep);
  }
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

.batch-list,
.batch-card__items {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.batch-card__items {
  margin-top: 8px;
}

.batch-card {
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
}

.batch-card--unread {
  border-color: var(--brand);
}

// 未对账：左侧暖色竖条 + 浅底，与已对账批次形成明显区分
.batch-card--unreconciled {
  border-left: 3px solid var(--warn);
  background: var(--surface-2);
}

// 批次头两行：标题行（对账按钮在右）+ 元信息行（全部已读在右）
.batch-card__head {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  grid-template-areas:
    'title actions caret'
    'meta meta read-all';
  align-items: center;
  gap: 6px 8px;
}

// 标题即折叠开关：原生 button 自带键盘可达/回车触发
.batch-card__toggle {
  grid-area: title;
  display: flex;
  align-items: center;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

.batch-card__title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

// 标题行右侧操作区：对账按钮 / 已对账状态
.batch-card__actions {
  grid-area: actions;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

// 未对账：品牌棕胶囊按钮，点击只对账本批次
.batch-card__reconcile-btn {
  padding: 0 10px;
  height: 24px;
  font-size: 11px;
  font-weight: 650;
}

// 已对账：同位置只读状态文本，不再提供按钮
.batch-card__reconciled {
  flex: 0 0 auto;
  color: var(--faint);
  font-size: 11px;
  font-weight: 650;
}

.batch-card__caret {
  grid-area: caret;
  flex: 0 0 auto;
  justify-self: end;
  width: 6px;
  height: 6px;
  margin-left: 2px;
  border-right: 1.5px solid var(--muted);
  border-bottom: 1.5px solid var(--muted);
  transform: rotate(45deg) translateY(-2px);
  transition: transform 0.2s ease;
  cursor: pointer;

  &--collapsed {
    transform: rotate(-45deg);
  }
}

.batch-card__kind {
  flex: 0 0 auto;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 650;
}

.batch-card__no {
  overflow: hidden;
  color: var(--ink-2);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.batch-card__read-all {
  grid-area: read-all;
  flex: 0 0 auto;
  justify-self: end;
  padding: 3px 8px;
  border: 1px solid var(--brand);
  border-radius: 999px;
  background: transparent;
  color: var(--brand-deep);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.batch-card__meta {
  grid-area: meta;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin: 0;
  color: var(--faint);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.batch-card__unread {
  color: var(--brand-deep);
  font-weight: 650;
}

.notification-item {
  display: flex;
  position: relative;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  padding: 10px 10px 10px 18px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm, 8px);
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

// 未读：品牌色边框 + 标题加粗 + 正文颜色加深，与已读形成明显区分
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
  top: 12px;
  left: 7px;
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
  font-size: 13.5px;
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

  .batch-tabs {
    padding: 12px 24px 0;
  }
}
</style>
