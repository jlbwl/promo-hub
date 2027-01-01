<template>
  <div class="manager-application-view">
    <!-- 对外分享的入驻申请入口 -->
    <div class="share-bar">
      <div class="share-text">
        <span class="share-label">入驻申请表链接</span>
        <a
          :href="joinUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="share-link"
        >{{ joinUrl }}</a>
      </div>
      <div class="share-actions">
        <el-button
          size="small"
          plain
          @click="openInvitePage"
        >
          邀请落地页
        </el-button>
        <el-button
          size="small"
          plain
          @click="openPoster"
        >
          入驻海报
        </el-button>
        <el-button
          size="small"
          type="primary"
          plain
          @click="copyJoinUrl"
        >
          复制链接
        </el-button>
      </div>
    </div>

    <div class="toolbar">
      <el-select
        v-model="status"
        class="status-select"
        @change="handleFilter"
      >
        <el-option
          label="待审核"
          value="pending"
        />
        <el-option
          label="已通过"
          value="approved"
        />
        <el-option
          label="已驳回"
          value="rejected"
        />
        <el-option
          label="全部"
          value="all"
        />
      </el-select>
      <el-input
        v-model="keyword"
        class="keyword-input"
        placeholder="搜索手机号 / 渠道名称"
        clearable
        @keyup.enter="handleFilter"
        @clear="handleFilter"
      />
      <el-button
        type="primary"
        @click="handleFilter"
      >
        搜索
      </el-button>
      <el-button
        :loading="loading"
        @click="loadList"
      >
        刷新
      </el-button>
    </div>

    <el-table
      v-loading="loading"
      :data="list"
      row-key="id"
      class="desktop-only"
    >
      <el-table-column
        label="状态"
        width="90"
      >
        <template #default="{ row }">
          <el-tag
            :type="statusTagType(row.status)"
            size="small"
          >
            {{ statusLabel(row.status) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column
        label="申请手机号"
        width="140"
      >
        <template #default="{ row }">
          {{ row.phoneMasked || '—' }}
        </template>
      </el-table-column>
      <el-table-column
        label="渠道名称"
        min-width="140"
      >
        <template #default="{ row }">
          {{ row.teamName || '—' }}
        </template>
      </el-table-column>
      <el-table-column
        label="证照"
        min-width="200"
      >
        <template #default="{ row }">
          <!-- 后台一键开通的团队放单没有证照（线下核验），无证照时不渲染下载入口 -->
          <el-button
            v-if="row.licenseSize > 0"
            link
            type="primary"
            @click="openDocument(row, 'license')"
          >
            营业执照
          </el-button>
          <el-button
            v-if="row.idCardSize > 0"
            link
            type="primary"
            @click="openDocument(row, 'idcard')"
          >
            法人身份证
          </el-button>
          <span
            v-if="row.licenseSize === 0 && row.idCardSize === 0"
            class="muted"
          >无需证照</span>
        </template>
      </el-table-column>
      <el-table-column
        label="提交时间"
        width="160"
      >
        <template #default="{ row }">
          {{ formatTime(row.createdAt) }}
        </template>
      </el-table-column>
      <el-table-column
        label="审核信息"
        width="190"
      >
        <template #default="{ row }">
          <template v-if="row.status !== 'pending'">
            <div>{{ row.handledBy || '—' }}</div>
            <div class="muted">
              {{ formatTime(row.handledAt) }}
            </div>
            <div
              v-if="row.rejectReason"
              class="remark"
            >
              {{ row.rejectReason }}
            </div>
            <div
              v-else-if="row.reviewRemark"
              class="remark"
            >
              核验备注：{{ row.reviewRemark }}
            </div>
            <div
              v-else-if="row.managerId"
              class="muted"
            >
              已建渠道：{{ row.managerId }}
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
        width="150"
        fixed="right"
      >
        <template #default="{ row }">
          <template v-if="row.status === 'pending'">
            <el-button
              link
              type="success"
              @click="openReview(row, 'approve')"
            >
              通过
            </el-button>
            <el-button
              link
              type="danger"
              @click="openReview(row, 'reject')"
            >
              驳回
            </el-button>
          </template>
          <span
            v-else
            class="muted"
          >已处理</span>
        </template>
      </el-table-column>
      <template #empty>
        <div class="empty">
          暂无入驻申请
        </div>
      </template>
    </el-table>

    <!-- 移动端：单列卡片 -->
    <div
      v-loading="loading"
      class="mobile-list"
    >
      <article
        v-for="row in list"
        :key="row.id"
        class="application-card"
      >
        <div class="card-head">
          <el-tag
            :type="statusTagType(row.status)"
            size="small"
          >
            {{ statusLabel(row.status) }}
          </el-tag>
          <span class="card-time">{{ formatTime(row.createdAt) }}</span>
        </div>
        <div class="card-title">
          {{ row.teamName || '未填写渠道名称' }}
        </div>
        <div class="card-meta">
          <span>手机号：{{ row.phoneMasked || '—' }}</span>
          <span v-if="row.handledBy">审核人：{{ row.handledBy }} {{ formatTime(row.handledAt) }}</span>
          <span v-if="row.rejectReason">驳回原因：{{ row.rejectReason }}</span>
          <span v-else-if="row.reviewRemark">核验备注：{{ row.reviewRemark }}</span>
        </div>
        <div class="card-actions">
          <el-button
            v-if="row.licenseSize > 0"
            size="small"
            @click="openDocument(row, 'license')"
          >
            营业执照
          </el-button>
          <el-button
            v-if="row.idCardSize > 0"
            size="small"
            @click="openDocument(row, 'idcard')"
          >
            法人身份证
          </el-button>
          <template v-if="row.status === 'pending'">
            <el-button
              size="small"
              type="success"
              @click="openReview(row, 'approve')"
            >
              通过
            </el-button>
            <el-button
              size="small"
              type="danger"
              @click="openReview(row, 'reject')"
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
        暂无入驻申请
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

    <!-- 证照预览：鉴权下载后本地转 ObjectURL，不暴露静态地址 -->
    <el-dialog
      v-model="documentVisible"
      :title="documentTitle"
      width="720px"
      @closed="releaseDocumentUrl"
    >
      <div
        v-loading="documentLoading"
        class="document-body"
      >
        <img
          v-if="documentUrl"
          :src="documentUrl"
          :alt="documentTitle"
          class="document-image"
        >
      </div>
      <template #footer>
        <el-button @click="documentVisible = false">
          关闭
        </el-button>
        <el-button
          type="primary"
          :disabled="!documentUrl"
          :loading="documentDownloading"
          @click="downloadCurrentDocument"
        >
          下载原图
        </el-button>
      </template>
    </el-dialog>

    <!-- 审核弹窗：通过可填渠道名称；驳回必须填原因 -->
    <el-dialog
      v-model="reviewVisible"
      :title="reviewAction === 'approve' ? '通过入驻申请' : '驳回入驻申请'"
      width="520px"
    >
      <div class="review-body">
        <div class="review-summary">
          申请手机号：{{ reviewRow?.phoneMasked || '—' }}
        </div>
        <template v-if="reviewAction === 'approve'">
          <div class="review-label">
            渠道名称（选填，留空使用申请填写值或自动生成）
          </div>
          <el-input
            v-model="reviewTeamName"
            maxlength="200"
            placeholder="审核通过后创建的渠道名称"
          />
          <div class="review-tip">
            通过后将立即创建启用态渠道账号；对方用该手机号接收短信验证码即可登录。
          </div>
        </template>
        <template v-else>
          <div class="review-label">
            驳回原因（必填）
          </div>
          <el-input
            v-model="reviewReason"
            type="textarea"
            :rows="4"
            maxlength="500"
            show-word-limit
            placeholder="请填写驳回原因，便于后续追溯"
          />
        </template>
      </div>
      <template #footer>
        <el-button @click="reviewVisible = false">
          取消
        </el-button>
        <el-button
          :type="reviewAction === 'approve' ? 'success' : 'danger'"
          :loading="reviewSubmitting"
          :disabled="reviewSubmitting"
          @click="confirmReview"
        >
          {{ reviewAction === 'approve' ? '确认通过' : '确认驳回' }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 入驻海报：双二维码（提交申请 / 已入驻登录）+ 材料说明，可下载转发 -->
    <ManagerJoinPosterDialog
      ref="posterDialogRef"
      :join-url="joinUrl"
      :login-url="loginUrl"
      :invite-url="inviteUrl"
    />
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatDate } from '@promo/shared/utils/helpers'
import { saveBlob } from '@promo/shared'
import {
  downloadApplicationDocument,
  fetchManagerApplications,
  reviewManagerApplication,
  type AdminManagerApplication,
  type ManagerApplicationDocKind,
  type ManagerApplicationReviewAction,
  type ManagerApplicationStatus,
} from './api'
import { refreshManagerApplicationUnread } from './useApplicationUnread'
import ManagerJoinPosterDialog from './ManagerJoinPosterDialog.vue'
import { copyWithFallback } from './clipboard'

const loading = ref(false)
const list = ref<AdminManagerApplication[]>([])
const status = ref('pending')
const keyword = ref('')
const page = ref(1)
const pageSize = 20
const total = ref(0)

/** 对外分享的入驻申请表地址：生产与后台同域，开发可用 VITE_MANAGER_JOIN_URL 覆盖 */
const joinUrl = import.meta.env.VITE_MANAGER_JOIN_URL
  || `${window.location.origin}/manager/join`
/** 已入驻渠道经理的登录入口（经理端由 /manager/ 承载） */
const loginUrl = import.meta.env.VITE_MANAGER_LOGIN_URL
  || `${window.location.origin}/manager/login`
/** 邀请落地页：入驻说明 + 申请/登录双入口，可直接发给渠道经理 */
const inviteUrl = import.meta.env.VITE_MANAGER_INVITE_URL
  || `${window.location.origin}/manager/invite`

const formatTime = (value: string | null | undefined): string =>
  value ? formatDate(value, 'YYYY-MM-DD HH:mm') : '—'

const statusLabel = (value: ManagerApplicationStatus): string =>
  ({ pending: '待审核', approved: '已通过', rejected: '已驳回' })[value] || value

const statusTagType = (value: ManagerApplicationStatus): 'warning' | 'success' | 'info' =>
  ({ pending: 'warning', approved: 'success', rejected: 'info' } as const)[value] || 'info'

async function copyJoinUrl(): Promise<void> {
  const copied = await copyWithFallback(joinUrl)
  ElMessage[copied ? 'success' : 'warning'](copied ? '入驻申请表链接已复制' : '复制失败，请手动复制链接')
}

/** 海报弹窗组件句柄：首次打开时按当前链接生成二维码与海报 */
const posterDialogRef = ref<{ open: () => void } | null>(null)

const openPoster = (): void => {
  posterDialogRef.value?.open()
}

/** 邀请落地页在经理端，直接新窗口打开便于先自行核对文案 */
const openInvitePage = (): void => {
  window.open(inviteUrl, '_blank', 'noopener')
}

const loadList = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await fetchManagerApplications({
      status: status.value,
      keyword: keyword.value.trim() || undefined,
      page: page.value,
      pageSize,
    })
    list.value = result.list
    total.value = result.total
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载入驻申请失败'))
  } finally {
    loading.value = false
  }
}

const handleFilter = (): void => {
  page.value = 1
  void loadList()
}

// ---------- 证照预览与下载 ----------
const documentVisible = ref(false)
const documentLoading = ref(false)
const documentDownloading = ref(false)
const documentUrl = ref('')
const documentTitle = ref('证照预览')
const currentDocument = ref<{ row: AdminManagerApplication; kind: ManagerApplicationDocKind } | null>(null)

const releaseDocumentUrl = (): void => {
  if (documentUrl.value) URL.revokeObjectURL(documentUrl.value)
  documentUrl.value = ''
  currentDocument.value = null
}

const docLabel = (kind: ManagerApplicationDocKind): string =>
  kind === 'license' ? '营业执照' : '法人身份证头像页'

const openDocument = async (
  row: AdminManagerApplication,
  kind: ManagerApplicationDocKind
): Promise<void> => {
  releaseDocumentUrl()
  currentDocument.value = { row, kind }
  documentTitle.value = `${row.phoneMasked || row.id} · ${docLabel(kind)}`
  documentVisible.value = true
  documentLoading.value = true
  try {
    const blob = await downloadApplicationDocument(row.id, kind)
    documentUrl.value = URL.createObjectURL(blob)
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载证照失败'))
    documentVisible.value = false
  } finally {
    documentLoading.value = false
  }
}

const downloadCurrentDocument = async (): Promise<void> => {
  const target = currentDocument.value
  if (!target) return
  documentDownloading.value = true
  try {
    const blob = await downloadApplicationDocument(target.row.id, target.kind)
    const fileName = target.kind === 'license'
      ? target.row.licenseFileName || '营业执照'
      : target.row.idCardFileName || '法人身份证头像页'
    saveBlob(blob, fileName)
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '下载证照失败'))
  } finally {
    documentDownloading.value = false
  }
}

// ---------- 审核 ----------
const reviewVisible = ref(false)
const reviewSubmitting = ref(false)
const reviewRow = ref<AdminManagerApplication | null>(null)
const reviewAction = ref<ManagerApplicationReviewAction>('approve')
const reviewTeamName = ref('')
const reviewReason = ref('')

const openReview = (row: AdminManagerApplication, action: ManagerApplicationReviewAction): void => {
  reviewRow.value = row
  reviewAction.value = action
  reviewTeamName.value = row.teamName || ''
  reviewReason.value = ''
  reviewVisible.value = true
}

const confirmReview = async (): Promise<void> => {
  const row = reviewRow.value
  if (!row || reviewSubmitting.value) return
  if (reviewAction.value === 'reject' && !reviewReason.value.trim()) {
    ElMessage.warning('请填写驳回原因')
    return
  }

  reviewSubmitting.value = true
  try {
    const result = await reviewManagerApplication(row.id, reviewAction.value, {
      reason: reviewReason.value.trim(),
      teamName: reviewTeamName.value.trim(),
    })
    ElMessage.success(
      reviewAction.value === 'approve'
        ? `审核通过，已创建渠道「${result.teamName}」，该手机号可短信验证码登录`
        : '已驳回入驻申请'
    )
    reviewVisible.value = false
    await loadList()
    void refreshManagerApplicationUnread()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '审核失败'))
  } finally {
    reviewSubmitting.value = false
  }
}

onMounted(() => {
  void loadList()
  void refreshManagerApplicationUnread()
})
</script>

<style scoped>
.share-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  margin-bottom: 12px;
  border-radius: 8px;
  background: var(--el-fill-color-light);
}

.share-text {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  align-items: baseline;
  min-width: 0;
}

.share-label {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.share-link {
  color: var(--el-color-primary);
  font-size: 13px;
  word-break: break-all;
}

.share-actions {
  display: flex;
  flex-wrap: wrap;
  flex: none;
  gap: 8px;
}

.share-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.status-select {
  width: 120px;
}

.keyword-input {
  width: 260px;
}

.muted {
  color: var(--el-text-color-placeholder);
  font-size: 12px;
}

.remark {
  margin-top: 2px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  word-break: break-word;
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

.mobile-list {
  display: none;
}

.document-body {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 200px;
}

.document-image {
  max-width: 100%;
  max-height: 60vh;
  object-fit: contain;
  border-radius: 6px;
}

.review-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.review-summary {
  color: var(--el-text-color-primary);
  font-size: 14px;
}

.review-label {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.review-tip {
  color: var(--el-text-color-placeholder);
  font-size: 12px;
  line-height: 18px;
}

@media (max-width: 768px) {
  .desktop-only {
    display: none;
  }

  .status-select {
    width: 100px;
  }

  .keyword-input {
    flex: 1 1 160px;
    width: auto;
  }

  .mobile-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .application-card {
    padding: 12px;
    border-radius: 10px;
    background: var(--el-bg-color);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.06);
  }

  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .card-time {
    color: var(--el-text-color-placeholder);
    font-size: 12px;
  }

  .card-title {
    margin-top: 8px;
    color: var(--el-text-color-primary);
    font-size: 14px;
    line-height: 20px;
    word-break: break-word;
  }

  .card-meta {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: 6px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    word-break: break-word;
  }

  .card-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 10px;
  }
}
</style>
