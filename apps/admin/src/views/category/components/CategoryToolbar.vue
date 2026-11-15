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
        <el-button
          type="success"
          icon="Download"
          style="margin-left: 12px;"
          @click="emit('export-products')"
        >
          一键派单
        </el-button>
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
import { useIsMobile } from '../../../composables/useIsMobile'

const emit = defineEmits<{
  add: []
  'export-products': []
  'show-qr': []
  refresh: []
}>()

// 移动端不显示刷新按钮，改用整页下拉刷新
const { isMobile } = useIsMobile()
</script>

<style lang="scss" scoped>
.search-card {
  :deep(.el-card__body) {
    padding-bottom: 2px;
  }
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

    /* 三个操作按钮一行三列等宽，高度 44px */
    :deep(.action-col) {
      display: grid;
      flex: 0 0 100%;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }

    :deep(.action-col .el-button) {
      width: 100%;
      min-width: 0;
      min-height: 44px;
      padding: 0 4px;
      margin: 0 !important;
      font-size: 12px;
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
