<template>
  <!-- 移动端分类卡片：字段与桌面表格一一对应，操作收进左滑菜单 -->
  <el-card
    shadow="never"
    class="category-card-list"
  >
    <SkeletonList
      v-if="loading && data.length === 0"
      :rows="3"
    />
    <div
      v-else-if="data.length === 0"
      class="card-grid-empty"
    >
      暂无分类数据
    </div>
    <div
      v-else
      class="category-grid"
    >
      <div
        v-for="row in data"
        :key="row.id"
        class="swipe-item"
        :class="{ 'is-open': openId === row.id, 'is-dragging': draggingId === row.id }"
      >
        <!-- 左滑露出：编辑 / 归档（已归档则为启用） -->
        <div class="swipe-actions">
          <button
            type="button"
            class="swipe-action swipe-action--edit"
            @click="handleEdit(row)"
          >
            编辑
          </button>
          <button
            type="button"
            class="swipe-action swipe-action--toggle"
            @click="handleToggle(row)"
          >
            {{ row.status === 'active' ? '归档' : '启用' }}
          </button>
        </div>

        <div
          class="category-card"
          :class="{ 'is-dragging': draggingId === row.id }"
          :style="cardStyle(row)"
          @pointerdown="onPointerDown($event, row.id)"
          @pointermove="onPointerMove($event)"
          @pointerup="onPointerUp($event)"
          @pointercancel="onPointerCancel"
        >
          <div class="card-header">
            <div class="card-title">
              <span class="category-name">{{ row.name }}</span>
              <el-tag
                size="small"
                type="info"
              >
                {{ row.value }}
              </el-tag>
            </div>
            <el-tag
              :type="row.status === 'active' ? 'success' : 'info'"
              size="small"
            >
              {{ row.status === 'active' ? '启用' : '已归档' }}
            </el-tag>
          </div>

          <div class="card-body">
            <div class="info-row">
              <span>排序</span>
              <span class="info-value">{{ row.sort }}</span>
            </div>
            <div class="info-row">
              <span>创建时间</span>
              <span class="info-value">{{ formatTime(row.createdAt) }}</span>
            </div>
            <div class="info-row">
              <span>更新时间</span>
              <span class="info-value">{{ formatTime(row.updatedAt) }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { formatTime } from '../utils'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import type { ProductCategory } from '@promo/shared/types'

defineProps<{
  loading: boolean
  data: ProductCategory[]
}>()

const emit = defineEmits<{
  edit: [row: ProductCategory]
  'toggle-status': [row: ProductCategory]
}>()

// 左滑露出的操作区宽度（两个 72px 按钮）
const ACTION_WIDTH = 144

// 当前展开的卡片：同一时间只允许一张展开
const openId = ref<string | null>(null)
// 正在拖动的卡片与位移
const draggingId = ref('')
const dragX = ref(0)

let dragRowId = ''
let startX = 0
let startY = 0
let startOffset = 0
let axis: 'pending' | 'x' | 'y' = 'pending'
let moved = false
let activeCard: HTMLElement | null = null

const cardStyle = (row: ProductCategory) => {
  const offset = openId.value === row.id
    ? (draggingId.value === row.id ? dragX.value : -ACTION_WIDTH)
    : 0
  return { transform: `translateX(${offset}px)` }
}

const resetDrag = () => {
  dragRowId = ''
  axis = 'pending'
  moved = false
  draggingId.value = ''
  activeCard = null
}

const onPointerDown = (event: PointerEvent, id: string) => {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  if (dragRowId) return
  dragRowId = id
  startX = event.clientX
  startY = event.clientY
  startOffset = openId.value === id ? -ACTION_WIDTH : 0
  dragX.value = startOffset
  axis = 'pending'
  moved = false
  activeCard = event.currentTarget as HTMLElement
  activeCard.setPointerCapture?.(event.pointerId)
}

const onPointerMove = (event: PointerEvent) => {
  if (!dragRowId) return
  const dx = event.clientX - startX
  const dy = event.clientY - startY
  // 主方向判定：竖向滑动交还给页面滚动，不拦截
  if (axis === 'pending') {
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
    axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
    if (axis === 'y') {
      activeCard?.releasePointerCapture?.(event.pointerId)
      resetDrag()
      return
    }
    draggingId.value = dragRowId
  }
  if (axis !== 'x') return
  moved = true
  dragX.value = Math.min(0, Math.max(-ACTION_WIDTH, startOffset + dx))
}

const onPointerUp = (event: PointerEvent) => {
  if (!dragRowId) return
  const id = dragRowId
  if (axis === 'x' && moved) {
    // 超过一半展开宽度则吸附展开，否则回弹关闭
    openId.value = dragX.value <= -ACTION_WIDTH / 2 ? id : null
  } else if (!moved && openId.value === id) {
    // 轻点已展开的卡片：收起
    openId.value = null
  }
  activeCard?.releasePointerCapture?.(event.pointerId)
  resetDrag()
}

const onPointerCancel = () => {
  resetDrag()
}

const handleEdit = (row: ProductCategory) => {
  openId.value = null
  emit('edit', row)
}

const handleToggle = (row: ProductCategory) => {
  openId.value = null
  emit('toggle-status', row)
}
</script>

<style lang="scss" scoped>
.category-card-list {
  margin-top: 16px;
  min-height: 180px;
}

.category-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
}

.swipe-item {
  position: relative;
  // 约束 1：裁剪同时落到绘制与合成阶段，卡片是合成层时也不会把菜单画到行外
  overflow: hidden;
  contain: paint;
  clip-path: inset(0 round 12px);
  // 约束 8：行容器与卡片都必须不透明
  background: #fff;
  border-radius: 12px;
  touch-action: pan-y;
}

// 操作区固定在卡片右侧，随卡片左滑露出
.swipe-actions {
  position: absolute;
  inset: 0 0 0 auto;
  display: flex;
  width: 144px;
  // 约束 4：关闭态且非拖拽时不参与绘制；0.22s 延迟与卡片回位动画一致
  visibility: hidden;
  transition: visibility 0s linear 0.22s;
}

// 展开或拖拽期间放行菜单绘制
.swipe-item.is-open .swipe-actions,
.swipe-item.is-dragging .swipe-actions {
  visibility: visible;
  transition-delay: 0s;
}

.swipe-action {
  flex: 1;
  min-width: 44px;
  border: 0;
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;

  &--edit {
    background: var(--el-color-primary);
  }

  &--toggle {
    background: var(--el-color-warning);
  }
}

.category-card {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
  border: 1px solid var(--el-border-color-light);
  border-radius: 12px;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.05);
  transition: transform 0.22s ease;
  touch-action: pan-y;

  // 约束 3：仅在拖拽期间提升为合成层，松手后自动回落为 auto
  &.is-dragging {
    will-change: transform;
    transition: none;
  }
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 15px;
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.category-name {
  overflow: hidden;
  font-size: 15px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  padding: 12px 15px;
}

.info-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.info-value {
  max-width: 62%;
  font-weight: 600;
  color: var(--el-text-color-primary);
  text-align: right;
  word-break: break-all;
}

.card-grid-empty {
  padding: 40px;
  text-align: center;
  color: var(--el-text-color-secondary);
}
</style>
