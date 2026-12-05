<template>
  <!-- 回收站弹窗 -->
  <van-action-sheet
    :show="show"
    class="recycle-bin-sheet"
    title="回收站"
    cancel-text="关闭"
    @update:show="emit('update:show', $event)"
  >
    <!-- 内容放默认插槽：__content 容器自带 max-height: 80% + overflow-y: auto，
         列表超长时可在弹窗内上下滑动；description 插槽容器无滚动能力，会导致弹窗被撑出屏幕 -->
    <div class="recycle-bin-content">
      <div
        v-if="orders.length === 0"
        class="empty-recycle"
      >
        <van-icon
          name="trash-o"
          size="48"
          color="#ccc"
        />
        <p>回收站是空的</p>
      </div>
      <div
        v-else
        class="deleted-list"
        :style="swipeVars"
        @touchstart.capture="handleEdgeTouchCapture"
      >
        <van-swipe-cell
          v-for="(order, idx) in orders"
          :key="order.id"
          :ref="el => onCellRef(order.id, el as SwipeCellInstance | null, idx)"
          v-bind="swipeRowAttrs(`${order.productName || '回收站记录'} 左滑操作`)"
          :right-width="getRecycleSwipeWidth(order)"
          :threshold="swipeThreshold"
          class="press-flow"
          :class="{ 'is-swipe-active': isSwipeActive(order.id), 'is-swipe-dragging': isRowDragging(order.id) }"
          @keydown="handleRowKeydown(order.id, $event)"
          @open="handleSwipeOpen(order.id)"
          @close="handleSwipeClose(order.id)"
          @touchstart.passive="handleSwipeTouchStart(order.id, $event)"
          @touchmove.passive="handleSwipeTouchMove($event)"
          @touchend="handleSwipeTouchEnd"
          @touchcancel="handleSwipeTouchEnd"
        >
          <!-- 视觉隐藏的展开控件：承载 aria-expanded / aria-controls，不进 Tab 序列 -->
          <button
            v-bind="swipeToggleAttrs(order.id)"
            class="swipe-a11y-toggle"
            @click.stop="toggleRow(order.id)"
          />
          <div class="deleted-item">
            <div class="deleted-info">
              <div class="deleted-title-row">
                <span class="deleted-title">{{ order.productName }}</span>
                <van-tag
                  v-if="order.optionLabel"
                  type="primary"
                  plain
                  size="medium"
                >
                  {{ order.optionLabel }}
                </van-tag>
                <van-tag
                  v-if="order.fundAccount && !order.priceMasked"
                  type="primary"
                  plain
                  size="medium"
                >
                  {{ order.fundAccount }}
                </van-tag>
              </div>
              <div
                v-if="order.userName || order.userPhone"
                class="deleted-user-info"
              >
                <span v-if="order.userName">姓名：{{ order.userName }}</span>
                <span
                  v-if="order.userPhone"
                  class="phone-span"
                >手机：{{ maskPhone(order.userPhone) }}</span>
              </div>
              <div class="deleted-price-row">
                <span
                  v-if="!order.priceMasked"
                  class="deleted-price"
                >{{ formatMoney(Number(order.productPrice) || 0) }}</span>
                <span class="deleted-time">删除于 {{ formatTime(order.deletedAt) }}</span>
              </div>
              <p
                v-if="purgeDisabledReason(order)"
                class="purge-hint"
              >
                {{ purgeDisabledReason(order) }}
              </p>
            </div>
          </div>
          <template #right>
            <div
              v-bind="swipeActionsAttrs(order.id)"
              :ref="getActionsRef(order.id)"
              class="recycle-swipe-actions"
            >
              <van-button
                type="primary"
                square
                text="恢复"
                @click="emit('restore', order)"
              />
              <van-button
                class="purge-btn"
                square
                :disabled="!canPurgeOrder(order)"
                :text="canPurgeOrder(order) ? '永久删除' : '不可删除'"
                @click="canPurgeOrder(order) && emit('purge', order)"
              />
              <van-button
                type="danger"
                square
                text="取消"
                @click="closeSwipe(idx)"
              />
            </div>
          </template>
        </van-swipe-cell>
      </div>
    </div>
  </van-action-sheet>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, watch } from 'vue'
import { formatTime, maskPhone } from '../utils'
import { formatMoney } from '@promo/shared/utils/helpers'
import { canPurgeOrder, purgeDisabledReason } from '../orderActions'
import { useSwipeActionWidth, useSwipeRow } from '../../../composables/useSwipeRow'
import type { Order } from '@promo/shared/types'
import type { SwipeCellInstance } from 'vant'

const props = defineProps<{
  show: boolean
  orders: Order[]
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  restore: [order: Order]
  purge: [order: Order]
}>()

// 记录每个 swipe-cell 实例，供「取消」按钮收起滑出的操作栏
const swipeRefs: (SwipeCellInstance | null)[] = []

const setSwipeRef = (el: SwipeCellInstance | null, idx: number) => {
  swipeRefs[idx] = el
}

// 页面级左滑状态：同一时间只有一行展开；仅在横向拖拽/展开期间绘制菜单
const {
  registerCell,
  unregisterCell,
  isActive: isSwipeActive,
  isRowDragging,
  handleOpen: handleSwipeOpen,
  handleClose: handleSwipeClose,
  handleTouchStart: handleSwipeTouchStart,
  handleTouchMove: handleSwipeTouchMove,
  handleTouchEnd: handleSwipeTouchEnd,
  handleRowKeydown,
  handleEdgeTouchCapture,
  swipeRowAttrs,
  swipeToggleAttrs,
  swipeActionsAttrs,
  toggleRow,
  actionWidth: swipeActionWidth,
  actionWidthLong: swipeActionWidthLong,
  styleVars: swipeVars,
  threshold: swipeThreshold,
} = useSwipeRow()

// 右侧操作区宽度：恢复 72 + 永久删除 88 + 取消 72 作为兜底，
// 弹层展开/列表变化后按真实渲染宽度测一次并缓存，滑动中不再读写布局
const RECYCLE_SIGNATURE = 'recycle'
const {
  refFor: getActionsRef,
  get: getCachedActionWidth,
  measureAll: measureActionWidths,
  clear: clearActionWidths,
} = useSwipeActionWidth()

const fallbackSwipeWidth = () => swipeActionWidth * 2 + swipeActionWidthLong

const getRecycleSwipeWidth = (order: Order): number =>
  getCachedActionWidth(order.id, RECYCLE_SIGNATURE, fallbackSwipeWidth())

const measureRecycleRows = () => {
  measureActionWidths(props.orders.map(order => ({ id: order.id, signature: RECYCLE_SIGNATURE })))
}

// 弹层内容按需挂载：展开后再测量；已展开时列表变化也补测一次
watch(() => props.show, (visible) => {
  if (visible) nextTick(measureRecycleRows)
})

watch(() => props.orders, () => {
  nextTick(measureRecycleRows)
})

onMounted(() => {
  nextTick(measureRecycleRows)
})

onBeforeUnmount(() => {
  clearActionWidths()
})

const onCellRef = (id: string, el: SwipeCellInstance | null, idx: number) => {
  setSwipeRef(el, idx)
  if (el) {
    registerCell(id, el)
    return
  }
  unregisterCell(id)
}

const closeSwipe = (idx: number) => {
  swipeRefs[idx]?.close('right')
}
</script>

<style scoped lang="scss">
// 回收站样式
.recycle-bin-content {
  padding: 8px 0;
}

.empty-recycle {
  text-align: center;
  padding: 32px 0;

  p {
    margin-top: 12px;
    font-size: 12px;
    color: var(--muted);
  }
}

.deleted-list {
  padding: 0 10px;
}

// 弹窗内容滚动容器：约束 2，关闭惯性滚动（独立 UIScrollView 会破坏合成裁剪）。
// 弹窗被 teleport 到 body，scoped 的 :deep 不生效，用根节点 class 限定作用域
:global(.recycle-bin-sheet .van-action-sheet__content) {
  -webkit-overflow-scrolling: auto;
  overscroll-behavior: contain;
}

// 约束 1：行容器同时具备 overflow / contain: paint / clip-path，裁剪进入合成阶段；
// 圆角与 SwipeActionCell 同一套 token，由行容器统一裁切，操作层右缘随卡片一起收圆角
:deep(.van-swipe-cell) {
  overflow: hidden;
  contain: paint;
  border-radius: var(--swipe-radius);
  clip-path: inset(0 round var(--swipe-radius));
  // 约束 8：行容器不透明底色，避免合成时透出下层
  background-color: var(--surface);
  // 行间距放在行容器上：操作层高度与卡片一致，圆角裁切不会落到卡片外侧
  margin-bottom: 9px;

  // 行可聚焦：键盘进入时给出焦点环（outline 会被本行的 clip-path 裁掉，故内缩 2px）
  &:focus-visible {
    outline: 2px solid #07c160;
    outline-offset: -2px;
  }
}

// Vant 把收起动画时长写死在内联样式上，覆写为三端共用的 SWIPE 时长与曲线；
// 拖拽期豁免覆写：Vant 拖拽时内联 transitionDuration 为 0s 实现逐帧跟手，
// 若被 !important 覆盖，位移会变成补间动画追着手指跑（果冻感）
:deep(.van-swipe-cell:not(.is-swipe-dragging) .van-swipe-cell__wrapper) {
  transition-duration: var(--swipe-duration) !important;
  transition-timing-function: var(--swipe-easing) !important;
}

// 约束 4：关闭态且非拖拽时菜单不参与绘制；延迟与收起动画时长同源
:deep(.van-swipe-cell__right) {
  visibility: hidden;
  transition: visibility 0s linear var(--swipe-duration);
}

:deep(.van-swipe-cell.is-swipe-active .van-swipe-cell__right) {
  visibility: visible;
  transition-delay: 0s;
}

.deleted-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  background-color: var(--surface-2);
  // 圆角由外层 van-swipe-cell 统一裁切：卡片自带圆角会在左滑展开时
  // 露出右侧圆角边缘，与操作按钮之间形成断层漏底
  border: 1px solid var(--line);
  transition: all 0.2s ease;

  &:active {
    background-color: #ece5d9;
  }

  &.active {
    background-color: rgba(234, 214, 176, 0.4);
    border-color: var(--gold-soft);

    .deleted-title {
      color: var(--brand-deep);
    }
  }
}

.deleted-info {
  flex: 1;
  min-width: 0;
}

.deleted-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.deleted-title {
  font-size: 13px;
  font-weight: 650;
  color: var(--ink);
  line-height: 1.5;
  word-break: break-all;
}

.deleted-user-info {
  font-size: 11px;
  color: var(--muted);
  margin-bottom: 6px;

  .phone-span {
    margin-left: 12px;
  }
}

.deleted-price-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.deleted-price {
  font-size: 15px;
  font-weight: 750;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

.deleted-time {
  font-size: 10px;
  color: var(--faint);
}

.purge-hint {
  margin-top: 4px;
  font-size: 10.5px;
  color: var(--warn);
}

// 回收站侧拉菜单样式
.recycle-swipe-actions {
  display: flex;
  align-items: stretch;
  height: 100%;

  :deep(.van-button) {
    flex: 0 0 var(--swipe-action-width);
    width: var(--swipe-action-width);
    height: 100%;
    padding: 0 4px;
    border-radius: 0;
    margin: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;

    // 永久删除按钮：橙色警示，文字较长，按长文案按钮宽度展示
    &.purge-btn {
      flex-basis: var(--swipe-action-width-long);
      width: var(--swipe-action-width-long);
      background-color: var(--warn);
      color: var(--surface);

      &.van-button--disabled {
        opacity: 0.5;
        background-color: var(--muted);
      }
    }

    &.van-button--danger {
      background-color: var(--danger);
      color: var(--surface);
    }

    &.van-button--primary {
      background-color: var(--brand);
      color: var(--surface);
    }
  }
}
</style>
