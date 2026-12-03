<template>
  <div
    ref="pageRef"
    class="customer-manage"
  >
    <!-- 移动端下拉刷新指示器（桌面端隐藏） -->
    <div
      class="pull-refresh"
      :style="{ height: `${offset}px` }"
    >
      <span v-if="offset > 0">{{ hintText }}</span>
    </div>

    <CustomerToolbar
      v-model:keyword="searchKeyword"
      @search="handleSearch"
      @add="openAddDialog"
      @import="openImportDialog"
      @qrcode="openQrcodeDialog"
      @export="exportCustomers"
      @template="downloadTemplate"
    />

    <LoadFailed
      v-if="loadError && tableData.length === 0"
      message="客户列表加载失败"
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

      <CustomerCardGrid
        :data="tableData"
        :loading="loading"
        @edit="openEditDialog"
        @delete="handleDelete"
        @replace-qrcode="replaceQrcode"
        @edit-payment-info="openPaymentInfoDialog"
      />

      <div class="customer-pagination">
        <span
          v-if="isMobile"
          class="pagination-total"
        >共 {{ pagination.total }} 条</span>
        <el-pagination
          :current-page="pagination.page"
          :page-size="pagination.pageSize"
          :total="pagination.total"
          :page-sizes="pageSizes"
          :layout="paginationLayout"
          :pager-count="isMobile ? 5 : 7"
          :size="isMobile ? 'small' : 'default'"
          background
          @current-change="handlePageChange"
          @size-change="handleSizeChange"
        />
      </div>
    </template>

    <CustomerFormDialog
      ref="formDialogRef"
      :save="saveCustomer"
      @success="loadData"
    />

    <CustomerPaymentInfoDialog
      ref="paymentInfoDialogRef"
      :save="updateCustomerPaymentInfo"
      @success="loadData"
    />

    <CustomerImportDialog
      ref="importDialogRef"
      @success="loadData"
      @template="downloadTemplate"
    />

    <CustomerQrcodeUploadDialog
      ref="qrcodeDialogRef"
      @success="loadData"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import CustomerToolbar from './components/CustomerToolbar.vue'
import CustomerCardGrid from './components/CustomerCardGrid.vue'
import CustomerFormDialog from './components/CustomerFormDialog.vue'
import CustomerPaymentInfoDialog from './components/CustomerPaymentInfoDialog.vue'
import CustomerImportDialog from './components/CustomerImportDialog.vue'
import CustomerQrcodeUploadDialog from './components/CustomerQrcodeUploadDialog.vue'
import { useCustomerAdmin } from './composables/useCustomerAdmin'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import type { CustomerItem } from './utils'

const {
  searchKeyword,
  loading,
  loadError,
  pagination,
  pageSizes,
  tableData,
  loadData,
  handleSearch,
  replaceQrcode,
  saveCustomer,
  updateCustomerPaymentInfo,
  handleDelete,
  exportCustomers,
  downloadTemplate,
} = useCustomerAdmin()

const { isMobile } = useIsMobile()

// 移动端下拉刷新：复用 loadData（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(() => loadData(), pageRef)
// 移动端隐藏每页条数与跳页，避免分页器超出视口
const paginationLayout = computed(() =>
  isMobile.value ? 'prev, pager, next' : 'total, sizes, prev, pager, next, jumper',
)

const formDialogRef = ref<{ open: (row?: CustomerItem) => void } | null>(null)
const paymentInfoDialogRef = ref<{ open: (row: CustomerItem) => void } | null>(null)
const importDialogRef = ref<{ open: () => void } | null>(null)
const qrcodeDialogRef = ref<{ open: () => void } | null>(null)

const openAddDialog = () => formDialogRef.value?.open()
const openEditDialog = (row: CustomerItem) => formDialogRef.value?.open(row)
const openPaymentInfoDialog = (row: CustomerItem) => paymentInfoDialogRef.value?.open(row)
const openImportDialog = () => importDialogRef.value?.open()
const openQrcodeDialog = () => qrcodeDialogRef.value?.open()

const handlePageChange = (page: number) => {
  pagination.page = page
  loadData()
}

const handleSizeChange = (pageSize: number) => {
  pagination.pageSize = pageSize
  pagination.page = 1
  loadData()
}
</script>

<style lang="scss" scoped>
/* 移动端下拉刷新指示器（桌面端隐藏） */
.pull-refresh {
  display: none;
}

.customer-pagination {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

@media (max-width: 768px) {
  .pull-refresh {
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    transition: height 0.2s ease;
  }

  .customer-manage {
    :deep(.el-dialog) {
      width: 95% !important;
    }
  }

  .customer-pagination {
    flex-direction: column;
    align-items: center;
    gap: 6px;
    justify-content: center;

    .pagination-total {
      font-size: 12px;
      color: #909399;
    }
  }
}
</style>
