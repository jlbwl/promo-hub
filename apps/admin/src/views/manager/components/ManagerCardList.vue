<template>
  <!-- 移动端渠道卡片：左滑菜单承载改名、启用/禁用、删除 -->
  <div
    v-loading="loading && data.length > 0"
    class="manager-card-list"
  >
    <SkeletonList
      v-if="loading && data.length === 0"
      :rows="3"
    />
    <div
      v-else-if="data.length === 0"
      class="card-grid-empty"
    >
      暂无渠道数据
    </div>
    <div
      v-else
      class="manager-grid"
    >
      <SwipeActionCell
        v-for="row in data"
        :key="row.id"
        class="manager-swipe-cell"
        :data-manager-id="row.id"
        :open="openId === row.id"
        @update:open="handleSwipeOpen(row, $event)"
      >
        <div class="manager-card">
          <div class="card-header">
            <span class="manager-name">{{ row.teamName || '--' }}</span>
            <el-tag
              :type="row.status === 'active' ? 'success' : 'danger'"
              size="small"
            >
              {{ row.status === 'active' ? '启用' : '禁用' }}
            </el-tag>
          </div>

          <div class="card-body">
            <div class="info-row">
              <span>手机号</span>
              <span class="info-value">{{ row.phone || '--' }}</span>
            </div>
            <div class="info-row">
              <span>创建时间</span>
              <span class="info-value">{{ formatTime(row.createdAt) }}</span>
            </div>
          </div>
        </div>

        <!-- 按当前状态只显示可执行的那一项 -->
        <template #actions="{ open }">
          <button
            type="button"
            class="swipe-action is-edit"
            :tabindex="open ? 0 : -1"
            @click="handleEditName(row)"
          >
            改名
          </button>
          <button
            v-if="row.status !== 'active'"
            type="button"
            class="swipe-action is-success"
            :tabindex="open ? 0 : -1"
            @click="handleAction(row, 'active')"
          >
            启用
          </button>
          <button
            v-else
            type="button"
            class="swipe-action is-offline"
            :tabindex="open ? 0 : -1"
            @click="handleAction(row, 'inactive')"
          >
            禁用
          </button>
          <button
            type="button"
            class="swipe-action is-danger"
            :class="{ 'is-disabled': row.deleteBlocked }"
            :aria-disabled="row.deleteBlocked ? 'true' : 'false'"
            :title="row.deleteBlocked ? row.deleteBlockedReason : ''"
            :tabindex="open ? 0 : -1"
            @click="handleAction(row, 'delete')"
          >
            删除
          </button>
        </template>
      </SwipeActionCell>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { formatTime as formatTimeBase } from '@promo/shared/utils/helpers'
import type { ManagerItem } from '../../../composables/useManagerList'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import SwipeActionCell from '@promo/shared/components/SwipeActionCell.vue'

defineProps<{
  data: ManagerItem[]
  loading: boolean
}>()

const emit = defineEmits<{
  'toggle-status': [row: ManagerItem, status: 'active' | 'inactive']
  delete: [row: ManagerItem]
  'edit-name': [row: ManagerItem]
}>()

const formatTime = (iso?: string | null) => formatTimeBase(iso || undefined, '--')

// 同一时刻只允许一张卡片展开
const openId = ref<string | null>(null)

const handleSwipeOpen = (row: ManagerItem, open: boolean) => {
  if (open) {
    openId.value = row.id
  } else if (openId.value === row.id) {
    openId.value = null
  }
}

// 改名：复用桌面端同一弹窗与保存接口，先收起菜单再通知父级
const handleEditName = (row: ManagerItem) => {
  openId.value = null
  emit('edit-name', row)
}

// 先收起菜单，再触发页面原有确认流程
const handleAction = (row: ManagerItem, action: 'active' | 'inactive' | 'delete') => {
  openId.value = null
  if (action === 'delete') {
    // 有有效业务数据时服务端会拒绝删除，这里直接说明原因
    if (row.deleteBlocked) {
      ElMessage.warning(row.deleteBlockedReason || '该渠道存在关联业务数据，不允许删除')
      return
    }
    emit('delete', row)
    return
  }
  emit('toggle-status', row, action)
}

const closeSwipeActions = () => {
  openId.value = null
}

// 点击展开卡片以外的区域时收起
const handleDocumentPointerDown = (event: PointerEvent) => {
  if (!openId.value) return
  const target = event.target as HTMLElement | null
  const cell = target?.closest('[data-manager-id]') as HTMLElement | null
  if (!cell || cell.dataset.managerId !== openId.value) {
    openId.value = null
  }
}

onMounted(() => {
  window.addEventListener('scroll', closeSwipeActions, true)
  window.addEventListener('pointerdown', handleDocumentPointerDown, true)
})

onUnmounted(() => {
  window.removeEventListener('scroll', closeSwipeActions, true)
  window.removeEventListener('pointerdown', handleDocumentPointerDown, true)
})
</script>

<style lang="scss" scoped>
.manager-card-list {
  min-height: 180px;
}

.manager-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}

.manager-swipe-cell {
  border-radius: 12px;
}

.manager-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
  border: 1px solid var(--el-border-color-light);
  border-radius: 12px;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.05);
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

.manager-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 15px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-body {
  display: flex;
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
