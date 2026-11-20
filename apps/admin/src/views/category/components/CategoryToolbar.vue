<template>
  <!-- 搜索栏 -->
  <el-card
    shadow="never"
    class="search-card"
  >
    <el-row
      :gutter="20"
      align="middle"
    >
      <el-col
        :span="8"
        class="action-col"
      >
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
            style="margin-left: 12px;"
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
          <el-radio-group
            v-model="dispatchDate"
            size="small"
          >
            <el-radio-button value="today">
              今天
            </el-radio-button>
            <el-radio-button value="next">
              明天
            </el-radio-button>
          </el-radio-group>
        </div>
        <el-button
          type="info"
          icon="Scan"
          style="margin-left: 12px;"
          @click="emit('show-qr')"
        >
          网址转二维码
        </el-button>
      </el-col>
      <el-col
        v-if="!isMobile"
        :span="20"
        style="text-align: right;"
      >
        <el-button
          icon="Refresh"
          @click="emit('refresh')"
        >
          刷新
        </el-button>
      </el-col>
    </el-row>
  </el-card>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useIsMobile } from '../../../composables/useIsMobile'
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
.search-card {
  :deep(.el-card__body) {
    padding-bottom: 2px;
  }
}

.dispatch-date {
  display: inline-flex;
  align-items: center;
  margin-left: 12px;
}

.dispatch-date-label {
  margin-right: 8px;
  font-size: 13px;
  color: #606266;
  white-space: nowrap;
}

@media (max-width: 768px) {
  .search-card {
    :deep(.el-card__body) {
      padding: 12px;
    }

    :deep(.el-row) {
      margin-right: 0;
      margin-left: 0;
    }

    :deep(.el-col) {
      width: 100%;
      max-width: 100%;
      padding-right: 0;
      padding-left: 0;
    }

    /* 三个操作按钮一行三列等宽，高度 44px；日期选择单独占一行放在按钮下方 */
    :deep(.action-col) {
      display: grid;
      flex: 0 0 100%;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }

    :deep(.action-col .dispatch-date) {
      order: 2;
      grid-column: 1 / -1;
      width: 100%;
      margin-left: 0;
      min-height: 36px;
    }

    :deep(.action-col .el-button) {
      width: 100%;
      min-width: 0;
      min-height: 44px;
      padding: 0 4px;
      margin: 0 !important;
      font-size: 12px;
    }

    /* 一键派单改为下拉入口后，触发器需撑满所在列 */
    :deep(.action-col > .el-dropdown) {
      width: 100%;
      min-width: 0;
    }

    /* 窄屏去掉图标，保证「网址转二维码」完整显示 */
    :deep(.action-col .el-button .el-icon) {
      display: none;
    }

    :deep(.action-col .el-button > span) {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }

  /* 320 档再压缩间距与内边距，避免「网址转二维码」被省略 */
  @media (max-width: 360px) {
    .search-card {
      :deep(.action-col) {
        gap: 8px;
      }

      :deep(.action-col .el-button) {
        padding: 0 2px;
      }
    }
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
