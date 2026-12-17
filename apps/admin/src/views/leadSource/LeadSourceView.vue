<template>
  <div class="lead-source">
    <el-card
      shadow="never"
      class="filter-card"
    >
      <div class="filter-row">
        <el-date-picker
          v-model="dateRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          range-separator="至"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          unlink-panels
          clearable
        />
        <el-button-group>
          <el-button @click="setRange(7)">
            近 7 天
          </el-button>
          <el-button @click="setRange(30)">
            近 30 天
          </el-button>
        </el-button-group>
        <el-input
          v-model="channel"
          class="filter-input"
          placeholder="渠道，如 douyin"
          clearable
          @keyup.enter="handleSearch"
        />
        <el-button
          type="primary"
          :loading="loading"
          @click="handleSearch"
        >
          查询
        </el-button>
        <el-button
          :loading="loading"
          @click="loadList"
        >
          刷新
        </el-button>
      </div>
      <div class="hint">
        手机号默认掩码显示；「查看完整号码」需选择理由并二次确认，服务端解密后写入访问审计（操作人 / 线索 / 理由 / 时间 / 来源 IP），仅管理员可用。
        <span class="muted">已撤回同意的线索不展示，也不提供导出。</span>
      </div>
    </el-card>

    <el-card
      shadow="never"
      class="table-card"
    >
      <template #header>
        AI 获客线索（{{ pagination.total }} 条）
      </template>
      <el-table
        v-loading="loading"
        :data="list"
        row-key="leadId"
      >
        <el-table-column
          label="留资时间"
          prop="createdAt"
          width="170"
        />
        <el-table-column
          label="手机号"
          width="150"
        >
          <template #default="{ row }">
            <span class="mono">{{ row.phoneMasked || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="渠道"
          min-width="120"
        >
          <template #default="{ row }">
            {{ channelLabel(row.channel) }}
          </template>
        </el-table-column>
        <el-table-column
          label="活动 ID"
          min-width="150"
        >
          <template #default="{ row }">
            {{ row.campaignId || '—' }}
          </template>
        </el-table-column>
        <el-table-column
          label="状态"
          width="100"
        >
          <template #default="{ row }">
            {{ statusLabel(row.status) }}
          </template>
        </el-table-column>
        <el-table-column
          label="已注册"
          width="90"
        >
          <template #default="{ row }">
            {{ row.registered ? '是' : '否' }}
          </template>
        </el-table-column>
        <el-table-column
          label="已首单"
          width="90"
        >
          <template #default="{ row }">
            {{ row.firstOrder ? '是' : '否' }}
          </template>
        </el-table-column>
        <el-table-column
          label="首触"
          width="80"
        >
          <template #default="{ row }">
            {{ row.firstTouch ? '是' : '否' }}
          </template>
        </el-table-column>
        <el-table-column
          label="线索 ID"
          prop="leadId"
          min-width="180"
        />
        <el-table-column
          label="操作"
          width="140"
          fixed="right"
        >
          <template #default="{ row }">
            <el-button
              link
              type="primary"
              :loading="revealingId === row.leadId"
              :disabled="!row.canReveal"
              :title="row.canReveal ? '' : '号码已清除（注册成功后不再留存密文），无法查看'"
              @click="handleReveal(row)"
            >
              查看完整号码
            </el-button>
          </template>
        </el-table-column>
        <template #empty>
          <el-empty description="当前条件没有线索" />
        </template>
      </el-table>
      <div class="pagination-row">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :total="pagination.total"
          :page-sizes="[10, 20, 50]"
          layout="total, sizes, prev, pager, next"
          @current-change="loadList"
          @size-change="handlePageSizeChange"
        />
      </div>
    </el-card>

    <el-dialog
      v-model="reasonVisible"
      title="查看完整号码"
      width="420px"
      :close-on-click-modal="false"
    >
      <div class="reason-tip">
        解密会写入访问审计（操作人 / 线索 / 理由 / 时间 / 来源 IP），请如实选择理由。
      </div>
      <el-form
        label-width="84px"
        class="reason-form"
      >
        <el-form-item
          label="查看理由"
          required
        >
          <el-select
            v-model="reasonForm.reason"
            class="reason-select"
            placeholder="请选择"
          >
            <el-option
              v-for="item in REASON_OPTIONS"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item
          v-if="reasonForm.reason === 'other'"
          label="补充说明"
          required
        >
          <el-input
            v-model="reasonForm.reasonNote"
            type="textarea"
            :rows="2"
            maxlength="255"
            show-word-limit
            placeholder="请说明查看用途，如「客户投诉需核对号码」"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="reasonVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="revealingId !== ''"
          @click="submitReveal"
        >
          确认查看
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="revealVisible"
      title="完整手机号"
      width="360px"
      :close-on-click-modal="false"
      @closed="clearReveal"
    >
      <div class="reveal-body">
        <div class="reveal-phone">
          {{ revealPhone || '—' }}
        </div>
        <div class="reveal-tip">
          本次查看已记入审计日志；{{ revealRemaining }} 秒后自动关闭，请勿传播或截图留存。
        </div>
      </div>
      <template #footer>
        <el-button @click="revealVisible = false">
          关闭
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { fetchLeadSources, revealLeadPhone, type LeadSourceItem } from './api'

/** 查看理由枚举，与服务端 lead_pii_access_log.reason 口径一致 */
const REASON_OPTIONS = [
  { value: '回访', label: '回访' },
  { value: '客诉', label: '客诉' },
  { value: '对账', label: '对账' },
  { value: 'other', label: '其他' },
]

const CHANNEL_LABELS: Record<string, string> = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  tieba: '贴吧',
  wecom_group: '企微群',
  referral: '转介绍',
  other: '其他',
}

const STATUS_LABELS: Record<string, string> = {
  unverified: '未验证',
  verified: '已验证',
  registered: '已注册',
  revoked: '已撤回',
  expired: '已过期',
  anonymized: '已匿名',
}

function dateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 默认最近 30 天（含今天） */
function defaultRange(): [string, string] {
  const end = new Date()
  const start = new Date()
  start.setDate(start.getDate() - 29)
  return [dateKey(start), dateKey(end)]
}

const dateRange = ref<[string, string] | null>(defaultRange())
const channel = ref('')
const list = ref<LeadSourceItem[]>([])
const loading = ref(false)
const pagination = reactive({ page: 1, pageSize: 20, total: 0 })

const revealingId = ref('')
const reasonVisible = ref(false)
const reasonTarget = ref<LeadSourceItem | null>(null)
const reasonForm = reactive({ reason: '', reasonNote: '' })
const revealVisible = ref(false)
const revealPhone = ref('')
const revealRemaining = ref(0)
let revealTimer: ReturnType<typeof setInterval> | null = null

function channelLabel(value: string): string {
  return CHANNEL_LABELS[value] || value || '—'
}

function statusLabel(value: string): string {
  return STATUS_LABELS[value] || value || '—'
}

function queryParams() {
  const [from, to] = dateRange.value || defaultRange()
  return {
    from,
    to,
    channel: channel.value.trim() || undefined,
  }
}

async function loadList(): Promise<void> {
  loading.value = true
  try {
    const data = await fetchLeadSources({
      ...queryParams(),
      page: pagination.page,
      pageSize: pagination.pageSize,
    })
    list.value = data.list
    pagination.total = data.total
  } catch (error) {
    list.value = []
    pagination.total = 0
    ElMessage.error(getErrorMessage(error))
  } finally {
    loading.value = false
  }
}

function handleSearch(): void {
  pagination.page = 1
  void loadList()
}

function handlePageSizeChange(): void {
  pagination.page = 1
  void loadList()
}

function setRange(days: number): void {
  const end = new Date()
  const start = new Date()
  start.setDate(start.getDate() - (days - 1))
  dateRange.value = [dateKey(start), dateKey(end)]
  handleSearch()
}

function stopRevealTimer(): void {
  if (revealTimer) {
    clearInterval(revealTimer)
    revealTimer = null
  }
}

/** 明文只在弹窗内保留倒计时秒数，到点清空（不写 storage、不进 URL） */
function startRevealTimer(seconds: number): void {
  stopRevealTimer()
  revealRemaining.value = seconds
  revealTimer = setInterval(() => {
    revealRemaining.value -= 1
    if (revealRemaining.value <= 0) {
      stopRevealTimer()
      revealVisible.value = false
      clearReveal()
    }
  }, 1000)
}

function clearReveal(): void {
  stopRevealTimer()
  revealPhone.value = ''
  revealRemaining.value = 0
}

/** 第一步：先选查看理由（理由必填，other 需补充说明） */
function handleReveal(row: LeadSourceItem): void {
  reasonTarget.value = row
  reasonForm.reason = ''
  reasonForm.reasonNote = ''
  reasonVisible.value = true
}

/** 第二步：确认后调解密接口，明文只在结果弹窗里显示倒计时秒数 */
async function submitReveal(): Promise<void> {
  const target = reasonTarget.value
  if (!target) return

  if (!reasonForm.reason) {
    ElMessage.warning('请选择查看理由')
    return
  }
  const note = reasonForm.reasonNote.trim()
  if (reasonForm.reason === 'other' && !note) {
    ElMessage.warning('选择「其他」时必须填写补充说明')
    return
  }

  revealingId.value = target.leadId
  try {
    const data = await revealLeadPhone(target.leadId, {
      reason: reasonForm.reason,
      reasonNote: note || undefined,
    })
    reasonVisible.value = false
    revealPhone.value = data.phone
    revealVisible.value = true
    startRevealTimer(data.visibleSeconds || 30)
  } catch (error) {
    ElMessage.error(getErrorMessage(error))
  } finally {
    revealingId.value = ''
  }
}

onMounted(() => {
  void loadList()
})

onBeforeUnmount(() => {
  stopRevealTimer()
})
</script>

<style scoped>
.lead-source {
  padding: 16px;
}

.filter-card {
  margin-bottom: 16px;
}

.filter-row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
}

.filter-input {
  width: 180px;
}

.hint {
  margin-top: 10px;
  font-size: 13px;
  color: #606266;
}

.muted {
  margin-left: 8px;
  color: #909399;
}

.table-card {
  margin-bottom: 16px;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.pagination-row {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

.reveal-body {
  text-align: center;
}

.reason-tip {
  margin-bottom: 12px;
  font-size: 13px;
  color: #606266;
  line-height: 1.6;
}

.reason-select {
  width: 100%;
}

.reveal-phone {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 26px;
  font-weight: 600;
  letter-spacing: 1px;
  margin-bottom: 8px;
}

.reveal-tip {
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
</style>
