<template>
  <div class="ai-workbench">
    <el-card shadow="hover">
      <template #header>
        <div class="card-header">
          <span>AI 工作台</span>
          <span class="card-subtitle">价格表截图 + 资料文件 → 批量新建/改价/换资料/停单</span>
        </div>
      </template>

      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="识别结果仅生成预览，提交后才会写库"
        description="新建产品一律为草稿；已上架产品的变更需二次确认；价格变动超过 50% 的行会红色高亮。订单编号必须同时出现在价格表与文件名中才会自动执行，其余转人工。"
      />

      <div class="upload-grid">
        <div class="upload-block">
          <div class="upload-label">
            价格表
            <span class="upload-hint">截图识别，或直接粘贴/上传文本（更准）</span>
          </div>
          <el-tabs
            v-model="sheetMode"
            class="sheet-tabs"
          >
            <el-tab-pane
              label="上传截图"
              name="image"
            >
              <el-upload
                class="uploader"
                drag
                :auto-upload="false"
                :show-file-list="false"
                accept="image/*"
                :disabled="analyzing"
                :on-change="handleSheetChange"
              >
                <img
                  v-if="sheetPreviewUrl"
                  :src="sheetPreviewUrl"
                  class="sheet-preview"
                  alt="价格表截图"
                >
                <template v-else>
                  <el-icon class="upload-icon">
                    <UploadFilled />
                  </el-icon>
                  <div class="upload-text">
                    拖拽或点击上传价格表截图
                  </div>
                  <div class="upload-tip">
                    请勿上传 markdown 文本的二次截图，识别率极低
                  </div>
                </template>
              </el-upload>
            </el-tab-pane>
            <el-tab-pane
              label="粘贴文本"
              name="text"
            >
              <el-input
                v-model="sheetText"
                type="textarea"
                :rows="8"
                :disabled="analyzing"
                placeholder="粘贴价格表文本，支持 markdown 表格 / TSV / CSV，例如：&#10;| 项目名称 | 单价 | 交单格式 | 备注 |&#10;| --- | --- | --- | --- |&#10;| 华兴二类户入金 | 16 | 按文件交单 | 出数据结算 |"
              />
              <div class="sheet-text-actions">
                <el-upload
                  :auto-upload="false"
                  :show-file-list="false"
                  accept=".md,.markdown,.txt,.csv,.tsv"
                  :disabled="analyzing"
                  :on-change="handleSheetTextFile"
                >
                  <el-button
                    size="small"
                    :disabled="analyzing"
                  >
                    上传 .md / .txt / .csv
                  </el-button>
                </el-upload>
                <el-button
                  v-if="sheetText"
                  size="small"
                  link
                  @click="sheetText = ''"
                >
                  清空
                </el-button>
                <span class="sheet-text-count">{{ sheetText.length }} 字符</span>
              </div>
            </el-tab-pane>
          </el-tabs>
        </div>

        <div class="upload-block">
          <div class="upload-label">
            资料文件（.docx / .doc，可多选）
            <el-button
              v-if="docFiles.length > 0"
              link
              type="primary"
              @click="clearDocs"
            >
              清空
            </el-button>
          </div>
          <el-upload
            class="uploader"
            drag
            multiple
            :auto-upload="false"
            :show-file-list="false"
            accept=".docx,.doc"
            :disabled="analyzing"
            :on-change="handleDocsChange"
          >
            <el-icon class="upload-icon">
              <DocumentAdd />
            </el-icon>
            <div class="upload-text">
              拖拽或点击上传资料文件
            </div>
          </el-upload>
          <div
            v-if="docFiles.length > 0"
            class="doc-list"
          >
            <el-tag
              v-for="(file, index) in docFiles"
              :key="`${file.name}-${index}`"
              closable
              type="info"
              class="doc-tag"
              @close="removeDoc(index)"
            >
              {{ file.name }}
            </el-tag>
          </div>
        </div>
      </div>

      <div class="action-row">
        <el-select
          v-model="categoryId"
          class="category-select"
          placeholder="默认分类（新建产品使用）"
          clearable
          :loading="categoriesLoading"
        >
          <el-option
            v-for="category in categories"
            :key="category.id"
            :label="category.name"
            :value="category.id"
          />
        </el-select>
        <el-button
          type="primary"
          :loading="analyzing"
          :disabled="analyzing || (sheetMode === 'text' ? !sheetText.trim() : !priceSheetFile) || docFiles.length === 0"
          @click="handleAnalyze"
        >
          开始识别
        </el-button>
        <el-button
          v-if="preview"
          :disabled="analyzing"
          @click="reset"
        >
          清空预览
        </el-button>
      </div>

      <div
        v-if="analyzing"
        class="progress-row"
      >
        <el-progress
          :percentage="progress"
          :stroke-width="10"
        />
        <span class="progress-text">{{ progressText || '识别中…' }}</span>
      </div>
    </el-card>

    <el-card
      v-if="preview"
      shadow="hover"
      class="preview-card"
    >
      <template #header>
        <div class="card-header">
          <span>识别预览</span>
          <div class="summary-tags">
            <el-tag type="success">
              新建 {{ preview.summary.create }}
            </el-tag>
            <el-tag type="primary">
              变更 {{ preview.summary.update }}
            </el-tag>
            <el-tag type="warning">
              停单 {{ preview.summary.offline }}
            </el-tag>
            <el-tag type="info">
              跳过 {{ preview.summary.skip }}
            </el-tag>
            <el-tag type="danger">
              人工 {{ preview.summary.manual }}
            </el-tag>
          </div>
        </div>
      </template>

      <div class="sheet-meta">
        <el-tag
          size="small"
          :type="preview.sheet.source === 'text' ? 'success' : preview.sheet.source === 'client' ? 'info' : 'success'"
        >
          价格表：{{ preview.sheet.source === 'text' ? '文本直入' : preview.sheet.source === 'client' ? '本地识别' : preview.sheet.source === 'aliyun' ? '云端识别' : '未识别' }}
        </el-tag>
        <el-tag
          v-if="preview.sheet.format === 'positional' || preview.sheet.format === 'tagged'"
          size="small"
          type="info"
        >
          无编号版式：按「券商-户类型-卡种-限定语」匹配
        </el-tag>
        <span class="meta-text">
          数据行 {{ preview.sheet.rowCount }} · 备注 {{ preview.sheet.noteCount }}
          <template v-if="preview.sheet.dateHint">· 日期 {{ preview.sheet.dateHint }}</template>
        </span>
        <el-tag
          v-if="preview.priceDeduction > 0"
          size="small"
          type="warning"
        >
          价格表单价为渠道价，入库与用户端按渠道价扣减 {{ preview.priceDeduction }} 元
        </el-tag>
      </div>

      <el-alert
        v-if="preview.warnings.length > 0"
        type="warning"
        :closable="false"
        class="warn-alert"
      >
        <div
          v-for="(warning, index) in preview.warnings.slice(0, 8)"
          :key="index"
        >
          {{ warning }}
        </div>
        <div v-if="preview.warnings.length > 8">
          … 共 {{ preview.warnings.length }} 条提示
        </div>
      </el-alert>

      <div class="table-toolbar">
        <el-checkbox
          :model-value="selectedItems.length === items.filter(i => i.action !== 'skip' && i.action !== 'manual').length && selectedItems.length > 0"
          @change="toggleAll(Boolean($event))"
        >
          全选可执行行
        </el-checkbox>
        <span class="toolbar-hint">已选 {{ selectedItems.length }} 行，其中可执行 {{ executableCount }} 行</span>
      </div>

      <!-- 移动端：行卡片，避免 7 列 ≈1026px 的表格在窄屏二维滚动 -->
      <div
        v-if="isMobile"
        class="preview-cards"
      >
        <article
          v-for="row in items"
          :key="row.itemKey"
          class="preview-item"
          :class="rowClassName({ row })"
        >
          <div class="pi-head">
            <el-checkbox
              v-model="selected[row.itemKey]"
              :disabled="row.action === 'skip' || row.action === 'manual'"
            />
            <span class="pi-no">{{ row.orderNo || '—' }}</span>
            <el-tag
              size="small"
              :type="actionTagType(row.action)"
            >
              {{ actionLabel(row.action) }}
            </el-tag>
            <el-tag
              v-if="row.republish"
              size="small"
              type="warning"
            >
              重新上架
            </el-tag>
          </div>

          <div
            v-if="row.businessKey"
            class="pi-sub"
          >
            {{ row.businessKey.split('|').filter(Boolean).join('') }}
          </div>

          <div class="pi-title">
            <el-input
              v-if="row.action === 'create' && selected[row.itemKey]"
              v-model="row.title"
              size="small"
            />
            <template v-else>
              {{ row.title }}
            </template>
          </div>

          <div class="pi-sub">
            {{ row.productName }} · {{ row.optionLabel }}
            <template v-if="row.docCount && row.docCount > 1">
              · 共 {{ row.docCount }} 份资料
            </template>
          </div>
          <div class="pi-sub">
            分类：{{ row.categoryName || '—' }}
            <template v-if="row.categoryReason">
              · {{ row.categoryReason }}
            </template>
          </div>
          <div
            v-if="row.status"
            class="pi-sub"
          >
            状态：{{ statusLabel(row.status) }}
          </div>

          <div class="pi-price">
            <el-input-number
              v-if="row.action !== 'skip' && row.action !== 'manual' && row.action !== 'offline'"
              v-model="row.price"
              size="small"
              :min="0"
              :max="10000"
              :precision="2"
              :step="1"
              class="price-input"
            />
            <span
              v-else
              class="pi-price-text"
            >{{ row.price ?? '—' }}</span>
          </div>
          <div
            v-if="row.sheetPrice !== null"
            class="pi-sub"
          >
            原始 {{ row.sheetPrice }}
            <template v-if="preview.priceDeduction > 0">
              · 扣减 {{ preview.priceDeduction }}
            </template>
          </div>
          <div
            v-if="row.libraryPrice !== null"
            class="pi-sub"
          >
            库内 {{ row.libraryPrice }}
            <span v-if="row.priceChangePercent !== null">
              （{{ row.priceChangePercent > 0 ? '+' : '' }}{{ row.priceChangePercent.toFixed(1) }}%）
            </span>
          </div>

          <p
            v-if="row.reasons.length > 0 && !isRowExpanded(row.itemKey)"
            class="pi-reason"
          >
            {{ row.reasons[0] }}
          </p>

          <button
            type="button"
            class="pi-toggle"
            @click="toggleRowExpanded(row.itemKey)"
          >
            {{ isRowExpanded(row.itemKey) ? '收起说明' : '展开说明' }}
          </button>

          <div
            v-if="isRowExpanded(row.itemKey)"
            class="pi-detail"
          >
            <AiPreviewRowDetail
              :row="row"
              @assign="assignRow"
            />
          </div>
        </article>
      </div>

      <el-table
        v-else
        :data="items"
        size="small"
        class="preview-table"
        :row-class-name="rowClassName"
      >
        <el-table-column
          width="46"
          align="center"
        >
          <template #default="{ row }">
            <el-checkbox
              v-model="selected[row.itemKey]"
              :disabled="row.action === 'skip' || row.action === 'manual'"
            />
          </template>
        </el-table-column>
        <el-table-column
          label="编号"
          width="110"
        >
          <template #default="{ row }">
            {{ row.orderNo || '—' }}
            <div
              v-if="row.businessKey"
              class="sub-text"
            >
              {{ row.businessKey.split('|').filter(Boolean).join('') }}
            </div>
          </template>
        </el-table-column>
        <el-table-column
          label="标题"
          min-width="220"
        >
          <template #default="{ row }">
            <el-input
              v-if="row.action === 'create' && selected[row.itemKey]"
              v-model="row.title"
              size="small"
            />
            <div
              v-else
              class="title-text"
            >
              {{ row.title }}
            </div>
            <div class="sub-text">
              {{ row.productName }} · {{ row.optionLabel }}
              <template v-if="row.docCount && row.docCount > 1">
                · 共 {{ row.docCount }} 份资料
              </template>
            </div>
          </template>
        </el-table-column>
        <el-table-column
          label="分类"
          width="150"
        >
          <template #default="{ row }">
            <div class="title-text">
              {{ row.categoryName || '—' }}
            </div>
            <div
              class="sub-text"
              :title="row.categoryReason"
            >
              {{ row.categoryReason }}
            </div>
          </template>
        </el-table-column>
        <el-table-column
          label="扣减后单价"
          width="150"
        >
          <template #default="{ row }">
            <el-input-number
              v-if="row.action !== 'skip' && row.action !== 'manual' && row.action !== 'offline'"
              v-model="row.price"
              size="small"
              :min="0"
              :max="10000"
              :precision="2"
              :step="1"
              controls-position="right"
              class="price-input"
            />
            <span v-else>{{ row.price ?? '—' }}</span>
            <div
              v-if="row.sheetPrice !== null"
              class="sub-text"
            >
              原始 {{ row.sheetPrice }}
              <template v-if="preview.priceDeduction > 0">
                · 扣减 {{ preview.priceDeduction }}
              </template>
            </div>
            <div
              v-if="row.libraryPrice !== null"
              class="sub-text"
            >
              库内 {{ row.libraryPrice }}
              <span v-if="row.priceChangePercent !== null">
                （{{ row.priceChangePercent > 0 ? '+' : '' }}{{ row.priceChangePercent.toFixed(1) }}%）
              </span>
            </div>
          </template>
        </el-table-column>
        <el-table-column
          label="动作"
          width="110"
        >
          <template #default="{ row }">
            <el-tag
              size="small"
              :type="actionTagType(row.action)"
            >
              {{ actionLabel(row.action) }}
            </el-tag>
            <el-tag
              v-if="row.republish"
              size="small"
              type="warning"
              class="republish-tag"
            >
              重新上架
            </el-tag>
            <div
              v-if="row.status"
              class="sub-text"
            >
              {{ statusLabel(row.status) }}
            </div>
          </template>
        </el-table-column>
        <el-table-column
          label="说明"
          min-width="240"
        >
          <template #default="{ row }">
            <AiPreviewRowDetail
              :row="row"
              @assign="assignRow"
            />
          </template>
        </el-table-column>
      </el-table>

      <div
        v-if="preview.unmatchedSheetRows.length > 0"
        class="unmatched"
      >
        <div class="unmatched-title">
          价格表中未匹配到资料文件的订单（{{ preview.unmatchedSheetRows.length }}）
        </div>
        <div class="unmatched-list">
          <el-tag
            v-for="row in preview.unmatchedSheetRows"
            :key="row.orderNo || row.businessKey || row.productName"
            type="info"
            size="small"
          >
            {{ row.orderNo || row.businessKey }} {{ row.productName }}（{{ row.price ?? '价格未知' }}）
          </el-tag>
        </div>
      </div>

      <div class="commit-row">
        <el-alert
          v-if="needsPublishedConfirm || hasDangerPrice"
          type="error"
          :closable="false"
          class="commit-hint"
          :title="confirmHint"
        />
        <el-button
          v-if="!isMobile"
          type="primary"
          :loading="committing"
          :disabled="committing || executableCount === 0"
          @click="handleCommit"
        >
          提交执行（{{ executableCount }} 行）
        </el-button>
      </div>
    </el-card>

    <el-card
      v-if="results"
      shadow="hover"
      class="result-card"
    >
      <template #header>
        <div class="card-header">
          <span>提交结果</span>
          <span class="card-subtitle">
            成功 {{ results.summary.success }} · 跳过 {{ results.summary.skipped }} ·
            失败 {{ results.summary.failed }} · 人工 {{ results.summary.manual }}
            <template v-if="results.deduction.count > 0">
              · 已对 {{ results.deduction.count }} 个产品统一扣减 {{ results.deduction.amount }} 元
            </template>
          </span>
        </div>
      </template>
      <!-- 移动端：结果卡片，4 列信息纵向排列 -->
      <div
        v-if="isMobile"
        class="result-cards"
      >
        <div
          v-for="(row, index) in results.results"
          :key="`${row.itemKey}-${index}`"
          class="result-item"
        >
          <div class="ri-head">
            <span class="ri-no">{{ row.orderNo || '—' }}</span>
            <el-tag
              size="small"
              :type="resultTagType(row.code)"
            >
              {{ row.code }}
            </el-tag>
          </div>
          <div class="ri-sub">
            {{ actionLabel(row.action) }}
          </div>
          <div class="ri-message">
            {{ row.message }}
          </div>
        </div>
      </div>

      <el-table
        v-else
        :data="results.results"
        size="small"
      >
        <el-table-column
          label="编号"
          width="90"
        >
          <template #default="{ row }">
            {{ row.orderNo || '—' }}
          </template>
        </el-table-column>
        <el-table-column
          label="动作"
          width="110"
        >
          <template #default="{ row }">
            {{ actionLabel(row.action) }}
          </template>
        </el-table-column>
        <el-table-column
          label="结果"
          width="200"
        >
          <template #default="{ row }">
            <el-tag
              size="small"
              :type="resultTagType(row.code)"
            >
              {{ row.code }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          label="说明"
          min-width="220"
        >
          <template #default="{ row }">
            {{ row.message }}
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <!-- 移动端：提交入口挂在布局层，滚动任意位置都可见 -->
    <MobileActionBar v-if="isMobile && preview">
      <span class="commit-summary">已选 {{ selectedItems.length }} 行 · 可执行 {{ executableCount }} 行</span>
      <el-button
        type="primary"
        :loading="committing"
        :disabled="committing || executableCount === 0"
        @click="handleCommit"
      >
        提交执行
      </el-button>
    </MobileActionBar>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { UploadFile } from 'element-plus'
import { DocumentAdd, UploadFilled } from '@element-plus/icons-vue'
import { logger } from '@promo/shared/utils/logger'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import MobileActionBar from '@/components/MobileActionBar.vue'
import AiPreviewRowDetail from './AiPreviewRowDetail.vue'
import {
  actionLabel,
  useAiWorkbench,
  type AiAction
} from './useAiWorkbench'

const { isMobile } = useIsMobile()

const {
  priceSheetFile,
  sheetMode,
  sheetText,
  docFiles,
  categoryId,
  categories,
  categoriesLoading,
  analyzing,
  committing,
  progress,
  progressText,
  preview,
  results,
  selected,
  items,
  selectedItems,
  needsPublishedConfirm,
  hasDangerPrice,
  executableCount,
  fetchCategories,
  analyze,
  assignRow,
  toggleAll,
  commit,
  reset
} = useAiWorkbench()

const sheetPreviewUrl = ref('')

// 移动端预览卡片：默认收起「说明」，逐行展开
const expandedKeys = ref<string[]>([])

const isRowExpanded = (key: string): boolean => expandedKeys.value.includes(key)

const toggleRowExpanded = (key: string): void => {
  expandedKeys.value = isRowExpanded(key)
    ? expandedKeys.value.filter((item) => item !== key)
    : [...expandedKeys.value, key]
}

const confirmHint = computed(() => {
  const parts: string[] = []
  if (needsPublishedConfirm.value) parts.push('包含已上架产品的变更')
  if (hasDangerPrice.value) parts.push('包含价格变动超过 50% 的行')
  return `${parts.join('；')}，提交前需二次确认`
})

function revokeSheetPreview(): void {
  if (sheetPreviewUrl.value) {
    URL.revokeObjectURL(sheetPreviewUrl.value)
    sheetPreviewUrl.value = ''
  }
}

const handleSheetChange = (uploadFile: UploadFile): void => {
  const raw = uploadFile.raw
  if (!raw) return
  if (!raw.type.startsWith('image/')) {
    ElMessage.error('价格表请上传图片（JPG / PNG），文本请用「粘贴文本」页签')
    return
  }
  revokeSheetPreview()
  priceSheetFile.value = raw
  sheetPreviewUrl.value = URL.createObjectURL(raw)
  reset()
}

/** 重新识别前先收起上一批展开的说明 */
const handleAnalyze = (): void => {
  expandedKeys.value = []
  analyze()
}

/** 价格表文本文件上限（与后端 200K 字符上限对齐） */
const MAX_SHEET_TEXT_BYTES = 200 * 1024

/**
 * 读取 .md/.txt/.csv：优先 UTF-8，出现替换字符时按 GBK 重解码，并剥掉 BOM。
 * 文本直接进粘贴框，和手动粘贴走同一条解析链路（不经过 OCR）。
 */
const handleSheetTextFile = async (uploadFile: UploadFile): Promise<void> => {
  const raw = uploadFile.raw
  if (!raw) return
  if (raw.size > MAX_SHEET_TEXT_BYTES) {
    ElMessage.error('价格表文本文件过大（上限 200KB）')
    return
  }
  try {
    const buffer = await raw.arrayBuffer()
    let text = new TextDecoder('utf-8').decode(buffer)
    if (text.includes('\uFFFD')) {
      try {
        text = new TextDecoder('gbk').decode(buffer)
      } catch {
        // 浏览器不支持 gbk 时保留 UTF-8 结果
      }
    }
    sheetText.value = text.replace(/^\uFEFF/, '')
    sheetMode.value = 'text'
    ElMessage.success(`已读取价格表文本：${sheetText.value.length} 字符`)
  } catch (error) {
    logger.warn('[AI 工作台] 价格表文本读取失败', error)
    ElMessage.error('价格表文本读取失败，请检查文件编码')
  }
}

const handleDocsChange = (uploadFile: UploadFile): void => {
  const raw = uploadFile.raw
  if (!raw) return
  if (!/\.(docx|doc)$/i.test(raw.name)) {
    ElMessage.error('资料文件仅支持 .docx 或 .doc')
    return
  }
  if (docFiles.value.some((file) => file.name === raw.name && file.size === raw.size)) return
  docFiles.value = [...docFiles.value, raw]
  reset()
}

const removeDoc = (index: number): void => {
  docFiles.value = docFiles.value.filter((_, current) => current !== index)
  reset()
}

const clearDocs = (): void => {
  docFiles.value = []
  reset()
}

const actionTagType = (action: AiAction): 'success' | 'primary' | 'warning' | 'info' | 'danger' => {
  if (action === 'create') return 'success'
  if (action === 'republish') return 'success'
  if (action === 'offline') return 'warning'
  if (action === 'skip') return 'info'
  if (action === 'manual') return 'danger'
  return 'primary'
}

const statusLabel = (status: string): string => {
  if (status === 'draft(new)') return '新建'
  if (status === 'published') return '已上架'
  if (status === 'draft') return '草稿'
  if (status === 'offline') return '已下架'
  if (status === 'admin_offline') return '管理员下架'
  return status
}

const resultTagType = (code: string): 'success' | 'warning' | 'danger' | 'info' => {
  if (code.startsWith('OK_')) return 'success'
  if (code.startsWith('SKIP_')) return 'info'
  if (code.startsWith('MANUAL_')) return 'warning'
  return 'danger'
}

const rowClassName = ({ row }: { row: { action: AiAction; priceChangeLevel: string } }): string => {
  if (row.priceChangeLevel === 'danger') return 'danger-row'
  if (row.action === 'manual') return 'manual-row'
  if (row.action === 'skip') return 'skip-row'
  return ''
}

const handleCommit = async (): Promise<void> => {
  const confirmRequired = needsPublishedConfirm.value || hasDangerPrice.value
  if (confirmRequired) {
    try {
      await ElMessageBox.confirm(confirmHint.value + '。确认提交？', '二次确认', {
        type: 'warning',
        confirmButtonText: '确认提交',
        cancelButtonText: '取消'
      })
    } catch {
      return
    }
  }
  await commit(confirmRequired)
}

onMounted(() => {
  fetchCategories()
})

onUnmounted(() => {
  revokeSheetPreview()
})
</script>

<style scoped>
.ai-workbench {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  font-weight: 600;
}

.card-subtitle {
  font-size: 12px;
  font-weight: 400;
  color: var(--el-text-color-secondary);
}

.upload-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-top: 16px;
}

.upload-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.uploader :deep(.el-upload-dragger) {
  padding: 12px;
  height: 190px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.upload-icon {
  font-size: 34px;
  color: var(--el-text-color-placeholder);
}

.upload-text {
  margin-top: 8px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.upload-tip {
  margin-top: 6px;
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}

.upload-hint {
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}

.sheet-tabs :deep(.el-tabs__header) {
  margin-bottom: 8px;
}

.sheet-text-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.sheet-text-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}

.sheet-preview {
  max-width: 100%;
  max-height: 170px;
  object-fit: contain;
}

.doc-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
  max-height: 96px;
  overflow-y: auto;
}

.doc-tag {
  max-width: 100%;
}

.action-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 16px;
  flex-wrap: wrap;
}

.category-select {
  width: 260px;
}

.progress-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}

.progress-row :deep(.el-progress) {
  flex: 1;
}

.progress-text {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}

.summary-tags {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.sheet-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.meta-text {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.warn-alert {
  margin-bottom: 12px;
}

.table-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

.toolbar-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.preview-table :deep(.danger-row) {
  background-color: #fef0f0;
}

.preview-table :deep(.manual-row) {
  background-color: #fdf6ec;
}

.preview-table :deep(.skip-row) {
  color: var(--el-text-color-secondary);
}

.title-text {
  font-size: 13px;
  word-break: break-all;
}

.price-input {
  width: 110px;
}

.sub-text {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 2px;
  word-break: break-all;
}

.republish-tag {
  margin-left: 4px;
}

.commit-summary {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.unmatched {
  margin-top: 12px;
}

.unmatched-title {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}

.unmatched-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.commit-row {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  margin-top: 16px;
}

.commit-hint {
  width: 100%;
}

@media (max-width: 768px) {
  .upload-grid {
    grid-template-columns: 1fr;
  }

  /* 上传区降低高度，把首屏留给识别结果 */
  .uploader :deep(.el-upload-dragger) {
    height: 140px;
  }

  .sheet-preview {
    max-height: 130px;
  }

  .category-select {
    width: 100%;
  }

  .action-row :deep(.el-button) {
    flex: 1;
  }

  .commit-row {
    align-items: stretch;
  }

  /* ===== 预览行卡片 ===== */
  .preview-cards,
  .result-cards {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .preview-item,
  .result-item {
    padding: 12px;
    background: #fff;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 10px;
  }

  .preview-item.danger-row {
    background: #fef0f0;
  }

  .preview-item.manual-row {
    background: #fdf6ec;
  }

  .preview-item.skip-row {
    color: var(--el-text-color-secondary);
  }

  .pi-head,
  .ri-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .pi-no,
  .ri-no {
    font-size: 14px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .pi-title {
    margin-top: 6px;
    font-size: 15px;
    line-height: 1.4;
    word-break: break-all;
  }

  .pi-sub,
  .ri-sub {
    margin-top: 4px;
    font-size: 12px;
    color: var(--el-text-color-secondary);
    word-break: break-all;
  }

  .pi-price {
    margin-top: 8px;
  }

  .pi-price-text {
    font-size: 15px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  /* 卡片内单价输入：整行宽度 + 44px 触控，加减键在输入框两侧 */
  .pi-price :deep(.el-input-number) {
    width: 100%;
  }

  .pi-price :deep(.el-input__wrapper) {
    min-height: 44px;
  }

  .pi-reason {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow: hidden;
    margin: 8px 0 0;
    font-size: 12px;
    line-height: 1.5;
    color: var(--el-text-color-secondary);
  }

  .pi-toggle {
    width: 100%;
    min-height: 44px;
    margin-top: 4px;
    padding: 0;
    font: inherit;
    font-size: 13px;
    color: var(--el-color-primary);
    cursor: pointer;
    background: none;
    border: none;
    border-top: 1px dashed var(--el-border-color-lighter);
  }

  .pi-detail {
    padding-top: 6px;
  }

  .ri-message {
    margin-top: 4px;
    font-size: 13px;
    line-height: 1.5;
    word-break: break-all;
  }
}
</style>
