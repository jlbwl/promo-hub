<template>
  <!-- 搜索栏 -->
  <el-card
    shadow="never"
    class="search-card"
  >
    <div class="toolbar">
      <!-- 操作区：新建 → 导出（含派单日期）→ 工具，按功能分组 -->
      <div class="toolbar-actions">
        <el-button
          type="primary"
          icon="Plus"
          @click="emit('add')"
        >
          添加分类
        </el-button>
        <el-dropdown
          ref="exportDropdownRef"
          trigger="click"
          popper-class="category-export-dropdown"
          @command="handleExportCommand"
        >
          <el-button
            type="success"
            icon="Download"
          >
            一键派单
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="excel">
                导出表格
              </el-dropdown-item>
              <el-dropdown-item command="image">
                导出图片
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <div class="dispatch-date">
          <span class="dispatch-date-label">派单日期</span>
          <el-radio-group v-model="dispatchDate">
            <el-radio-button value="today">
              今天
            </el-radio-button>
            <el-radio-button value="next">
              明天
            </el-radio-button>
          </el-radio-group>
        </div>
        <span
          class="toolbar-divider"
          aria-hidden="true"
        />
        <el-button
          class="qr-btn"
          type="info"
          icon="Scan"
          @click="emit('show-qr')"
        >
          网址转二维码
        </el-button>
      </div>
      <el-button
        v-if="!isMobile"
        class="refresh-btn"
        icon="Refresh"
        @click="emit('refresh')"
      >
        刷新
      </el-button>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import type { DispatchDateOption } from '../utils'

const props = withDefaults(defineProps<{
  /** 从仪表盘快捷卡片进入时置为 true：仅展开下拉，不触发任何导出 */
  autoOpenExport?: boolean
}>(), {
  autoOpenExport: false,
})

// 派单日期：今天 / 明天，默认明天（保持原有「导出次日」口径）
const dispatchDate = defineModel<DispatchDateOption>('dispatchDate', { default: 'next' })

const emit = defineEmits<{
  add: []
  'export-products': []
  'export-image': []
  'show-qr': []
  refresh: []
}>()

// 移动端不显示刷新按钮，改用整页下拉刷新
const { isMobile } = useIsMobile()

// 一键派单下拉：表格导出沿用原能力，图片导出为新增
const handleExportCommand = (command: string) => {
  if (command === 'excel') emit('export-products')
  if (command === 'image') emit('export-image')
}

// 显式展开意图：等进入页面的那次点击事件完成冒泡后再打开，
// 否则下拉的「点击外部关闭」会把同一次点击当成 outside click 立即收起
const exportDropdownRef = ref<{ handleOpen: () => void } | null>(null)
onMounted(() => {
  if (!props.autoOpenExport) return
  window.setTimeout(() => exportDropdownRef.value?.handleOpen(), 150)
})
</script>

<style lang="scss" scoped>
/* 工具栏：左侧操作区、右侧刷新，两端对齐；桌面端一行排布，空间不足时整体换行 */
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

/* 按钮与日期单选组统一 32px 高，「一键派单」与「派单日期」构成导出分组 */
.toolbar-actions :deep(.el-button),
.toolbar-actions :deep(.el-radio-button__inner) {
  height: 32px;
}

/* 功能分组的细分隔线：导出分组与「网址转二维码」之间 */
.toolbar-divider {
  width: 1px;
  height: 20px;
  background: var(--el-border-color);
}

.dispatch-date {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.dispatch-date-label {
  font-size: 13px;
  line-height: 1;
  color: var(--el-text-color-regular);
  white-space: nowrap;
}

.refresh-btn {
  flex: none;
}

@media (max-width: 768px) {
  .search-card {
    :deep(.el-card__body) {
      padding: 12px;
    }
  }

  .toolbar {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }

  /* 移动端两列：添加分类 / 一键派单，日期与工具各自整行，避免挤压换行 */
  .toolbar-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .toolbar-divider {
    display: none;
  }

  .toolbar-actions :deep(.el-button) {
    width: 100%;
    min-width: 0;
    min-height: 44px;
    padding: 0 6px;
    font-size: 13px;
  }

  .toolbar-actions > :deep(.el-dropdown) {
    grid-row: 3;
    grid-column: 1 / -1;
    width: 100%;
    min-width: 0;
  }

  /* 移动端位置对调：「网址转二维码」提到第一行右侧，「一键派单」下移为整行 */
  .qr-btn {
    grid-row: 1;
    grid-column: 2;
  }

  /* 派单日期整行：标签固定，今天/明天等分撑满，触控高度 44px */
  .dispatch-date {
    grid-row: 2;
    grid-column: 1 / -1;
    min-height: 44px;
  }

  .dispatch-date :deep(.el-radio-group) {
    display: flex;
    flex: 1;
  }

  .dispatch-date :deep(.el-radio-button) {
    flex: 1;
  }

  .dispatch-date :deep(.el-radio-button__inner) {
    width: 100%;
    height: 44px;
    padding: 0 4px;
    font-size: 14px;
    line-height: 44px;
  }
}
</style>

<style lang="scss">
/* 下拉菜单挂载在 body 下，需非 scoped 样式；移动端保证两个选项有 44px 触控高度 */
@media (max-width: 768px) {
  .category-export-dropdown .el-dropdown-menu__item {
    min-height: 44px;
    font-size: 14px;
  }
}
</style>
