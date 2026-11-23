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
      <SwipeActionCell
        v-for="row in data"
        :key="row.id"
        class="category-swipe"
        :open="openId === row.id"
        @update:open="handleSwipeOpen(row.id, $event)"
      >
        <!-- 左滑露出：编辑 / 归档（已归档则为启用） -->
        <div class="category-card">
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
        <template #actions="{ open }">
          <button
            type="button"
            class="swipe-action is-edit"
            :tabindex="open ? 0 : -1"
            @click="handleEdit(row)"
          >
            编辑
          </button>
          <button
            type="button"
            class="swipe-action is-offline"
            :tabindex="open ? 0 : -1"
            @click="handleToggle(row)"
          >
            {{ row.status === 'active' ? '归档' : '启用' }}
          </button>
        </template>
      </SwipeActionCell>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { formatTime } from '../utils'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import SwipeActionCell from '@promo/shared/components/SwipeActionCell.vue'
import type { ProductCategory } from '@promo/shared/types'

defineProps<{
  loading: boolean
  data: ProductCategory[]
}>()

const emit = defineEmits<{
  edit: [row: ProductCategory]
  'toggle-status': [row: ProductCategory]
}>()

// 当前展开的卡片：同一时间只允许一张展开，手势由 SwipeActionCell 统一承载
const openId = ref<string | null>(null)

const handleSwipeOpen = (id: string, open: boolean) => {
  if (open) {
    openId.value = id
  } else if (openId.value === id) {
    openId.value = null
  }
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

// 圆角与硬裁切由左滑组件根节点统一承接，页面只声明外框与投影
.category-swipe {
  border: 1px solid var(--el-border-color-light);
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.05);
}

.category-card {
  display: flex;
  flex-direction: column;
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
