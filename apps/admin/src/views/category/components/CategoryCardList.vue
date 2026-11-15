<template>
  <!-- 移动端分类卡片：字段与桌面表格一一对应，操作全部可达 -->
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
        class="category-card"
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

        <div class="card-footer">
          <el-button
            text
            type="primary"
            size="small"
            @click="emit('edit', row)"
          >
            编辑
          </el-button>
          <el-button
            text
            type="warning"
            size="small"
            @click="emit('toggle-status', row)"
          >
            {{ row.status === 'active' ? '归档' : '启用' }}
          </el-button>
        </div>
      </div>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { formatTime } from '../utils'
import SkeletonList from '../../../components/SkeletonList.vue'
import type { ProductCategory } from '@promo/shared/types'

defineProps<{
  loading: boolean
  data: ProductCategory[]
}>()

const emit = defineEmits<{
  edit: [row: ProductCategory]
  'toggle-status': [row: ProductCategory]
}>()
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

.category-card {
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

.card-footer {
  display: flex;
  justify-content: flex-end;
  gap: 4px;
  padding: 4px 15px;
  background: var(--el-fill-color-light);
  border-top: 1px solid var(--el-border-color-lighter);
}

// 操作按钮保证 44px 触控热区
.card-footer :deep(.el-button) {
  min-width: 44px;
  min-height: 44px;
}

.card-grid-empty {
  padding: 40px;
  text-align: center;
  color: var(--el-text-color-secondary);
}
</style>
