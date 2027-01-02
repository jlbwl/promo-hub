<template>
  <section
    v-if="visible"
    class="my-queue"
    aria-label="我的排单"
  >
    <header class="my-queue__head">
      <h2 class="my-queue__title">
        我的排单
      </h2>
      <span
        v-if="items.length > 0"
        class="my-queue__count"
      >{{ items.length }} 件</span>
      <button
        v-if="sorting"
        type="button"
        class="my-queue__sort-toggle"
        @click="exitSorting"
      >
        完成排序
      </button>
      <span
        v-else-if="items.length > 1"
        class="my-queue__hint"
      >长按卡片可排序</span>
    </header>

    <!-- 加载中：与真实卡片同高的骨架，首屏不跳动 -->
    <div
      v-if="state === 'loading'"
      class="my-queue__skeleton"
      aria-busy="true"
      aria-label="排单加载中"
    >
      <div class="skeleton-row" />
      <div class="skeleton-row" />
    </div>

    <!-- 接口失败：轻量降级 + 重试，不白屏 -->
    <div
      v-else-if="state === 'error'"
      class="my-queue__fallback"
    >
      <span>排单加载失败</span>
      <button
        type="button"
        class="my-queue__retry"
        @click="handleRetry"
      >
        重试
      </button>
    </div>

    <!-- 空队列：给出下一步指引 -->
    <div
      v-else-if="state === 'empty'"
      class="my-queue__fallback"
    >
      <span>还没有排单，长按下方产品或点「排单」加入</span>
    </div>

    <template v-else>
      <ol
        class="queue-list"
        :class="{ 'is-sorting': sorting }"
      >
        <li
          v-for="(item, index) in visibleItems"
          :key="item.id"
          class="queue-card"
          :class="{
            'is-first': index === 0,
            'is-blocked': !item.product,
            'is-dragging': dragIndex === index,
            'is-openable': canOpenDetail(item),
          }"
          :role="canOpenDetail(item) ? 'button' : undefined"
          :tabindex="canOpenDetail(item) ? 0 : undefined"
          :style="rowStyle(index)"
          @click="handleCardClick(item)"
          @keydown="handleCardKeydown($event, item)"
          @pointerdown="handleRowPointerDown"
          @pointermove="handleRowPointerMove"
          @pointerup="handleRowPointerUp"
          @pointercancel="handleRowPointerUp"
        >
          <span
            class="queue-card__index"
            aria-hidden="true"
          >{{ formatQueueIndex(index + 1) }}</span>

          <div class="queue-card__body">
            <img
              v-if="item.product?.coverImage"
              class="queue-card__cover"
              :src="item.product.coverImage"
              :alt="item.product?.title || '排单产品'"
              loading="lazy"
              decoding="async"
            >
            <div class="queue-card__text">
              <p class="queue-card__name">
                {{ item.product?.title || '产品不可用' }}
              </p>
              <p class="queue-card__meta">
                <template v-if="!item.product">
                  已删除或不再对您开放
                </template>
                <template v-else-if="item.productStatus !== 'published'">
                  已下架
                </template>
                <template v-else-if="maskPrice">
                  价格已隐藏
                </template>
                <template v-else>
                  <span class="cur">¥</span>{{ formatPrice(item.product.price) }}
                </template>
              </p>
            </div>
          </div>

          <!-- 排序模式：只留拖拽手柄；普通模式：完成 / 移出 -->
          <div class="queue-card__actions">
            <button
              v-if="sorting"
              type="button"
              class="queue-handle"
              :aria-label="`拖拽调整第 ${index + 1} 位`"
              @pointerdown="handleHandlePointerDown($event, index)"
              @pointermove="handleHandlePointerMove"
              @pointerup="handleHandlePointerUp"
              @pointercancel="handleHandlePointerUp"
            >
              <span class="queue-handle__bar" />
              <span class="queue-handle__bar" />
              <span class="queue-handle__bar" />
            </button>
            <template v-else>
              <button
                type="button"
                class="queue-btn queue-btn--done"
                :disabled="busy || !item.product"
                :aria-label="`完成第 ${index + 1} 位排单`"
                @click.stop="handleDone(item)"
              >
                <van-icon name="success" />
              </button>
              <button
                type="button"
                class="queue-btn queue-btn--remove"
                :disabled="busy"
                :aria-label="`移出第 ${index + 1} 位排单`"
                @click.stop="handleRemove(item)"
              >
                <van-icon name="cross" />
              </button>
            </template>
          </div>
        </li>
      </ol>

      <button
        v-if="items.length > COLLAPSED_COUNT"
        type="button"
        class="my-queue__more"
        @click="expanded = !expanded"
      >
        {{ expanded ? '收起' : `展开全部 ${items.length} 件` }}
      </button>
    </template>
  </section>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { del, get, patch, put } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { OrderQueueItem } from '@promo/shared/types'
import { showToast } from 'vant'
import { useUser } from '../composables/useLocalStorage'
import { formatQueueIndex } from '../utils/queueIndex'

/**
 * 我的排单：产品大厅顶部的待做队列（KTV 点歌式）。
 *
 * 交互口径：
 * - 默认只展示前 3 个，超过折叠，可展开；
 * - 第 1 个（当前该做的）视觉更突出；
 * - 每个卡片右侧：✓完成 / ✕移出；
 * - 轻点卡片进入产品详情页做单；已下架 / 团队不可见 / 非待做条目不可跳转
 *   （团队不可见仍只能移出，已下架仍可完成）；
 * - 长按卡片进入排序模式，按住右侧手柄上下拖动调整顺序，抬手后提交 PUT /api/queue/reorder；
 *   长按与拖拽都不触发详情跳转；
 * - 队列数据整体由接口下发（含产品摘要），前端不缓存，任何写操作成功后重新拉取，
 *   保证「完成后第 2 个自动顶到第 1 位」与服务端序号完全一致。
 */
const COLLAPSED_COUNT = 3
/** 长按判定时长（ms）与手指容差（px） */
const LONG_PRESS_MS = 500
const MOVE_TOLERANCE = 10

interface Props {
  /** 登录用户手动隐藏价格：与产品大厅 / 收藏页同一套可见性口径 */
  maskPrice?: boolean
}

withDefaults(defineProps<Props>(), {
  maskPrice: false,
})

const emit = defineEmits<{
  /** 队列变化：productId → 1 起的位次，供下方产品卡片显示序号 */
  (e: 'change', positions: Record<string, number>): void
}>()

const { getUserId } = useUser()

const router = useRouter()

/** 登录态即展示（排单依赖账号）；访客不请求接口、不渲染占位 */
const visible = ref(!!getUserId())

type LoadState = 'loading' | 'ready' | 'empty' | 'error'

const items = ref<OrderQueueItem[]>([])
const state = ref<LoadState>('loading')
/** 折叠状态：默认只显示前 3 个 */
const expanded = ref(false)
/** 排序模式：长按进入，抬手提交顺序 */
const sorting = ref(false)
/** 写操作进行中：避免重复点击导致序号错乱 */
const busy = ref(false)

let requestSeq = 0
let pressTimer: number | null = null
let pressStartX = 0
let pressStartY = 0

const visibleItems = computed(() =>
  expanded.value ? items.value : items.value.slice(0, COLLAPSED_COUNT)
)

/**
 * 位次通知：下方产品卡片据此显示「已在排单」的序号
 */
const emitPositions = () => {
  const positions: Record<string, number> = {}
  items.value.forEach((item, index) => {
    positions[item.productId] = index + 1
  })
  emit('change', positions)
}

/**
 * 加载队列：只有首次（无数据）才进入骨架 / 失败态；
 * 已有数据时刷新失败保留旧内容，避免把队列换成报错块
 */
const load = async (): Promise<boolean> => {
  const userId = getUserId()
  if (!userId) {
    items.value = []
    state.value = 'empty'
    emitPositions()
    return false
  }
  requestSeq += 1
  const seq = requestSeq
  if (items.value.length === 0) state.value = 'loading'
  try {
    const res = await get<OrderQueueItem[]>('/queue')
    if (seq !== requestSeq) return true
    items.value = res.data || []
    state.value = items.value.length > 0 ? 'ready' : 'empty'
    // 队列不足一屏时排序模式没有意义，自动退出，避免残留「拖拽手柄」状态
    if (items.value.length < 2) sorting.value = false
    emitPositions()
    return true
  } catch (error) {
    if (seq !== requestSeq) return false
    logger.error('[OrderQueue] 加载排单失败:', error)
    if (items.value.length === 0) state.value = 'error'
    return false
  }
}

/** 价格按实际值展示，去掉末尾多余的 0（与 ProductCard 同口径） */
const formatPrice = (raw: number | null): string => {
  if (raw === null || raw === undefined) return ''
  const value = Number(raw)
  if (!Number.isFinite(value)) return String(raw)
  return String(value)
}

/** 失败态重试 */
const handleRetry = () => {
  void load()
}

const enterSorting = () => {
  if (items.value.length < 2) return
  sorting.value = true
  expanded.value = true
}

const exitSorting = () => {
  sorting.value = false
  dragIndex.value = -1
  dragDelta.value = 0
}

const clearPressTimer = () => {
  if (pressTimer !== null) {
    window.clearTimeout(pressTimer)
    pressTimer = null
  }
}

// ============ 轻点进入详情 ============

/**
 * 是否可点开详情：
 * - 仅待做（pending）条目：已完成条目没有做单意义；
 * - 已下架（productStatus 非 published）不跳详情，沿用「下架禁跳详情」口径；
 * - 团队不可见（product 为 null）不跳详情，只能移出。
 */
const canOpenDetail = (item: OrderQueueItem): boolean =>
  item.status === 'pending' && !!item.product && item.productStatus === 'published'

/** 长按 / 拖拽后浏览器仍会补发 click，这里按标记丢弃，避免误跳详情 */
let suppressClick = false
let suppressTimer: number | null = null

const clearSuppressTimer = () => {
  if (suppressTimer !== null) {
    window.clearTimeout(suppressTimer)
    suppressTimer = null
  }
}

const suppressUpcomingClick = () => {
  suppressClick = true
  clearSuppressTimer()
  suppressTimer = window.setTimeout(() => {
    suppressClick = false
    suppressTimer = null
  }, 350)
}

/** 轻点卡片：排序模式、写操作中、长按 / 拖拽余波都不跳转 */
const handleCardClick = (item: OrderQueueItem) => {
  if (suppressClick || sorting.value || busy.value) return
  if (!canOpenDetail(item)) return
  void Promise.resolve(router.push(`/product/${item.productId}`)).catch(() => {})
}

/**
 * 键盘可达：回车 / 空格打开详情；
 * 卡片内的完成 / 移出 / 拖拽手柄自己处理键盘事件，不冒泡成跳转
 */
const handleCardKeydown = (event: KeyboardEvent, item: OrderQueueItem) => {
  const target = event.target as HTMLElement | null
  if (target?.closest('button')) return
  if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return
  event.preventDefault()
  handleCardClick(item)
}

/**
 * 长按进入排序模式：按下开始计时，手指移动超过容差或抬手即取消。
 * 点击 ✓ / ✕ 不参与长按判定（目标在按钮内直接跳过）。
 */
const handleRowPointerDown = (event: PointerEvent) => {
  // 新手势开始：清掉上一次长按 / 拖拽留下的点击抑制
  suppressClick = false
  if (sorting.value || busy.value) return
  const target = event.target as HTMLElement | null
  if (target?.closest('button')) return
  pressStartX = event.clientX
  pressStartY = event.clientY
  clearPressTimer()
  pressTimer = window.setTimeout(() => {
    pressTimer = null
    suppressUpcomingClick()
    enterSorting()
  }, LONG_PRESS_MS)
}

const handleRowPointerMove = (event: PointerEvent) => {
  if (pressTimer === null) return
  const moved =
    Math.abs(event.clientX - pressStartX) > MOVE_TOLERANCE ||
    Math.abs(event.clientY - pressStartY) > MOVE_TOLERANCE
  if (!moved) return
  // 有位移说明是滑动 / 拖拽而不是轻点，抬手后的 click 不再进详情
  clearPressTimer()
  suppressUpcomingClick()
}

const handleRowPointerUp = () => {
  clearPressTimer()
}

// ============ 拖拽排序 ============

/** 正在拖拽的行下标（-1 表示未拖拽）与其相对位移 */
const dragIndex = ref(-1)
const dragDelta = ref(0)
let dragStartY = 0
/** 拖拽开始时各行中心点（相对视口），用于抬手时换算目标位次 */
let dragCenters: number[] = []

const rowStyle = (index: number): Record<string, string> => {
  if (dragIndex.value !== index) return {}
  return {
    transform: `translateY(${dragDelta.value}px)`,
    zIndex: '3',
    transition: 'none',
  }
}

const handleHandlePointerDown = (event: PointerEvent, index: number) => {
  if (!sorting.value || busy.value) return
  event.preventDefault()
  event.stopPropagation()
  const handle = event.currentTarget as HTMLElement
  const list = handle.closest('.queue-list') as HTMLElement | null
  dragCenters = list
    ? Array.from(list.children).map((child) => {
        const rect = child.getBoundingClientRect()
        return rect.top + rect.height / 2
      })
    : []
  dragIndex.value = index
  dragStartY = event.clientY
  dragDelta.value = 0
  handle.setPointerCapture?.(event.pointerId)
}

const handleHandlePointerMove = (event: PointerEvent) => {
  if (dragIndex.value < 0) return
  dragDelta.value = event.clientY - dragStartY
}

const handleHandlePointerUp = () => {
  const from = dragIndex.value
  if (from < 0) return
  const delta = dragDelta.value
  dragIndex.value = -1
  dragDelta.value = 0
  if (delta === 0 || dragCenters.length === 0) return

  // 抬手位置落在哪些行的中心点之下，就插到第几位（去掉自身后计数）
  const movedCenter = (dragCenters[from] ?? 0) + delta
  let target = 0
  dragCenters.forEach((center, index) => {
    if (index !== from && center < movedCenter) target += 1
  })
  if (target === from) return
  void moveItem(from, target)
}

/**
 * 本地先移，再提交服务端；失败按服务端最新顺序还原，避免前端序号与服务端漂移
 */
const moveItem = async (from: number, target: number): Promise<void> => {
  const previous = items.value
  const next = [...items.value]
  const [moved] = next.splice(from, 1)
  if (!moved) return
  next.splice(target, 0, moved)
  items.value = next.map((item, index) => ({ ...item, sortOrder: index }))
  emitPositions()

  busy.value = true
  try {
    const res = await put('/queue/reorder', { ids: items.value.map((item) => item.id) })
    if (res.code !== 0) throw new Error(res.message || '排序失败')
    showToast('顺序已更新')
  } catch (error) {
    logger.error('[OrderQueue] 保存排序失败:', error)
    items.value = previous
    emitPositions()
    showToast(getErrorMessage(error, '排序失败，请重试'))
  } finally {
    busy.value = false
  }
}

/**
 * 标记完成：服务端会把后续行整体前移一位，成功后重新拉取队列
 */
const handleDone = async (item: OrderQueueItem): Promise<void> => {
  if (busy.value || !item.product) return
  busy.value = true
  try {
    const res = await patch(`/queue/${item.id}/done`)
    if (res.code !== 0) throw new Error(res.message || '标记完成失败')
    showToast('已完成')
    await load()
  } catch (error) {
    logger.error('[OrderQueue] 标记完成失败:', error)
    showToast(getErrorMessage(error, '标记完成失败'))
  } finally {
    busy.value = false
  }
}

/** 移出队列：服务端把后续行整体前移一位 */
const handleRemove = async (item: OrderQueueItem): Promise<void> => {
  if (busy.value) return
  busy.value = true
  try {
    const res = await del(`/queue/${item.id}`)
    if (res.code !== 0) throw new Error(res.message || '移出失败')
    showToast('已移出排单')
    await load()
  } catch (error) {
    logger.error('[OrderQueue] 移出排单失败:', error)
    showToast(getErrorMessage(error, '移出排单失败'))
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void load()
})

onBeforeUnmount(() => {
  clearPressTimer()
  clearSuppressTimer()
})

defineExpose({ load })
</script>

<style scoped lang="scss">
.my-queue {
  padding: 12px 14px 0;
}

.my-queue__head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.my-queue__title {
  font-size: 15px;
  font-weight: 700;
  line-height: 1.4;
  letter-spacing: 0.02em;
  color: var(--ink);

  // 左侧装饰竖条：与大厅分类分组标题同一套视觉语言
  &::before {
    content: '';
    display: inline-block;
    width: 4px;
    height: 13px;
    margin-right: 7px;
    border-radius: 2px;
    background: var(--brand);
    vertical-align: -1px;
  }
}

.my-queue__count {
  font-size: 11px;
  color: var(--faint);
  letter-spacing: 0.04em;
  font-variant-numeric: tabular-nums;
}

.my-queue__hint {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--faint);
  letter-spacing: 0.02em;
}

.my-queue__sort-toggle {
  margin-left: auto;
  padding: 3px 10px;
  border: 1px solid var(--brand);
  border-radius: 999px;
  background: var(--surface-2);
  font-size: 11px;
  line-height: 1.3;
  color: var(--brand);
  cursor: pointer;

  &:active {
    transform: scale(0.96);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

// 加载骨架：两行，与真实卡片同高
.my-queue__skeleton {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.skeleton-row {
  height: 56px;
  border-radius: var(--r-md);
  background: linear-gradient(100deg, var(--surface-2) 0%, var(--line-soft) 42%, var(--surface-2) 78%);
  background-size: 220% 100%;
  animation: my-queue-skeleton 1.4s var(--ease) infinite;

  &:first-child {
    height: 72px;
  }
}

@keyframes my-queue-skeleton {
  from {
    background-position: 120% 0;
  }

  to {
    background-position: -40% 0;
  }
}

// 空态 / 失败态：与大厅其它轻量提示同一形态
.my-queue__fallback {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 10px 12px;
  border: 1px dashed var(--line);
  border-radius: var(--r-md);
  background: var(--surface-2);
  font-size: 12px;
  color: var(--ink-2);
}

.my-queue__retry {
  margin-left: auto;
  padding: 0;
  border: none;
  background: transparent;
  font: inherit;
  font-size: 12px;
  color: var(--brand);
  text-decoration: underline;
  cursor: pointer;
}

.queue-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.queue-card {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
  box-shadow: 0 1px 2px rgba(60, 45, 25, 0.06);
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
  transition: transform var(--duration) var(--ease), box-shadow var(--duration) var(--ease);

  // 第 1 个（当前该做的）：更大、底色更深，直接给出「下一个做这个」的视觉重心
  &.is-first {
    padding: 12px;
    border-color: var(--brand);
    background: var(--surface-2);
    box-shadow: 0 2px 10px -6px rgba(60, 45, 25, 0.5);

    .queue-card__index {
      font-size: 20px;
    }

    .queue-card__cover {
      width: 52px;
      height: 52px;
    }

    .queue-card__name {
      font-size: 14px;
    }

    .queue-card__meta {
      font-size: 12px;
    }
  }

  &.is-blocked {
    opacity: 0.72;
  }

  // 可点开详情：给出可点击光标与键盘焦点框；已下架 / 团队不可见条目保持默认
  &.is-openable {
    cursor: pointer;

    &:active {
      transform: scale(0.99);
    }

    &:focus-visible {
      outline: 2px solid var(--brand);
      outline-offset: 2px;
    }
  }

  &.is-dragging {
    box-shadow: 0 6px 18px -8px rgba(60, 45, 25, 0.55);
    cursor: grabbing;
  }
}

.queue-card__index {
  flex: 0 0 auto;
  min-width: 20px;
  font-size: 15px;
  line-height: 1;
  color: var(--brand);
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.queue-card__body {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 1;
  min-width: 0;
}

.queue-card__cover {
  flex: 0 0 auto;
  width: 40px;
  height: 40px;
  border-radius: var(--r-sm);
  object-fit: cover;
  background: var(--surface-2);
  pointer-events: none;
}

.queue-card__text {
  min-width: 0;
}

.queue-card__name {
  margin: 0;
  overflow: hidden;
  font-size: 12.5px;
  font-weight: 650;
  line-height: 1.4;
  color: var(--ink);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.queue-card__meta {
  margin: 3px 0 0;
  font-size: 11px;
  line-height: 1.3;
  color: var(--ink-2);
  font-variant-numeric: tabular-nums;

  .cur {
    font-size: 9.5px;
    font-weight: 600;
    color: var(--profit);
  }
}

.queue-card__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}

.queue-btn {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  cursor: pointer;
  transition: all var(--duration) var(--ease);

  .van-icon {
    font-size: 13px;
  }

  &:disabled {
    opacity: 0.4;
    cursor: default;
  }

  &:active:not(:disabled) {
    transform: scale(0.94);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

.queue-btn--done {
  color: var(--brand);
}

.queue-btn--remove {
  color: var(--faint);
}

// 拖拽手柄：三横线，触摸拖拽时禁止页面滚动（touch-action: none）
.queue-handle {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
  width: 30px;
  height: 32px;
  padding: 0 7px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  cursor: grab;
  touch-action: none;

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

.queue-handle__bar {
  display: block;
  width: 100%;
  height: 2px;
  border-radius: 1px;
  background: var(--ink-2);
}

.my-queue__more {
  width: 100%;
  margin-top: 8px;
  padding: 7px 0;
  border: 1px dashed var(--line);
  border-radius: var(--r-md);
  background: transparent;
  font-size: 11.5px;
  color: var(--ink-2);
  cursor: pointer;

  &:active {
    transform: scale(0.99);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

@include desktop {
  .my-queue {
    max-width: 1200px;
    margin: 0 auto;
    padding: 16px 24px 0;
  }
}
</style>
