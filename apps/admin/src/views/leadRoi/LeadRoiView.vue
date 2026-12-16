<template>
  <div class="lead-roi">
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
        <el-input
          v-model="campaignId"
          class="filter-input"
          placeholder="活动 ID"
          clearable
          @keyup.enter="handleSearch"
        />
        <el-button
          type="primary"
          :loading="summaryLoading"
          @click="handleSearch"
        >
          查询
        </el-button>
        <el-button
          :loading="summaryLoading"
          @click="loadAll"
        >
          刷新
        </el-button>
      </div>
      <div class="range-hint">
        统计区间：{{ summary?.range.from || '—' }} 至 {{ summary?.range.to || '—' }}
        （{{ summary?.range.days || 0 }} 天）
        <span class="muted">已撤回线索不计入有效留资 / 首触 / 注册，单独列示。</span>
      </div>
    </el-card>

    <el-row
      :gutter="16"
      class="stat-row"
    >
      <el-col
        :xs="12"
        :sm="8"
        :md="4"
      >
        <el-card
          shadow="hover"
          class="stat-card"
        >
          <el-statistic
            title="有效留资"
            :value="summary?.totals.leads || 0"
          />
        </el-card>
      </el-col>
      <el-col
        :xs="12"
        :sm="8"
        :md="5"
      >
        <el-card
          shadow="hover"
          class="stat-card"
        >
          <el-statistic
            title="首触留资"
            :value="summary?.totals.firstTouchLeads || 0"
          />
        </el-card>
      </el-col>
      <el-col
        :xs="12"
        :sm="8"
        :md="5"
      >
        <el-card
          shadow="hover"
          class="stat-card"
        >
          <el-statistic
            title="已注册"
            :value="summary?.totals.registered || 0"
          />
        </el-card>
      </el-col>
      <el-col
        :xs="12"
        :sm="12"
        :md="5"
      >
        <el-card
          shadow="hover"
          class="stat-card"
        >
          <el-statistic
            title="注册转化率"
            :value="summary?.totals.conversionRate || 0"
            :precision="2"
            suffix="%"
          />
        </el-card>
      </el-col>
      <el-col
        :xs="12"
        :sm="12"
        :md="5"
      >
        <el-card
          shadow="hover"
          class="stat-card"
        >
          <el-statistic
            title="已撤回（不计入）"
            :value="summary?.totals.revoked || 0"
          />
        </el-card>
      </el-col>
    </el-row>

    <el-card
      shadow="never"
      class="table-card"
    >
      <template #header>
        按渠道
      </template>
      <el-table
        v-loading="summaryLoading"
        :data="summary?.byChannel || []"
        row-key="channel"
      >
        <el-table-column
          label="渠道"
          prop="channel"
          min-width="140"
        >
          <template #default="{ row }">
            {{ channelLabel(row.channel) }}
          </template>
        </el-table-column>
        <el-table-column
          label="有效留资"
          prop="leads"
          width="110"
        />
        <el-table-column
          label="首触留资"
          prop="firstTouchLeads"
          width="110"
        />
        <el-table-column
          label="已注册"
          prop="registered"
          width="110"
        />
        <el-table-column
          label="注册转化率"
          width="120"
        >
          <template #default="{ row }">
            {{ formatRate(row.conversionRate) }}
          </template>
        </el-table-column>
        <el-table-column
          label="已撤回"
          prop="revoked"
          width="110"
        />
        <template #empty>
          <el-empty description="当前区间没有线索" />
        </template>
      </el-table>
    </el-card>

    <el-card
      shadow="never"
      class="table-card"
    >
      <template #header>
        按渠道 × 活动
      </template>
      <el-table
        v-loading="summaryLoading"
        :data="summary?.byCampaign || []"
        :row-key="campaignRowKey"
      >
        <el-table-column
          label="渠道"
          min-width="130"
        >
          <template #default="{ row }">
            {{ channelLabel(row.channel) }}
          </template>
        </el-table-column>
        <el-table-column
          label="活动 ID"
          min-width="180"
        >
          <template #default="{ row }">
            {{ row.campaignId || '—' }}
          </template>
        </el-table-column>
        <el-table-column
          label="有效留资"
          prop="leads"
          width="110"
        />
        <el-table-column
          label="首触留资"
          prop="firstTouchLeads"
          width="110"
        />
        <el-table-column
          label="已注册"
          prop="registered"
          width="110"
        />
        <el-table-column
          label="注册转化率"
          width="120"
        >
          <template #default="{ row }">
            {{ formatRate(row.conversionRate) }}
          </template>
        </el-table-column>
        <el-table-column
          label="已撤回"
          prop="revoked"
          width="110"
        />
        <template #empty>
          <el-empty description="当前区间没有线索" />
        </template>
      </el-table>
    </el-card>

    <el-card
      shadow="never"
      class="table-card"
    >
      <template #header>
        按日趋势
      </template>
      <el-table
        v-loading="summaryLoading"
        :data="sortedTrend"
        max-height="420"
      >
        <el-table-column
          label="日期"
          prop="date"
          width="130"
        />
        <el-table-column
          label="有效留资"
          prop="leads"
          width="110"
        />
        <el-table-column
          label="首触留资"
          prop="firstTouchLeads"
          width="110"
        />
        <el-table-column
          label="已注册"
          prop="registered"
          width="110"
        />
        <el-table-column
          label="已撤回"
          prop="revoked"
          width="110"
        />
        <template #empty>
          <el-empty description="当前区间没有线索" />
        </template>
      </el-table>
    </el-card>

    <el-card
      shadow="never"
      class="table-card"
    >
      <template #header>
        最近线索（手机号仅显示后四位）
      </template>
      <el-table
        v-loading="listLoading"
        :data="leads"
        row-key="leadId"
      >
        <el-table-column
          label="线索 ID"
          prop="leadId"
          min-width="150"
        />
        <el-table-column
          label="手机号后四位"
          width="130"
        >
          <template #default="{ row }">
            {{ row.phoneTail || '—' }}
          </template>
        </el-table-column>
        <el-table-column
          label="渠道"
          min-width="130"
        >
          <template #default="{ row }">
            {{ channelLabel(row.channel) }}
          </template>
        </el-table-column>
        <el-table-column
          label="活动 ID"
          min-width="160"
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
          label="首触"
          width="90"
        >
          <template #default="{ row }">
            {{ row.firstTouch ? '是' : '否' }}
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
          label="创建时间"
          prop="createdAt"
          width="170"
        />
        <template #empty>
          <el-empty description="当前区间没有线索" />
        </template>
      </el-table>
      <div class="pagination-row">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :total="pagination.total"
          :page-sizes="[10, 20, 50]"
          layout="total, sizes, prev, pager, next"
          @current-change="loadLeads"
          @size-change="handlePageSizeChange"
        />
      </div>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import {
  fetchLeadRoiLeads,
  fetchLeadRoiSummary,
  type LeadRoiBucket,
  type LeadRoiLead,
  type LeadRoiSummary,
} from './api'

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
const campaignId = ref('')
const summary = ref<LeadRoiSummary | null>(null)
const leads = ref<LeadRoiLead[]>([])
const summaryLoading = ref(false)
const listLoading = ref(false)
const pagination = reactive({ page: 1, pageSize: 20, total: 0 })

const sortedTrend = computed(() => {
  const trend = summary.value?.dailyTrend || []
  return [...trend].reverse()
})

function campaignRowKey(row: LeadRoiBucket): string {
  return `${row.channel}-${row.campaignId}`
}

function channelLabel(value: string): string {
  return CHANNEL_LABELS[value] || value || '—'
}

function statusLabel(value: string): string {
  return STATUS_LABELS[value] || value || '—'
}

function formatRate(value: number): string {
  return `${Number(value || 0).toFixed(2)}%`
}

function queryParams() {
  const [from, to] = dateRange.value || defaultRange()
  return {
    from,
    to,
    channel: channel.value.trim() || undefined,
    campaignId: campaignId.value.trim() || undefined,
  }
}

async function loadSummary(): Promise<void> {
  summaryLoading.value = true
  try {
    summary.value = await fetchLeadRoiSummary(queryParams())
  } catch (error) {
    summary.value = null
    ElMessage.error(getErrorMessage(error))
  } finally {
    summaryLoading.value = false
  }
}

async function loadLeads(): Promise<void> {
  listLoading.value = true
  try {
    const data = await fetchLeadRoiLeads({
      ...queryParams(),
      page: pagination.page,
      pageSize: pagination.pageSize,
    })
    leads.value = data.list
    pagination.total = data.total
  } catch (error) {
    leads.value = []
    pagination.total = 0
    ElMessage.error(getErrorMessage(error))
  } finally {
    listLoading.value = false
  }
}

async function loadAll(): Promise<void> {
  await Promise.all([loadSummary(), loadLeads()])
}

function handleSearch(): void {
  pagination.page = 1
  void loadAll()
}

function handlePageSizeChange(): void {
  pagination.page = 1
  void loadLeads()
}

function setRange(days: number): void {
  const end = new Date()
  const start = new Date()
  start.setDate(start.getDate() - (days - 1))
  dateRange.value = [dateKey(start), dateKey(end)]
  handleSearch()
}

onMounted(() => {
  void loadAll()
})
</script>

<style scoped>
.lead-roi {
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

.range-hint {
  margin-top: 10px;
  font-size: 13px;
  color: #606266;
}

.muted {
  margin-left: 8px;
  color: #909399;
}

.stat-row {
  margin-bottom: 16px;
}

.stat-card {
  margin-bottom: 12px;
}

.table-card {
  margin-bottom: 16px;
}

.pagination-row {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}
</style>
