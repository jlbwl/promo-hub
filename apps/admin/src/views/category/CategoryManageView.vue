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
      v-model:dispatch-date="dispatchDate"
      :auto-open-export="autoOpenExport"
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

    <!-- 无法直接下载（移动端/微信）时展示图片，供长按保存 -->
    <el-dialog
      v-model="imagePreviewVisible"
      title="派单图片"
      width="92%"
      append-to-body
    >
      <p class="dispatch-image-tip">
        {{ imagePreviewTip }}
      </p>
      <div class="dispatch-image-body">
        <img
          :src="imagePreviewSrc"
          alt="派单图片"
        >
      </div>
      <template #footer>
        <el-button
          type="primary"
          @click="imagePreviewVisible = false"
        >
          关闭
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import CategoryToolbar from './components/CategoryToolbar.vue'
import CategoryTable from './components/CategoryTable.vue'
import CategoryCardList from './components/CategoryCardList.vue'
import CategoryEditDialog from './components/CategoryEditDialog.vue'
import QrCodeDialog from './components/QrCodeDialog.vue'
import PullRefreshHint from '@promo/shared/components/PullRefreshHint.vue'
import { useCategoryAdmin } from './composables/useCategoryAdmin'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import { downloadDataUrl, getDispatchDateStr } from './utils'
import type { DispatchDateOption } from './utils'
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

// 仪表盘「每日派单」快捷入口：仅展开「一键派单」下拉，不触发导出
const route = useRoute()
const router = useRouter()
const autoOpenExport = ref(route.query.action === 'dispatch')

// 派单日期：今天 / 明天，默认明天（保持原有导出次日口径）
const dispatchDate = ref<DispatchDateOption>('next')

// 展开意图是一次性的：消费后清掉查询参数，避免刷新或返回时反复弹开
onMounted(() => {
  if (!autoOpenExport.value) return
  const query = { ...route.query }
  delete query.action
  router.replace({ path: route.path, query })
})

// 打开添加分类弹窗
const openAddDialog = () => editDialogRef.value?.open()
// 打开编辑分类弹窗
const openEditDialog = (row: ProductCategory) => editDialogRef.value?.open(row)
// 打开网址转二维码弹窗
const openQrCodeDialog = () => qrCodeDialogRef.value?.open()
// 一键派单导出（弹窗内当前生成的二维码作为默认二维码获取失败时的回退）
const handleExport = () => exportProducts(qrCodeDialogRef.value?.dataUrl || '', getDispatchDateStr(dispatchDate.value))

// 图片预览层：移动端/微信内置浏览器忽略 a[download]，改为页内长按保存
const imagePreviewVisible = ref(false)
const imagePreviewSrc = ref('')
const imagePreviewTip = computed(() =>
  isMobile.value ? '长按图片保存到相册' : '右键图片选择「图片另存为」'
)
const isWeChatBrowser = /MicroMessenger/i.test(navigator.userAgent)

// 导出图片：桌面端直接下载；移动端、微信内或浏览器不支持 download 时弹预览层
const handleExportImage = async () => {
  const result = await exportProductsImage(qrCodeDialogRef.value?.dataUrl || '', getDispatchDateStr(dispatchDate.value))
  if (!result) return

  if (isMobile.value || isWeChatBrowser || !('download' in document.createElement('a'))) {
    imagePreviewSrc.value = result.dataUrl
    imagePreviewVisible.value = true
    return
  }

  downloadDataUrl(result.dataUrl, result.fileName)
  ElMessage.success('图片已开始下载，请查看浏览器下载目录')
}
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

// 派单图片预览层：移动端长按保存
.dispatch-image-tip {
  margin: 0 0 10px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--el-text-color-secondary);
  text-align: center;
}

.dispatch-image-body {
  max-height: 60vh;
  overflow: auto;
  background: var(--el-fill-color-lighter);
  border-radius: 8px;
}

.dispatch-image-body img {
  display: block;
  width: 100%;
  height: auto;
}
</style>
