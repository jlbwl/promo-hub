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
        <el-select
          v-model="followStatusFilter"
          class="filter-input"
          placeholder="跟进状态"
          clearable
          @change="handleSearch"
        >
          <el-option
            v-for="item in FOLLOW_STATUS_OPTIONS"
            :key="item.value"
            :label="item.label"
            :value="String(item.value)"
          />
        </el-select>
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
        <span class="muted">「撤回/删除」会同时清除获客系统与 promo 两边的号码并可留审计，不可恢复；已撤回线索不再展示，也不提供导出。</span>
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
          label="跟进状态"
          width="110"
        >
          <template #default="{ row }">
            <el-tag
              v-if="row.followStatus !== null && row.followStatus !== undefined"
              :type="followTagType(row.followStatus)"
              size="small"
              effect="light"
              class="follow-status-tag"
            >
              {{ followStatusLabel(row.followStatus) }}
            </el-tag>
            <span
              v-else
              class="muted"
            >—</span>
          </template>
        </el-table-column>
        <el-table-column
          label="最近跟进"
          width="170"
        >
          <template #default="{ row }">
            {{ row.lastFollowTime || '—' }}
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
          width="330"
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
            <el-button
              link
              type="primary"
              @click="openFollow(row)"
            >
              添加跟进
            </el-button>
            <el-button
              link
              type="primary"
              @click="openStatus(row)"
            >
              修改状态
            </el-button>
            <el-button
              link
              type="danger"
              :loading="revokingId === row.leadId"
              @click="handleRevoke(row)"
            >
              撤回/删除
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

    <el-dialog
      v-model="revokeVisible"
      title="撤回 / 删除线索"
      width="460px"
      :close-on-click-modal="false"
    >
      <div class="reason-tip">
        该操作会先让获客系统写入撤回标记并清除号码、IP 等个人数据，再清除本系统记录；
        两侧都会留下审计，<strong>不可恢复</strong>。
      </div>
      <el-form
        label-width="84px"
        class="reason-form"
      >
        <el-form-item
          label="撤回原因"
          required
        >
          <el-select
            v-model="revokeForm.reason"
            class="reason-select"
            placeholder="请选择"
          >
            <el-option
              v-for="item in REVOKE_REASON_OPTIONS"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item
          v-if="revokeForm.reason === 'other'"
          label="补充说明"
          required
        >
          <el-input
            v-model="revokeForm.reasonNote"
            type="textarea"
            :rows="2"
            maxlength="255"
            show-word-limit
            placeholder="请说明撤回原因，如「客户电话要求删除」"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button
          :disabled="revokingId !== ''"
          @click="revokeVisible = false"
        >
          取消
        </el-button>
        <el-button
          type="danger"
          :loading="revokingId !== ''"
          @click="submitRevoke"
        >
          确认撤回并删除
        </el-button>
      </template>
    </el-dialog>

    <el-drawer
      v-model="followVisible"
      :title="followTitle"
      size="480px"
      direction="rtl"
      :close-on-click-modal="false"
      @closed="resetFollowDrawer"
    >
      <div
        v-loading="followLoading"
        class="follow-drawer"
      >
        <div class="follow-summary">
          <span class="muted">当前状态</span>
          <el-tag
            :type="followTagType(followState.followStatus)"
            size="small"
            effect="light"
          >
            {{ followStatusLabel(followState.followStatus) }}
          </el-tag>
          <span class="muted">最近跟进</span>
          <span>{{ followState.lastFollowTime || '—' }}</span>
        </div>

        <el-timeline
          v-if="followLogs.length"
          class="follow-timeline"
        >
          <el-timeline-item
            v-for="log in followLogs"
            :key="log.id"
            :timestamp="log.createdAt"
            placement="top"
          >
            <div class="follow-log">
              <div class="follow-log-head">
                <el-tag
                  size="small"
                  effect="plain"
                >
                  {{ log.followType }}
                </el-tag>
                <span class="muted">{{ log.createdBy || '—' }}</span>
              </div>
              <div class="follow-log-content">
                {{ log.content }}
              </div>
              <div
                v-if="log.nextFollowTime"
                class="follow-log-next"
              >
                下次跟进：{{ log.nextFollowTime }}
              </div>
            </div>
          </el-timeline-item>
        </el-timeline>
        <el-empty
          v-else-if="!followLoading"
          description="还没有跟进记录"
          :image-size="72"
        />

        <el-divider content-position="left">
          新增跟进
        </el-divider>

        <el-form
          label-width="88px"
          class="follow-form"
        >
          <el-form-item
            label="跟进方式"
            required
          >
            <el-select
              v-model="followForm.followType"
              class="follow-select"
            >
              <el-option
                v-for="item in FOLLOW_TYPE_OPTIONS"
                :key="item"
                :label="item"
                :value="item"
              />
            </el-select>
          </el-form-item>
          <el-form-item
            label="跟进内容"
            required
          >
            <el-input
              v-model="followForm.content"
              type="textarea"
              :rows="4"
              maxlength="2000"
              show-word-limit
              placeholder="记录本次沟通内容、客户诉求与下一步动作"
            />
          </el-form-item>
          <el-form-item label="下次跟进">
            <el-date-picker
              v-model="followForm.nextFollowTime"
              type="datetime"
              value-format="YYYY-MM-DD HH:mm:ss"
              placeholder="可不填"
              class="follow-select"
            />
          </el-form-item>
          <el-form-item>
            <el-button
              type="primary"
              :loading="followSubmitting"
              @click="submitFollow"
            >
              提交跟进
            </el-button>
          </el-form-item>
        </el-form>
      </div>
    </el-drawer>

    <el-dialog
      v-model="statusVisible"
      title="修改跟进状态"
      width="400px"
      :close-on-click-modal="false"
    >
      <el-form
        label-width="84px"
        class="reason-form"
      >
        <el-form-item
          label="跟进状态"
          required
        >
          <el-select
            v-model="statusForm.status"
            class="reason-select"
          >
            <el-option
              v-for="item in FOLLOW_STATUS_OPTIONS"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>
      </el-form>
      <div class="reason-tip">
        已转化 / 已流失是人工终态：之后仍可补充跟进记录，但状态不会被自动改回「跟进中」。
      </div>
      <template #footer>
        <el-button
          :disabled="statusSubmitting"
          @click="statusVisible = false"
        >
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="statusSubmitting"
          @click="submitStatus"
        >
          保存
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import {
  fetchLeadFollowLogs,
  fetchLeadSources,
  FOLLOW_STATUS_OPTIONS,
  FOLLOW_TYPE_OPTIONS,
  revealLeadPhone,
  revokeLead,
  submitLeadFollow,
  updateLeadFollowStatus,
  type LeadFollowLog,
  type LeadSourceItem,
} from './api'

/** 查看理由枚举，与服务端 lead_pii_access_log.reason 口径一致 */
const REASON_OPTIONS = [
  { value: '回访', label: '回访' },
  { value: '客诉', label: '客诉' },
  { value: '对账', label: '对账' },
  { value: 'other', label: '其他' },
]

/** 撤回原因枚举，与服务端 REVOKE_REASONS 一致 */
const REVOKE_REASON_OPTIONS = [
  { value: '用户要求删除', label: '用户要求删除' },
  { value: '用户撤回同意', label: '用户撤回同意' },
  { value: '误留资', label: '误留资（测试/错误号码）' },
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
/** 空串 = 全部；用字符串承载便于 el-select 的 clearable 清空 */
const followStatusFilter = ref('')
const list = ref<LeadSourceItem[]>([])
const loading = ref(false)
const pagination = reactive({ page: 1, pageSize: 20, total: 0 })

const FOLLOW_STATUS_MAP = new Map(
  FOLLOW_STATUS_OPTIONS.map((item) => [item.value as number, item])
)

function followStatusLabel(value: number | null): string {
  if (value === null || value === undefined) return '—'
  return FOLLOW_STATUS_MAP.get(value)?.label ?? String(value)
}

/** 待跟进红 / 跟进中蓝 / 已转化绿 / 已流失灰（与需求约定的 Tag 颜色一致） */
function followTagType(value: number | null): 'danger' | 'primary' | 'success' | 'info' {
  if (value === null || value === undefined) return 'info'
  return FOLLOW_STATUS_MAP.get(value)?.tagType ?? 'info'
}

const revealingId = ref('')
const reasonVisible = ref(false)
const reasonTarget = ref<LeadSourceItem | null>(null)
const reasonForm = reactive({ reason: '', reasonNote: '' })
const revealVisible = ref(false)
const revealPhone = ref('')
const revealRemaining = ref(0)
let revealTimer: ReturnType<typeof setInterval> | null = null

const revokingId = ref('')
const revokeVisible = ref(false)
const revokeTarget = ref<LeadSourceItem | null>(null)
const revokeForm = reactive({ reason: '', reasonNote: '' })

const followVisible = ref(false)
const followLoading = ref(false)
const followSubmitting = ref(false)
const followTarget = ref<LeadSourceItem | null>(null)
const followLogs = ref<LeadFollowLog[]>([])
const followState = reactive({ followStatus: 0, lastFollowTime: '' })
const followForm = reactive({ followType: '电话' as string, content: '', nextFollowTime: '' })

const statusVisible = ref(false)
const statusSubmitting = ref(false)
const statusTarget = ref<LeadSourceItem | null>(null)
const statusForm = reactive({ status: 0 })

const followTitle = computed(() =>
  followTarget.value ? `跟进 · ${followTarget.value.leadId}` : '跟进'
)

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
    followStatus:
      followStatusFilter.value === '' || followStatusFilter.value === undefined
        ? undefined
        : Number(followStatusFilter.value),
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

/** 打开撤回弹窗（原因必填，other 需补充说明） */
function handleRevoke(row: LeadSourceItem): void {
  revokeTarget.value = row
  revokeForm.reason = ''
  revokeForm.reasonNote = ''
  revokeVisible.value = true
}

/** 撤回/删除：服务端先撤 growth 再撤 promo；成功后该线索从列表消失 */
async function submitRevoke(): Promise<void> {
  const target = revokeTarget.value
  if (!target) return

  if (!revokeForm.reason) {
    ElMessage.warning('请选择撤回原因')
    return
  }
  const note = revokeForm.reasonNote.trim()
  if (revokeForm.reason === 'other' && !note) {
    ElMessage.warning('选择「其他」时必须填写补充说明')
    return
  }

  revokingId.value = target.leadId
  try {
    const data = await revokeLead(target.leadId, {
      reason: revokeForm.reason,
      reasonNote: note || undefined,
    })
    revokeVisible.value = false
    ElMessage.success(data.alreadyRevoked ? '该线索此前已撤回' : '已撤回并清除手机号')
    await loadList()
  } catch (error) {
    ElMessage.error(getErrorMessage(error))
  } finally {
    revokingId.value = ''
  }
}

/** 用最新状态同步当前行与抽屉头部，避免提交后仍显示旧 Tag */
function syncFollowState(state: { followStatus: number; lastFollowTime: string }): void {
  followState.followStatus = state.followStatus
  followState.lastFollowTime = state.lastFollowTime
  const target = followTarget.value
  if (target) {
    target.followStatus = state.followStatus
    target.lastFollowTime = state.lastFollowTime
  }
}

async function loadFollowLogs(leadId: string): Promise<void> {
  followLoading.value = true
  try {
    const data = await fetchLeadFollowLogs(leadId)
    followLogs.value = data.logs
    syncFollowState(data)
  } catch (error) {
    followLogs.value = []
    ElMessage.error(getErrorMessage(error))
  } finally {
    followLoading.value = false
  }
}

/** 打开跟进抽屉：先渲染历史时间轴，再允许新增 */
async function openFollow(row: LeadSourceItem): Promise<void> {
  followTarget.value = row
  followForm.followType = '电话'
  followForm.content = ''
  followForm.nextFollowTime = ''
  followLogs.value = []
  followState.followStatus = row.followStatus ?? 0
  followState.lastFollowTime = row.lastFollowTime || ''
  followVisible.value = true
  await loadFollowLogs(row.leadId)
}

function resetFollowDrawer(): void {
  followTarget.value = null
  followLogs.value = []
  followForm.content = ''
  followForm.nextFollowTime = ''
  followLoading.value = false
  followSubmitting.value = false
}

/** 提交跟进后：刷新时间轴 + 刷新列表（状态 Tag 与「最近跟进」立即更新） */
async function submitFollow(): Promise<void> {
  const target = followTarget.value
  if (!target) return

  const content = followForm.content.trim()
  if (!content) {
    ElMessage.warning('请填写跟进内容')
    return
  }

  followSubmitting.value = true
  try {
    const data = await submitLeadFollow(target.leadId, {
      followType: followForm.followType,
      content,
      nextFollowTime: followForm.nextFollowTime || undefined,
    })
    syncFollowState(data)
    followForm.content = ''
    followForm.nextFollowTime = ''
    ElMessage.success('已记录跟进')
    await Promise.all([loadFollowLogs(target.leadId), loadList()])
    // loadList 会整体替换列表，把抽屉指向新行，避免后续状态显示旧对象
    const fresh = list.value.find((item) => item.leadId === target.leadId)
    if (fresh) followTarget.value = fresh
  } catch (error) {
    ElMessage.error(getErrorMessage(error))
  } finally {
    followSubmitting.value = false
  }
}

function openStatus(row: LeadSourceItem): void {
  statusTarget.value = row
  statusForm.status = row.followStatus ?? 0
  statusVisible.value = true
}

/** 人工修改状态：成功后刷新列表，Tag 颜色随之变化 */
async function submitStatus(): Promise<void> {
  const target = statusTarget.value
  if (!target) return

  statusSubmitting.value = true
  try {
    const data = await updateLeadFollowStatus(target.leadId, statusForm.status)
    syncFollowState(data)
    statusVisible.value = false
    ElMessage.success('状态已更新')
    await loadList()
  } catch (error) {
    ElMessage.error(getErrorMessage(error))
  } finally {
    statusSubmitting.value = false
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

.follow-drawer {
  min-height: 200px;
}

.follow-summary {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 10px 12px;
  margin-bottom: 16px;
  font-size: 13px;
  background: #f5f7fa;
  border-radius: 4px;
}

.follow-timeline {
  max-height: 42vh;
  overflow-y: auto;
  padding-right: 6px;
}

.follow-log-head {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 4px;
}

.follow-log-content {
  font-size: 13px;
  color: #303133;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.follow-log-next {
  margin-top: 4px;
  font-size: 12px;
  color: #909399;
}

.follow-form {
  margin-top: 8px;
}

.follow-select {
  width: 100%;
}
</style>
