<template>
  <div
    ref="pageRef"
    class="category-manage"
  >
    <!-- 移动端下拉刷新指示器（桌面端不显示、也不注册手势） -->
    <PullRefreshHint
      v-if="isMobile"
      :offset="offset"
      :text="hintText"
      :dragging="pulling"
      :refreshing="refreshing"
    />

    <!-- 工具栏 -->
    <CategoryToolbar
      @add="openAddDialog"
      @export-products="handleExport"
      @export-image="handleExportImage"
      @show-qr="openQrCodeDialog"
      @refresh="loadData"
    />

    <!-- 分类表格（移动端切换为单列卡片） -->
    <LoadFailed
      v-if="loadError && tableData.length === 0"
      message="分类列表加载失败"
      :retrying="loading"
      @retry="loadData"
    />
    <template v-else>
      <LoadFailed
        v-if="loadError"
        compact
        message="刷新失败，当前显示的是上次数据"
        :retrying="loading"
        @retry="loadData"
      />
      <CategoryTable
        v-if="!isMobile"
        :loading="loading"
        :data="tableData"
        @edit="openEditDialog"
        @toggle-status="handleToggleStatus"
      />
      <CategoryCardList
        v-else
        :loading="loading"
        :data="tableData"
        @edit="openEditDialog"
        @toggle-status="handleToggleStatus"
      />
    </template>

    <!-- 弹窗组 -->
    <CategoryEditDialog
      ref="editDialogRef"
      @success="loadData"
    />
    <QrCodeDialog ref="qrCodeDialogRef" />
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import CategoryToolbar from './components/CategoryToolbar.vue'
import CategoryTable from './components/CategoryTable.vue'
import CategoryCardList from './components/CategoryCardList.vue'
import CategoryEditDialog from './components/CategoryEditDialog.vue'
import QrCodeDialog from './components/QrCodeDialog.vue'
import PullRefreshHint from '../../components/PullRefreshHint.vue'
import { useCategoryAdmin } from './composables/useCategoryAdmin'
import { useIsMobile } from '../../composables/useIsMobile'
import { usePullToRefresh } from '../../composables/usePullToRefresh'
import type { ProductCategory } from '@promo/shared/types'

const {
  loading,
  loadError,
  tableData,
  loadData,
  handleToggleStatus,
  exportProducts,
  exportProductsImage,
} = useCategoryAdmin()

// 移动端切换为单列卡片，并支持下拉刷新；桌面端保持表格与刷新按钮
const { isMobile } = useIsMobile()
const pageRef = ref<HTMLElement | null>(null)
const { offset, pulling, refreshing, hintText } = usePullToRefresh(loadData, pageRef)

const editDialogRef = ref<{ open: (row?: ProductCategory) => void } | null>(null)
const qrCodeDialogRef = ref<{ open: () => void; dataUrl: string } | null>(null)

// 打开添加分类弹窗
const openAddDialog = () => editDialogRef.value?.open()
// 打开编辑分类弹窗
const openEditDialog = (row: ProductCategory) => editDialogRef.value?.open(row)
// 打开网址转二维码弹窗
const openQrCodeDialog = () => qrCodeDialogRef.value?.open()
// 一键派单导出（弹窗内当前生成的二维码作为默认二维码获取失败时的回退）
const handleExport = () => exportProducts(qrCodeDialogRef.value?.dataUrl || '')
// 一键派单导出图片：与表格导出同一批数据
const handleExportImage = () => exportProductsImage()
</script>

<style lang="scss" scoped>
// 表格样式同时作用于分类表格与二维码弹窗内的表格
.category-manage {
  :deep(.el-table) {
    min-width: 768px;
  }
}

@media (max-width: 768px) {
  .category-manage {
    :deep(.el-table) {
      font-size: 12px;
    }

    :deep(.el-table th) {
      font-size: 12px;
      padding: 8px 4px;
    }

    :deep(.el-table td) {
      padding: 8px 4px;
    }

    :deep(.el-dialog) {
      width: 95% !important;
    }

    :deep(.el-form-item__label) {
      width: 90px !important;
      font-size: 13px;
    }

    :deep(.el-form-item__content) {
      margin-left: 90px !important;
    }
  }
}
</style>
