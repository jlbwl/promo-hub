<template>
  <!-- 回收站弹窗 -->
  <van-action-sheet
    :show="show"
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
      >
        <van-swipe-cell
          v-for="(order, idx) in orders"
          :key="order.id"
          :ref="el => setSwipeRef(el, idx)"
          right-width="200"
        >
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
                  v-if="order.fundAccount"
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
                <span class="deleted-price">{{ order.productPrice }}</span>
                <span class="deleted-time">删除于 {{ formatTime(order.deletedAt) }}</span>
              </div>
              <p
                v-if="purgeDisabledReason(order.status)"
                class="purge-hint"
              >
                {{ purgeDisabledReason(order.status) }}
              </p>
            </div>
          </div>
          <template #right>
            <div class="recycle-swipe-actions">
              <van-button
                type="primary"
                square
                text="恢复"
                @click="emit('restore', order)"
              />
              <van-button
                class="purge-btn"
                square
                :disabled="!canPurgeOrder(order.status)"
                :text="canPurgeOrder(order.status) ? '永久删除' : '不可删除'"
                @click="canPurgeOrder(order.status) && emit('purge', order)"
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
import { formatTime, maskPhone } from '../utils'
import { canPurgeOrder, purgeDisabledReason } from '../orderActions'
import type { Order } from '@promo/shared/types'

defineProps<{
  show: boolean
  orders: Order[]
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  restore: [order: Order]
  purge: [order: Order]
}>()

// 记录每个 swipe-cell 实例，供「取消」按钮收起滑出的操作栏
const swipeRefs: unknown[] = []

const setSwipeRef = (el: unknown, idx: number) => {
  swipeRefs[idx] = el
}

const closeSwipe = (idx: number) => {
  ;(swipeRefs[idx] as { close?: () => void } | null)?.close?.()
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

// 弹窗内是独立滚动容器：clip-path 在合成阶段同样裁剪，滚动时右滑操作层不会漏出；
// 用直角 inset(0) 与原裁剪范围一致，卡片圆角不受影响
:deep(.van-swipe-cell) {
  clip-path: inset(0);
}

.deleted-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  margin-bottom: 9px;
  background-color: var(--surface-2);
  border-radius: var(--r-md);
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
  width: 100%;

  // 永久删除按钮：橙色警示，区别于恢复（金棕）与取消（红）；
  // 文字较长，分配更大宽度并禁止换行，保证三个按钮完整显示
  .purge-btn {
    flex: 1.4;
    background-color: var(--warn);
    color: var(--surface);

    &.van-button--disabled {
      opacity: 0.5;
      background-color: var(--muted);
    }
  }

  :deep(.van-button) {
    flex: 1;
    height: 100%;
    border-radius: 0;
    margin: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;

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
