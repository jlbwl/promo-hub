<template>
  <!-- 单选框组配置 -->
  <div class="option-group-config">
    <div class="option-group-header">
      <span style="font-size: 13px; color: #606266;">用户使用时需选择的选项（如套餐、规格等）</span>
      <div>
        <el-button
          v-if="!hidePosterBatchAdd"
          type="primary"
          size="small"
          @click="openBatchAdd"
        >
          批量添加
        </el-button>
        <el-button
          size="small"
          @click="confirmClear"
        >
          清空
        </el-button>
      </div>
    </div>

    <!-- 选项表格 -->
    <div
      v-if="options.length > 0"
      class="option-table-wrapper"
    >
      <table class="option-table">
        <colgroup>
          <col class="col-label">
          <col class="col-limit">
          <col class="col-compound">
          <col class="col-redirect">
          <col class="col-actions">
        </colgroup>
        <thead>
          <tr>
            <th>
              选项
            </th>
            <th>
              限制做单量
            </th>
            <th title="一次点击可做多个任务，不合并做单记录">
              复合码
            </th>
            <th>
              提交后跳转
            </th>
            <th>
              操作
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(opt, idx) in options"
            :key="idx"
          >
            <td data-label="选项">
              <el-input
                :model-value="opt.label"
                placeholder="请输入"
                size="small"
                @update:model-value="emit('update-field', idx, 'label', $event)"
              />
            </td>
            <td data-label="限制做单量">
              <el-input-number
                :model-value="limitNumber(opt.limit)"
                :min="0"
                :precision="0"
                :step="1"
                controls-position="right"
                placeholder="不限量"
                size="small"
                style="width: 100%;"
                @update:model-value="value => emit('update-field', idx, 'limit', value === undefined || value === null ? '' : String(value))"
              />
            </td>
            <td data-label="复合码">
              <el-switch
                :model-value="opt.compoundCode === true"
                size="small"
                @update:model-value="emit('update-field', idx, 'compoundCode', $event === true)"
              />
            </td>
            <td data-label="提交后跳转">
              <div class="redirect-input-wrap">
                <el-input
                  :model-value="opt.redirectUrl"
                  placeholder="输入跳转链接（不填则不跳转）"
                  size="small"
                  @update:model-value="emit('update-field', idx, 'redirectUrl', $event)"
                />
                <el-upload
                  :show-file-list="false"
                  :auto-upload="false"
                  accept="image/*"
                  @change="(file: UploadFile) => emit('qr-upload', file, idx)"
                >
                  <el-button
                    type="primary"
                    text
                    size="small"
                    :loading="opt._qrLoading"
                    title="上传二维码识别链接"
                  >
                    <el-icon><PictureFilled /></el-icon>
                  </el-button>
                </el-upload>
              </div>
            </td>
            <td>
              <div class="option-actions">
                <el-button
                  type="primary"
                  text
                  size="small"
                  @click="emit('copy', idx)"
                >
                  复制
                </el-button>
                <el-button
                  type="danger"
                  text
                  size="small"
                  @click="emit('remove', idx)"
                >
                  删除
                </el-button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 添加一行 -->
    <div
      class="add-option-area"
      @click="emit('add')"
    >
      <el-icon><Plus /></el-icon>
      <span>添加一行数据</span>
    </div>

    <!-- 批量添加弹窗：上传海报自动识别二维码链接与券商名称 -->
    <PosterBatchAddDialog
      v-model="batchDialogVisible"
      @add-rows="rows => emit('batch-add', rows)"
    />
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { ElMessageBox, type UploadFile } from 'element-plus'
import { Plus, PictureFilled } from '@element-plus/icons-vue'
import PosterBatchAddDialog from './PosterBatchAddDialog.vue'
import type { BatchOptionRow, ProductOptionItem } from '../composables/useProductEdit'
import { isPublisherProductActionHidden } from '../../../composables/publisherSession'

/**
 * 团队放单按钮级收口：海报批量识别（AI 批量添加）不在团队放单可用范围内，
 * 直接不渲染入口；服务端能力与权限不放宽。
 */
const hidePosterBatchAdd = isPublisherProductActionHidden('poster-batch-add')

const props = defineProps<{
  options: ProductOptionItem[]
}>()

const emit = defineEmits<{
  add: []
  copy: [idx: number]
  remove: [idx: number]
  clear: []
  'batch-add': [rows: BatchOptionRow[]]
  'update-field': [idx: number, field: 'label' | 'limit' | 'redirectUrl' | 'compoundCode', value: string | boolean]
  'qr-upload': [file: UploadFile, idx: number]
}>()

// 批量添加弹窗
const batchDialogVisible = ref(false)

/** 历史自由文本（如「限量100」）按未配置处理，避免数字输入框显示 NaN */
const limitNumber = (value: string): number | undefined => {
  const num = Number(value)
  return value !== '' && Number.isFinite(num) && num >= 0 ? num : undefined
}

// 清空所有选项
const confirmClear = () => {
  if (props.options.length === 0) return
  ElMessageBox.confirm('确定清空所有选项？', '提示', { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' })
    .then(() => emit('clear'))
    .catch(() => {})
}

// 批量添加：打开海报上传识别弹窗（上传多张海报自动生成选项行）
const openBatchAdd = () => {
  batchDialogVisible.value = true
}
</script>

<style lang="scss" scoped>
// 单选框组配置
.option-group-config {
  width: 100%;

  .option-group-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 12px;
  }

  .option-table-wrapper {
    border: 1px solid #ebeef5;
    border-radius: 4px;
    overflow: hidden;
    margin-bottom: 12px;
  }

  .option-table {
    width: 100%;
    border-collapse: collapse;

    // 窄屏保持原列宽，宽屏在下方断点内加宽
    .col-label {
      width: 160px;
    }

    .col-limit {
      width: 120px;
    }

    .col-compound {
      width: 80px;
    }

    .col-actions {
      width: 100px;
    }

    th {
      background: #f5f7fa;
      padding: 8px 12px;
      font-size: 13px;
      font-weight: 500;
      color: #606266;
      text-align: left;
      border-bottom: 1px solid #ebeef5;
    }

    td {
      padding: 6px 12px;
      border-bottom: 1px solid #f0f2f5;

      .option-actions {
        display: flex;
        gap: 4px;
      }
    }

    tbody tr:last-child td {
      border-bottom: none;
    }
  }

  .add-option-area {
    border: 1px dashed #dcdfe6;
    border-radius: 4px;
    padding: 10px;
    text-align: center;
    color: #909399;
    cursor: pointer;
    transition: all 0.3s;
    font-size: 13px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;

    &:hover {
      border-color: #409eff;
      color: #409eff;
    }
  }

  .redirect-input-wrap {
    display: flex;
    align-items: center;
    gap: 4px;

    .el-input {
      flex: 1;
    }
  }
}

// 宽屏：选项列加宽，保证稍长的选项文本完整可见
@media (min-width: 1200px) {
  .option-group-config {
    .option-table {
      table-layout: fixed;

      .col-label {
        width: 260px;
      }

      .col-limit {
        width: 140px;
      }

      .col-actions {
        width: 110px;
      }
    }
  }
}

// 手机：表格转为竖向卡片，避免四列横向溢出
@media (max-width: 768px) {
  .option-group-config {
    .option-group-header {
      flex-wrap: wrap;
      gap: 8px;

      > div {
        display: flex;
        gap: 8px;
      }
    }

    .option-table-wrapper {
      border: none;
      border-radius: 0;
      overflow: visible;
    }

    .option-table,
    .option-table tbody,
    .option-table tr,
    .option-table td {
      display: block;
      width: 100%;
    }

    .option-table thead {
      display: none;
    }

    .option-table tr {
      margin-bottom: 10px;
      padding: 10px 12px;
      border: 1px solid #ebeef5;
      border-radius: 8px;
    }

    .option-table td {
      padding: 4px 0;
      border-bottom: none;

      &[data-label]::before {
        content: attr(data-label);
        display: block;
        margin-bottom: 4px;
        font-size: 12px;
        color: #909399;
      }
    }

    .option-actions .el-button {
      flex: 1;
    }
  }
}
</style>
