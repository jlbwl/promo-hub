<template>
  <el-dialog
    v-model="visible"
    title="AI 一键审单"
    width="1120px"
    top="4vh"
    :close-on-click-modal="false"
    class="ai-audit-dialog"
    @closed="handleClosed"
  >
    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="识别结果只是预览，确认后才批量通过审核"
      description="截图会落到私有目录留痕；识别置信度低的字段、多条命中、字段冲突都会显式标出，不会自动审核。"
    />

    <el-tabs
      v-model="sourceTab"
      class="source-tabs"
    >
      <el-tab-pane
        label="上传截图识别"
        name="image"
      >
        <div class="upload-row">
          <el-upload
            :auto-upload="false"
            :show-file-list="false"
            accept="image/*"
            multiple
            :disabled="analyzing || committing"
            :on-change="handleFileChange"
          >
            <el-button
              type="primary"
              :icon="UploadFilled"
              :disabled="analyzing || committing"
            >
              选择截图
            </el-button>
          </el-upload>
          <span class="upload-hint">支持 1-5 张 JPG / PNG，单张 ≤ 8MB；多页截图可一起上传，续页自动沿用首页表头</span>
          <el-select
            v-if="files.length > 1"
            :model-value="headerImageIndex === null ? 'auto' : String(headerImageIndex)"
            class="header-source-select"
            size="small"
            :disabled="analyzing || committing"
            @update:model-value="handleHeaderSourceChange"
          >
            <el-option
              label="表头来源：自动（第一张带表头的图）"
              value="auto"
            />
            <el-option
              v-for="(file, index) in files"
              :key="`header-${index}`"
              :label="`表头来源：第 ${index + 1} 张（${file.name}）`"
              :value="String(index)"
            />
          </el-select>
          <el-button
            type="primary"
            plain
            :loading="analyzing"
            :disabled="files.length === 0 || committing"
            @click="handleAnalyze"
          >
            {{ analyzing ? '识别中…' : '开始识别' }}
          </el-button>
          <el-button
            v-if="files.length > 0"
            :disabled="analyzing || committing"
            @click="clearFiles"
          >
            清空
          </el-button>
        </div>

        <div
          v-if="files.length > 0"
          class="file-tags"
        >
          <el-tag
            v-for="(file, index) in files"
            :key="`${file.name}-${index}`"
            closable
            type="info"
            class="file-tag"
            @close="removeFile(index)"
          >
            {{ file.name }}
          </el-tag>
        </div>
      </el-tab-pane>

      <el-tab-pane
        label="粘贴 / 导入表格（不经过 OCR）"
        name="import"
      >
        <div class="import-row">
          <el-input
            v-model="importText"
            type="textarea"
            :rows="5"
            resize="vertical"
            :disabled="analyzing || committing"
            placeholder="从 Excel/表格里直接复制粘贴（制表符分隔），或粘贴 Markdown 表格（| 证券名称 | 姓名 | … |）；也可以选择右侧的 CSV 文件"
          />
          <div class="import-actions">
            <el-upload
              :auto-upload="false"
              :show-file-list="false"
              accept=".csv,.tsv,.txt,text/csv,text/plain"
              :disabled="analyzing || committing"
              :on-change="handleImportFileChange"
            >
              <el-button :disabled="analyzing || committing">
                选择 CSV / TXT
              </el-button>
            </el-upload>
            <el-tag
              v-if="importFileName"
              closable
              type="success"
              @close="clearImportFile"
            >
              {{ importFileName }}
            </el-tag>
            <el-button
              type="primary"
              plain
              :loading="analyzing"
              :disabled="!importText.trim() || committing"
              @click="handleImport"
            >
              {{ analyzing ? '解析中…' : '解析并匹配' }}
            </el-button>
          </div>
          <span class="upload-hint">
            表头按中文列名识别（证券名称/姓名/号码/卡号·营业部/数据反馈/日期）；没有表头时按值的形状推断列并提示。
          </span>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-alert
      v-for="(warning, index) in batchWarnings"
      :key="`warn-${index}`"
      :title="warning"
      type="warning"
      :closable="false"
      show-icon
      class="batch-warning"
    />

    <!-- 匹配池被上限截断时必须显著提示：否则历史订单会被误当成「库里没有」 -->
    <el-alert
      v-if="preview?.poolTruncated"
      type="error"
      :closable="false"
      show-icon
      class="pool-warning"
      title="匹配范围受限：只匹配了最近一段时间的佣金记录"
      :description="poolNotice"
    />

    <template v-if="preview">
      <div class="summary-row">
        <span class="summary-title">识别 {{ preview.summary.total }} 行</span>
        <el-tag
          v-for="item in summaryTags"
          :key="item.status"
          :type="item.type"
          effect="light"
        >
          {{ item.label }} {{ item.count }}
        </el-tag>
        <span class="summary-tip">默认只勾选「唯一命中」；其余需人工核对后再勾选</span>
      </div>

      <el-table
        :data="rows"
        size="small"
        border
        max-height="440"
        class="audit-table"
        :row-class-name="rowClassName"
      >
        <el-table-column
          label="审"
          width="54"
          align="center"
        >
          <template #default="{ row }">
            <el-checkbox
              :model-value="Boolean(selected[row.rowKey])"
              :disabled="!canSelect(row) || committing"
              @change="(value: string | number | boolean) => toggleRow(row, Boolean(value))"
            />
          </template>
        </el-table-column>
        <el-table-column
          label="截图行"
          width="76"
        >
          <template #default="{ row }">
            <span>{{ row.imageIndex + 1 }}-{{ row.seqNo || row.rowIndex + 1 }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="来源"
          width="72"
        >
          <template #default="{ row }">
            <el-tag
              size="small"
              :type="row.source === 'image' ? 'info' : 'success'"
              effect="plain"
            >
              {{ sourceLabel(row.source) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          label="券商名称"
          width="124"
        >
          <template #default="{ row }">
            {{ row.brokerKey || row.brokerName || '--' }}
          </template>
        </el-table-column>
        <el-table-column
          label="客户名称"
          width="110"
        >
          <template #default="{ row }">
            {{ row.customerName || '--' }}
            <el-tooltip
              v-if="row.recoveredFields?.includes('客户名称')"
              :content="row.warnings?.filter((item: string) => item.includes('客户名称')).join('；') || '客户名称由相邻列还原，请核对截图原文'"
              placement="top"
            >
              <el-tag
                size="small"
                type="warning"
                effect="plain"
              >
                还原
              </el-tag>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column
          label="银行卡号"
          width="176"
        >
          <template #default="{ row }">
            {{ row.bankCardNo || '--' }}
          </template>
        </el-table-column>
        <el-table-column
          label="保证金账号"
          width="166"
        >
          <template #default="{ row }">
            {{ row.marginAccount || '--' }}
          </template>
        </el-table-column>
        <el-table-column
          label="开户日期"
          width="100"
        >
          <template #default="{ row }">
            {{ row.openDate || '--' }}
          </template>
        </el-table-column>
        <el-table-column
          label="匹配结果"
          width="108"
        >
          <template #default="{ row }">
            <el-tag
              :type="auditStatusType(row.status)"
              effect="light"
            >
              {{ auditStatusLabel(row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          label="佣金记录"
          min-width="240"
        >
          <template #default="{ row }">
            <el-select
              v-if="row.candidates.length > 1 && canSelect(row) && !committing"
              :model-value="effectiveOrderId(row)"
              placeholder="选择要审核的记录"
              size="small"
              class="candidate-select"
              @update:model-value="(value: string) => pickOrder(row, value)"
            >
              <el-option
                v-for="candidate in row.candidates"
                :key="candidate.orderId"
                :value="candidate.orderId"
                :label="candidateLabel(candidate)"
              />
            </el-select>
            <span v-else-if="resolvedCandidate(row)">
              {{ candidateLabel(resolvedCandidate(row)!) }}
            </span>
            <span
              v-else
              class="muted"
            >--</span>
          </template>
        </el-table-column>
        <el-table-column
          label="命中字段 / 原因"
          min-width="280"
        >
          <template #default="{ row }">
            <div class="reason-cell">
              <div
                v-if="row.matchedFields.length > 0"
                class="matched-fields"
              >
                命中：{{ row.matchedFields.join(' + ') }}
              </div>
              <div class="reason-text">
                {{ row.reason }}
              </div>
              <div
                v-if="row.lowConfidenceFields.length > 0"
                class="low-confidence"
              >
                低置信字段：{{ row.lowConfidenceFields.join('、') }}
              </div>
              <div
                v-if="row.structureIssue"
                class="structure-issue"
              >
                {{ row.structureIssue }}
              </div>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </template>

    <div
      v-if="results"
      class="result-block"
    >
      <div class="result-title">
        本次执行结果：成功 {{ results.summary.success }} 条，失败 {{ results.summary.failed }} 条
      </div>
      <ul class="result-list">
        <li
          v-for="item in results.results"
          :key="`${item.rowKey}-${item.orderId}`"
          :class="item.ok ? 'is-ok' : 'is-fail'"
        >
          {{ item.ok ? (item.action === 'reject' ? '驳回' : '通过') : '未执行' }} · {{ item.orderId }} · {{ item.message }}
        </li>
      </ul>
    </div>

    <template #footer>
      <el-button @click="visible = false">
        关闭
      </el-button>
      <el-button
        v-if="preview"
        type="success"
        :loading="committing"
        :disabled="selectedPayload.length === 0 || analyzing"
        @click="handleCommit"
      >
        确认执行已勾选的 {{ selectedPayload.length }} 条（通过 {{ selectedApproveCount }} / 驳回 {{ selectedRejectCount }}）
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
/**
 * 佣金管理页「AI 一键审单」弹窗
 *
 * 主流程：上传截图 → 识别 + 匹配预览（逐条展示识别明细、命中的字段、匹配到的佣金记录、
 * 原因与低置信字段）→ 操作者勾选 → 二次确认 → 批量通过审核。
 * 识别结果不清空、不改资金状态；提交成功后预览失效，需要重新识别。
 */
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { UploadFilled } from '@element-plus/icons-vue'
import {
  auditStatusLabel,
  auditStatusType,
  useCommissionAiAudit,
  type AiAuditCandidate,
  type AiAuditRow,
} from '../composables/useCommissionAiAudit'

const emit = defineEmits<{ (e: 'approved'): void }>()

const visible = ref(false)
/** 录入通道：截图识别 / 粘贴导入（不经过 OCR） */
const sourceTab = ref<'image' | 'import'>('image')
const {
  files,
  analyzing,
  committing,
  importText,
  importFileName,
  headerImageIndex,
  preview,
  results,
  selected,
  rows,
  selectedRows,
  selectedPayload,
  effectiveOrderId,
  canSelect,
  addFiles,
  removeFile,
  clearFiles,
  analyze,
  runImport,
  toggleRow,
  pickOrder,
  commit,
  reset,
} = useCommissionAiAudit()

const batchWarnings = computed(() => preview.value?.warnings ?? [])

/** 匹配池截断的具体说明：池上限、总量、池外补查结果，避免把「未命中」误读成「库里没有」 */
const poolNotice = computed(() => {
  const pool = preview.value?.pool
  if (!preview.value?.poolTruncated || !pool) return ''
  const outside = Math.max(0, pool.total - pool.limit)
  const parts = [
    `本渠道名下共 ${pool.total} 条佣金记录，本次只把最近 ${pool.limit} 条放进匹配池，更早的 ${outside} 条默认不参与匹配。`,
    pool.supplemented > 0
      ? `已按截图关键字段（姓名/手机号/卡号可见段/券商）从池外补查 ${pool.supplemented} 条，补到的记录同样按原有匹配规则判定。`
      : '已按截图关键字段尝试补查池外订单，但没有补到对应记录。',
    pool.supplementTruncated ? '池外补查结果已触顶，可能仍有订单未参与匹配。' : '',
    '「未命中」不代表库里一定没有这条记录，请到佣金列表中人工核对。',
  ]
  return parts.filter(Boolean).join('')
})

const summaryTags = computed(() => {
  const summary = preview.value?.summary
  if (!summary) return []
  return [
    { status: 'matched', label: '唯一命中', count: summary.matched, type: 'success' as const },
    { status: 'reject', label: '待驳回', count: summary.reject, type: 'warning' as const },
    { status: 'suggested', label: '待确认', count: summary.suggested, type: 'warning' as const },
    { status: 'ambiguous', label: '多条命中', count: summary.ambiguous, type: 'warning' as const },
    { status: 'conflict', label: '字段冲突', count: summary.conflict, type: 'danger' as const },
    { status: 'notFound', label: '未命中', count: summary.notFound, type: 'info' as const },
    { status: 'alreadyReviewed', label: '已审核', count: summary.alreadyReviewed, type: 'info' as const },
    { status: 'duplicate', label: '重复数据', count: summary.duplicate, type: 'danger' as const },
  ].filter((item) => item.count > 0)
})

const candidateLabel = (candidate: AiAuditCandidate): string =>
  `${candidate.optionLabel || candidate.productName} · ${candidate.userName || '未知客户'} · ¥${Number(candidate.amount || 0).toFixed(2)} · ${candidate.createdAt.slice(0, 10)}`

/** 当前行已确定的佣金记录（优先人工指定） */
const resolvedCandidate = (row: AiAuditRow): AiAuditCandidate | null => {
  const orderId = effectiveOrderId(row)
  if (!orderId) return null
  return row.candidates.find((candidate) => candidate.orderId === orderId) ?? null
}

/** 行底色：冲突/重复标红，待人工/待驳回标黄 */
const rowClassName = ({ row }: { row: AiAuditRow }): string => {
  if (row.status === 'conflict' || row.status === 'duplicate') return 'row-danger'
  if (row.status === 'ambiguous' || row.status === 'suggested' || row.status === 'reject') return 'row-warning'
  return ''
}

/** 已勾选行里「通过 / 驳回」的条数（确认弹窗与按钮文案用） */
const selectedApproveCount = computed(
  () => selectedRows.value.filter((row) => row.status !== 'reject').length
)
const selectedRejectCount = computed(
  () => selectedRows.value.filter((row) => row.status === 'reject').length
)

const handleFileChange = (uploadFile: { raw?: File }): void => {
  if (uploadFile.raw) addFiles([uploadFile.raw])
}

/** 表头来源切换：auto → null（服务端自动判定第一张带表头的图） */
const handleHeaderSourceChange = (value: string | number): void => {
  headerImageIndex.value = value === 'auto' ? null : Number(value)
}

const handleAnalyze = async (): Promise<void> => {
  await analyze()
}

/** 数据来源标签：截图 / 粘贴 / CSV 导入 */
const sourceLabel = (source?: 'image' | 'paste' | 'csv'): string => {
  if (source === 'paste') return '粘贴'
  if (source === 'csv') return 'CSV'
  return '截图'
}

const handleImport = async (): Promise<void> => {
  await runImport()
}

/** 选择 CSV/TXT：直接读文本放进输入框，由服务端统一解析 */
const handleImportFileChange = (uploadFile: { raw?: File }): void => {
  const file = uploadFile.raw
  if (!file) return
  if (file.size > 2 * 1024 * 1024) {
    ElMessage.warning('文件过大，请拆分后再导入（单次 ≤ 2MB）')
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    importText.value = String(reader.result ?? '')
    importFileName.value = file.name
  }
  reader.onerror = () => ElMessage.error('文件读取失败，请改用粘贴')
  reader.readAsText(file, 'utf-8')
}

const clearImportFile = (): void => {
  importFileName.value = ''
}

const handleCommit = async (): Promise<void> => {
  const count = selectedPayload.value.length
  if (count === 0) return
  const approve = selectedApproveCount.value
  const reject = selectedRejectCount.value
  const parts = [
    approve > 0 ? `审核通过 ${approve} 条` : '',
    reject > 0 ? `驳回 ${reject} 条（原因：无数据，会回补库存）` : '',
  ].filter(Boolean)
  try {
    await ElMessageBox.confirm(
      `确认执行：${parts.join('、')}？执行后可在结算管理中查看结果。`,
      '确认执行',
      { confirmButtonText: '确认执行', cancelButtonText: '再看看', type: 'warning' }
    )
  } catch {
    return
  }
  const result = await commit()
  if (result && result.summary.success > 0) emit('approved')
}

const handleClosed = (): void => {
  // 关闭不清空识别结果：再次打开可以继续看；点「清空」或提交成功后才会重置
  if (files.value.length === 0 && !preview.value) reset()
}

const open = (): void => {
  visible.value = true
}

defineExpose({ open })
</script>

<style lang="scss" scoped>
.source-tabs {
  margin-top: 8px;
}

.import-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.import-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.upload-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 12px;
}

.upload-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.file-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}

.file-tag {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.batch-warning {
  margin-top: 10px;
}

.pool-warning {
  margin-top: 10px;
  border-width: 2px;
}

.summary-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 14px 0 10px;
}

.summary-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.summary-tip {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.audit-table {
  width: 100%;
}

.candidate-select {
  width: 100%;
}

.reason-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.4;
}

.matched-fields {
  font-size: 12px;
  color: var(--el-color-success);
}

.reason-text {
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.low-confidence {
  font-size: 12px;
  color: var(--el-color-warning);
}

.structure-issue {
  font-size: 12px;
  color: var(--el-color-danger);
}

.header-source-select {
  min-width: 240px;
}

.muted {
  color: var(--el-text-color-placeholder);
}

.result-block {
  margin-top: 14px;
}

.result-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 6px;
}

.result-list {
  max-height: 160px;
  overflow: auto;
  padding-left: 18px;
  margin: 0;
  font-size: 12px;
  line-height: 1.6;

  .is-ok {
    color: var(--el-color-success);
  }

  .is-fail {
    color: var(--el-color-danger);
  }
}

:deep(.row-danger) {
  background-color: var(--el-color-danger-light-9);
}

:deep(.row-warning) {
  background-color: var(--el-color-warning-light-9);
}

@media (max-width: 768px) {
  :deep(.el-dialog) {
    width: 96% !important;
    margin-top: 2vh !important;
  }

  .summary-tip {
    display: none;
  }
}
</style>
