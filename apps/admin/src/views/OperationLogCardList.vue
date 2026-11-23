<template>
  <!-- 移动端操作日志卡片流：字段与桌面表格对齐，详情在卡片内展开 -->
  <div
    v-loading="loading && logs.length > 0"
    class="operation-log-card-list"
  >
    <SkeletonList
      v-if="loading && logs.length === 0"
      :rows="3"
    />
    <div
      v-else-if="logs.length === 0"
      class="card-grid-empty"
    >
      暂无操作日志
    </div>
    <div
      v-else
      class="log-grid"
    >
      <div
        v-for="(row, index) in logs"
        :key="row.id || `log-${index}`"
        class="log-card"
      >
        <div class="card-header">
          <span class="action-title">{{ operationTypeLabel(row.operationType) }}{{ targetTypeLabel(row.targetType) }}</span>
          <el-tag
            v-if="row.operationType === 'delete' || row.operationType === 'offline'"
            :type="operationTagType(row.operationType)"
            size="small"
          >
            {{ operationTypeLabel(row.operationType) }}
          </el-tag>
        </div>

        <div class="card-body">
          <div class="info-row">
            <span class="info-label">操作人</span>
            <span class="info-value">
              {{ row.adminName || '未知管理员' }}
              <template v-if="row.adminPhone">（{{ maskPhones(row.adminPhone) }}）</template>
            </span>
          </div>
          <div class="info-row">
            <span class="info-label">操作对象</span>
            <span class="info-value">
              <template v-if="canJumpTarget(row)">
                {{ targetTypeLabel(row.targetType) }}「<button
                  type="button"
                  class="target-link"
                  @click="emit('jump', row)"
                >{{ row.targetName || row.targetId }}</button>」
              </template>
              <template v-else>
                {{ targetTypeLabel(row.targetType) }}「{{ row.targetName || row.targetId || '-' }}」
              </template>
            </span>
          </div>
          <div class="info-row">
            <span class="info-label">来源 IP</span>
            <span class="info-value">{{ ipOf(row) || '—' }}</span>
          </div>
          <div class="info-row">
            <span class="info-label">操作时间</span>
            <span class="info-value">{{ formatLogTime(row.createdAt) }}</span>
          </div>
          <div
            v-if="row.reason"
            class="info-row"
          >
            <span class="info-label">操作原因</span>
            <span class="info-value">{{ row.reason }}</span>
          </div>

          <button
            type="button"
            class="expand-toggle"
            :aria-expanded="expandedId === rowKey(row, index)"
            @click="toggle(row, index)"
          >
            {{ expandedId === rowKey(row, index) ? '收起详情' : '查看详情' }}
          </button>
        </div>

        <!-- 未展开时不渲染，不占空间 -->
        <div
          v-if="expandedId === rowKey(row, index)"
          class="card-detail"
        >
          <p class="detail-summary">
            {{ viewOf(row).summary || buildFallbackSummary(row) }}
          </p>

          <div
            v-if="viewOf(row).changes.length"
            class="change-list"
          >
            <div
              v-for="change in viewOf(row).changes"
              :key="change.key"
              class="change-item"
            >
              <div class="change-label">
                {{ change.label }}
              </div>
              <div class="change-values">
                <span class="change-from">{{ change.from }}</span>
                <span class="change-arrow">→</span>
                <span class="change-to">{{ change.to }}</span>
              </div>
            </div>
          </div>

          <div
            v-if="viewOf(row).meta.length"
            class="meta-list"
          >
            <div
              v-for="item in viewOf(row).meta"
              :key="item.key"
              class="meta-row"
            >
              <span class="meta-label">{{ item.label }}</span>
              <span class="meta-value">{{ item.value }}</span>
            </div>
          </div>

          <el-collapse
            v-if="viewOf(row).isJson"
            class="raw-json"
          >
            <el-collapse-item
              title="原始 JSON"
              name="raw"
            >
              <pre class="detail-json">{{ viewOf(row).raw }}</pre>
            </el-collapse-item>
          </el-collapse>

          <div
            v-if="row.targetId || canJumpTarget(row)"
            class="detail-actions"
          >
            <el-button
              v-if="row.targetId"
              link
              type="primary"
              @click="emit('copy', row.targetId)"
            >
              复制目标 ID
            </el-button>
            <el-button
              v-if="canJumpTarget(row)"
              link
              type="primary"
              @click="emit('jump', row)"
            >
              前往{{ targetModuleLabel(row.targetType) }}
            </el-button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import {
  buildDetailView,
  buildFallbackSummary,
  canJumpTarget,
  formatLogTime,
  getOperationLogIp,
  maskPhones,
  operationTagType,
  operationTypeLabel,
  targetModuleLabel,
  targetTypeLabel,
  type DetailView,
  type OperationLogRow,
} from './operationLogDetail'

const props = defineProps<{
  loading: boolean
  logs: OperationLogRow[]
}>()

const emit = defineEmits<{
  jump: [row: OperationLogRow]
  copy: [text: string]
}>()

const expandedId = ref<string | null>(null)

const rowKey = (row: OperationLogRow, index: number): string => row.id || `log-${index}`

// 每页条数有限，统一预算详情解析，供来源 IP 与展开区复用
const detailViews = computed<Map<string, DetailView>>(() => {
  const map = new Map<string, DetailView>()
  props.logs.forEach((row, index) => {
    map.set(rowKey(row, index), buildDetailView(row))
  })
  return map
})

const viewOf = (row: OperationLogRow): DetailView => {
  const index = props.logs.indexOf(row)
  return detailViews.value.get(rowKey(row, index)) || buildDetailView(row)
}

const ipOf = (row: OperationLogRow): string => getOperationLogIp(row, viewOf(row))

const toggle = (row: OperationLogRow, index: number) => {
  const key = rowKey(row, index)
  expandedId.value = expandedId.value === key ? null : key
}
</script>

<style lang="scss" scoped>
.operation-log-card-list {
  min-height: 180px;
}

.log-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
}

.log-card {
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

.action-title {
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

.info-label {
  flex-shrink: 0;
}

.info-value {
  min-width: 0;
  max-width: 68%;
  font-weight: 600;
  color: var(--el-text-color-primary);
  text-align: right;
  word-break: break-all;
}

.target-link {
  display: inline;
  padding: 0;
  font: inherit;
  font-weight: 600;
  color: var(--el-color-primary);
  text-align: right;
  text-decoration: underline;
  cursor: pointer;
  background: none;
  border: 0;
}

// 展开/收起：保留 44px 触控热区
.expand-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 44px;
  margin-top: 2px;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  color: var(--el-color-primary);
  cursor: pointer;
  background: var(--el-fill-color-lighter);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;

  &:active {
    background: var(--el-fill-color);
  }
}

.card-detail {
  padding: 0 15px 14px;
  border-top: 1px dashed var(--el-border-color-lighter);
}

.detail-summary {
  margin: 12px 0 0;
  padding: 10px 12px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--el-text-color-primary);
  word-break: break-all;
  background: var(--el-fill-color-lighter);
  border-radius: 8px;
}

.change-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}

.change-item {
  padding: 8px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}

.change-label {
  margin-bottom: 4px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.change-values {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13px;
  word-break: break-all;
}

.change-from {
  color: var(--el-text-color-secondary);
}

.change-arrow {
  color: var(--el-text-color-placeholder);
}

.change-to {
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.meta-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 12px;
}

.meta-row {
  display: flex;
  gap: 12px;
  padding: 6px 0;
  font-size: 13px;
  border-bottom: 1px dashed var(--el-border-color-lighter);

  &:last-child {
    border-bottom: none;
  }
}

.meta-label {
  width: 92px;
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
}

.meta-value {
  flex: 1;
  min-width: 0;
  color: var(--el-text-color-primary);
  word-break: break-all;
}

.raw-json {
  margin-top: 12px;

  :deep(.el-collapse-item__header) {
    font-size: 13px;
    color: var(--el-text-color-secondary);
  }
}

.detail-json {
  padding: 10px;
  margin: 0;
  overflow-y: auto;
  font-family: monospace;
  font-size: 11px;
  line-height: 1.5;
  color: var(--el-text-color-regular);
  white-space: pre-wrap;
  word-break: break-all;
  background: var(--el-fill-color-lighter);
  border-radius: 8px;
  max-height: 240px;
}

.detail-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 10px;

  :deep(.el-button) {
    min-height: 44px;
    margin-left: 0;
  }
}

.card-grid-empty {
  padding: 40px;
  text-align: center;
  color: var(--el-text-color-secondary);
}
</style>
