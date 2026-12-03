<template>
  <div
    ref="pageRef"
    class="referral-page"
  >
    <!-- 移动端下拉刷新指示器（桌面端隐藏） -->
    <div
      class="pull-refresh"
      :style="{ height: `${offset}px` }"
    >
      <span v-if="offset > 0">{{ hintText }}</span>
    </div>
    <div class="page-head">
      <div>
        <h3>实名审核</h3>
        <p>列表仅展示掩码；查看明文会强制写入操作日志。普通驳回不影响邀请关系，可重新提交。</p>
      </div>
      <el-button
        class="desktop-only"
        :loading="loading"
        @click="loadList"
      >
        刷新
      </el-button>
    </div>

    <div class="filter-bar">
      <el-select
        v-model="status"
        class="status-select"
        @change="handleFilter"
      >
        <el-option
          v-for="option in STATUS_OPTIONS"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <span class="muted">待审核按提交时间正序，优先处理最早提交。</span>
    </div>

    <el-table
      v-loading="loading"
      :data="list"
      row-key="id"
      class="desktop-only"
    >
      <el-table-column
        label="提交时间"
        width="150"
      >
        <template #default="{ row }">
          {{ formatTime(row.submittedAt) }}
        </template>
      </el-table-column>
      <el-table-column
        label="用户"
        min-width="150"
      >
        <template #default="{ row }">
          <div>{{ row.nickname || '—' }}</div>
          <div class="muted">
            {{ row.phoneMasked || '—' }} · {{ row.userId }}
          </div>
        </template>
      </el-table-column>
      <el-table-column
        label="实名信息（掩码）"
        min-width="200"
      >
        <template #default="{ row }">
          <div>{{ row.realNameMasked }}</div>
          <div class="muted">
            {{ row.idCardMasked }}
          </div>
        </template>
      </el-table-column>
      <el-table-column
        label="邀请关系"
        min-width="190"
      >
        <template #default="{ row }">
          <template v-if="row.relationId">
            <div class="muted">
              邀请人：{{ row.inviterPhoneMasked || '—' }}
            </div>
            <div class="muted">
              关系：{{ RELATION_STATUS_LABELS[row.relationStatus || ''] || row.relationStatus }}
              · 节点 1：{{ NODE1_LABELS[row.node1Status || ''] || row.node1Status || '—' }}
            </div>
            <div
              v-if="row.abnormalReason"
              class="danger-text"
            >
              {{ row.abnormalReason }}
            </div>
          </template>
          <span
            v-else
            class="muted"
          >无邀请关系</span>
        </template>
      </el-table-column>
      <el-table-column
        label="状态"
        width="100"
      >
        <template #default="{ row }">
          <el-tag
            size="small"
            :type="VERIFICATION_STATUS_TAGS[row.status] || 'info'"
          >
            {{ VERIFICATION_STATUS_LABELS[row.status] || row.status }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column
        label="审核信息"
        width="160"
      >
        <template #default="{ row }">
          <template v-if="row.status !== 'pending'">
            <div class="muted">
              {{ row.reviewedBy || '—' }} {{ formatTime(row.reviewedAt || '') }}
            </div>
            <div
              v-if="row.rejectReason"
              class="danger-text"
            >
              {{ row.rejectReason }}
            </div>
          </template>
          <span
            v-else
            class="muted"
          >—</span>
        </template>
      </el-table-column>
      <el-table-column
        label="操作"
        width="200"
        fixed="right"
      >
        <template #default="{ row }">
          <el-button
            link
            type="primary"
            @click="handleReveal(row)"
          >
            查看明文
          </el-button>
          <template v-if="row.status === 'pending'">
            <el-button
              link
              type="success"
              @click="handleApprove(row)"
            >
              通过
            </el-button>
            <el-button
              link
              type="danger"
              @click="handleReject(row)"
            >
              驳回
            </el-button>
          </template>
        </template>
      </el-table-column>
      <template #empty>
        <div class="empty">
          当前没有实名审核记录
        </div>
      </template>
    </el-table>

    <div
      v-loading="loading"
      class="mobile-list"
    >
      <article
        v-for="row in list"
        :key="row.id"
        class="verification-card"
      >
        <div class="card-head">
          <el-tag
            size="small"
            :type="VERIFICATION_STATUS_TAGS[row.status] || 'info'"
          >
            {{ VERIFICATION_STATUS_LABELS[row.status] || row.status }}
          </el-tag>
          <span class="card-time">{{ formatTime(row.submittedAt) }}</span>
        </div>
        <div class="card-line">
          {{ row.nickname || '—' }} · {{ row.phoneMasked || '—' }}
        </div>
        <div class="card-line">
          {{ row.realNameMasked }} · {{ row.idCardMasked }}
        </div>
        <div
          v-if="row.relationId"
          class="card-line muted"
        >
          邀请人 {{ row.inviterPhoneMasked || '—' }} · 关系
          {{ RELATION_STATUS_LABELS[row.relationStatus || ''] || row.relationStatus }}
        </div>
        <div
          v-if="row.rejectReason"
          class="card-line danger-text"
        >
          驳回原因：{{ row.rejectReason }}
        </div>
        <div class="card-actions">
          <el-button
            size="small"
            @click="handleReveal(row)"
          >
            查看明文
          </el-button>
          <template v-if="row.status === 'pending'">
            <el-button
              size="small"
              type="success"
              @click="handleApprove(row)"
            >
              通过
            </el-button>
            <el-button
              size="small"
              type="danger"
              @click="handleReject(row)"
            >
              驳回
            </el-button>
          </template>
        </div>
      </article>
      <div
        v-if="!loading && list.length === 0"
        class="empty"
      >
        当前没有实名审核记录
      </div>
    </div>

    <div
      v-if="total > 0"
      class="pagination"
    >
      <el-pagination
        v-model:current-page="page"
        :page-size="pageSize"
        :total="total"
        layout="total, prev, pager, next"
        @current-change="loadList"
      />
    </div>

    <el-dialog
      v-model="revealVisible"
      title="实名明文（敏感）"
      width="520px"
      @closed="revealData = null"
    >
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="本次查看已写入操作日志，请勿截屏或外传。"
        class="notice"
      />
      <dl
        v-if="revealData"
        class="reveal-grid"
      >
        <dt>用户 ID</dt>
        <dd>{{ revealData.userId }}</dd>
        <dt>姓名</dt>
        <dd>{{ revealData.realName }}</dd>
        <dt>身份证号</dt>
        <dd>{{ revealData.idCard }}</dd>
      </dl>
      <template #footer>
        <el-button
          type="primary"
          @click="revealVisible = false"
        >
          关闭
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import { ElMessage, ElMessageBox } from 'element-plus'
import { formatTime } from '@promo/shared/utils/helpers'
import { getErrorMessage } from '@promo/shared/utils/errors'
import {
  fetchVerifications,
  revealVerification,
  reviewVerification,
  type ReferralVerification,
  type VerificationReveal,
} from './api'
import {
  NODE1_LABELS,
  RELATION_STATUS_LABELS,
  VERIFICATION_STATUS_LABELS,
  VERIFICATION_STATUS_TAGS,
} from './utils'

const STATUS_OPTIONS = [
  { label: '待审核', value: 'pending' },
  { label: '已通过', value: 'approved' },
  { label: '已驳回', value: 'rejected' },
  { label: '全部状态', value: '' },
]

const loading = ref(false)
const list = ref<ReferralVerification[]>([])
const status = ref('pending')
const page = ref(1)
const pageSize = 20
const total = ref(0)

const revealVisible = ref(false)
const revealData = ref<VerificationReveal | null>(null)

const loadList = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await fetchVerifications({
      status: status.value || undefined,
      page: page.value,
      pageSize,
    })
    list.value = result.list
    total.value = result.total
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载实名审核列表失败'))
  } finally {
    loading.value = false
  }
}

const handleFilter = (): void => {
  page.value = 1
  void loadList()
}

const handleReveal = async (row: ReferralVerification): Promise<void> => {
  try {
    revealData.value = await revealVerification(row.id)
    revealVisible.value = true
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '查看实名明文失败'))
  }
}

const handleApprove = async (row: ReferralVerification): Promise<void> => {
  try {
    await ElMessageBox.confirm(
      '通过后实名状态不可撤销；若邀请关系待实名，将同时激活关系并按开关发放节点 1 奖励。确认通过？',
      '实名审核通过',
      { confirmButtonText: '确认通过', type: 'warning' }
    )
    const result = await reviewVerification(row.id, 'approve')
    ElMessage.success(
      result.node1Granted
        ? `审核已通过，节点 1 奖励 ${(result.node1RewardCents / 100).toFixed(2)} 元已入账`
        : '审核已通过'
    )
    await loadList()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getErrorMessage(error, '审核操作失败'))
  }
}

const handleReject = async (row: ReferralVerification): Promise<void> => {
  try {
    const { value } = await ElMessageBox.prompt(
      '驳回后用户可修改资料重新提交；普通驳回不会使邀请关系失效。请填写驳回原因：',
      '驳回实名申请',
      {
        inputPlaceholder: '如：身份证照片不清晰',
        inputPattern: /^.{2,500}$/,
        inputErrorMessage: '原因需为 2~500 个字符',
        confirmButtonText: '确认驳回',
        confirmButtonClass: 'el-button--danger',
      }
    )
    await reviewVerification(row.id, 'reject', value.trim())
    ElMessage.success('已驳回')
    await loadList()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getErrorMessage(error, '驳回操作失败'))
  }
}

// 移动端下拉刷新：复用 loadList（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(loadList, pageRef)

onMounted(() => {
  void loadList()
})
</script>

<style scoped>
.referral-page {
  padding: 4px;
}

/* 移动端下拉刷新指示器（桌面端隐藏） */
.pull-refresh {
  display: none;
}

.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.page-head h3 {
  margin: 0;
  color: var(--el-text-color-primary);
}

.page-head p {
  margin: 4px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.status-select {
  width: 140px;
}

.muted {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.danger-text {
  color: var(--el-color-danger);
  font-size: 12px;
}

.empty {
  padding: 24px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.pagination {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

.notice {
  margin-bottom: 12px;
}

.reveal-grid {
  display: grid;
  grid-template-columns: 90px 1fr;
  gap: 8px 12px;
  margin: 0;
  font-size: 13px;
}

.reveal-grid dt {
  color: var(--el-text-color-secondary);
}

.reveal-grid dd {
  margin: 0;
  color: var(--el-text-color-primary);
  word-break: break-all;
}

.mobile-list {
  display: none;
}

@media (max-width: 768px) {
  .desktop-only {
    display: none;
  }

  .pull-refresh {
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    transition: height 0.2s ease;
  }

  .status-select {
    width: 120px;
  }

  .mobile-list {
    display: block;
  }

  .verification-card {
    padding: 12px;
    background: #fff;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
    box-shadow: 0 1px 4px rgb(0 0 0 / 4%);
  }

  .verification-card + .verification-card {
    margin-top: 10px;
  }

  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }

  .card-time {
    color: var(--el-text-color-placeholder);
    font-size: 12px;
  }

  .card-line {
    margin-top: 4px;
    color: var(--el-text-color-primary);
    font-size: 13px;
    line-height: 20px;
    word-break: break-all;
  }

  .card-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 10px;
  }
}
</style>