<template>
  <!-- 移动端团队卡片：左滑菜单承载启用/禁用/删除 -->
  <div
    v-loading="loading && data.length > 0"
    class="team-card-list"
  >
    <SkeletonList
      v-if="loading && data.length === 0"
      :rows="3"
    />
    <div
      v-else-if="data.length === 0"
      class="card-grid-empty"
    >
      暂无团队数据
    </div>
    <div
      v-else
      class="team-grid"
    >
      <SwipeActionCell
        v-for="row in data"
        :key="row.id"
        class="team-swipe-cell"
        :data-team-id="row.id"
        :open="openId === row.id"
        @update:open="handleSwipeOpen(row, $event)"
      >
        <div class="team-card">
          <div class="card-header">
            <span class="team-name">{{ row.teamName || '--' }}</span>
            <el-tag
              :type="row.status === 1 ? 'success' : 'danger'"
              size="small"
            >
              {{ row.status === 1 ? '启用' : '禁用' }}
            </el-tag>
          </div>

          <div class="card-body">
            <div class="info-row">
              <span>手机号</span>
              <span class="info-value">{{ row.phone || '--' }}</span>
            </div>
            <div class="info-row">
              <span>注册时间</span>
              <span class="info-value">{{ formatTime(row.createdAt) }}</span>
            </div>
            <div class="info-row">
              <span>最近登录</span>
              <span class="info-value">{{ formatTime(row.lastLoginAt, '从未登录') }}</span>
            </div>
          </div>
        </div>

        <!-- 按当前状态只显示可执行的那一项 -->
        <template #actions="{ open }">
          <button
            type="button"
            class="swipe-action is-payment"
            :tabindex="open ? 0 : -1"
            @click="handleAction(row, 'payment')"
          >
            收款方式
          </button>
          <button
            v-if="row.status !== 1"
            type="button"
            class="swipe-action is-success"
            :tabindex="open ? 0 : -1"
            @click="handleAction(row, 'enable')"
          >
            启用
          </button>
          <button
            v-else
            type="button"
            class="swipe-action is-offline"
            :tabindex="open ? 0 : -1"
            @click="handleAction(row, 'disable')"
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
import type { UserItem } from '../../../composables/useUserList'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import SwipeActionCell from '@promo/shared/components/SwipeActionCell.vue'

defineProps<{
  data: UserItem[]
  loading: boolean
}>()

const emit = defineEmits<{
  'toggle-status': [row: UserItem, status: number]
  delete: [row: UserItem]
  'payment-card': [row: UserItem]
}>()

const formatTime = (iso?: string | null, emptyText = '--') => formatTimeBase(iso || undefined, emptyText)

// 同一时刻只允许一张卡片展开
const openId = ref<string | null>(null)

const handleSwipeOpen = (row: UserItem, open: boolean) => {
  if (open) {
    openId.value = row.id
  } else if (openId.value === row.id) {
    openId.value = null
  }
}

// 先收起菜单，再触发页面原有确认流程
const handleAction = (row: UserItem, action: 'payment' | 'enable' | 'disable' | 'delete') => {
  openId.value = null
  if (action === 'payment') {
    emit('payment-card', row)
    return
  }
  if (action === 'delete') {
    // 有有效业务数据时服务端会拒绝删除，这里直接说明原因
    if (row.deleteBlocked) {
      ElMessage.warning(row.deleteBlockedReason || '该团队存在关联业务数据，不允许删除')
      return
    }
    emit('delete', row)
    return
  }
  emit('toggle-status', row, action === 'enable' ? 1 : 0)
}

const closeSwipeActions = () => {
  openId.value = null
}

// 点击展开卡片以外的区域时收起
const handleDocumentPointerDown = (event: PointerEvent) => {
  if (!openId.value) return
  const target = event.target as HTMLElement | null
  const cell = target?.closest('[data-team-id]') as HTMLElement | null
  if (!cell || cell.dataset.teamId !== openId.value) {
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
.team-card-list {
  min-height: 180px;
}

.team-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
}

.team-swipe-cell {
  border-radius: 12px;
}

.team-card {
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

.team-name {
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
