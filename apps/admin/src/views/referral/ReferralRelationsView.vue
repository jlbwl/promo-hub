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
        <h3>关系与风控</h3>
        <p>邀请关系状态、节点进度与冻结处置；手机号已脱敏，冻结仅阻止后续分成。</p>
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
      <el-input
        v-model="keyword"
        class="keyword-input"
        placeholder="关系ID / 用户ID / 姓名 / 手机号"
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
    </div>

    <el-table
      v-loading="loading"
      :data="list"
      row-key="id"
      class="desktop-only"
    >
      <el-table-column
        label="邀请人"
        min-width="170"
      >
        <template #default="{ row }">
          <div>{{ row.inviterName || '—' }}</div>
          <div class="muted">
            {{ row.inviterPhoneMasked || '—' }} · {{ row.inviterId }}
          </div>
        </template>
      </el-table-column>
      <el-table-column
        label="被邀请人"
        min-width="170"
      >
        <template #default="{ row }">
          <div>{{ row.inviteeName || '—' }}</div>
          <div class="muted">
            {{ row.inviteePhoneMasked || '—' }} · {{ row.inviteeId }}
          </div>
        </template>
      </el-table-column>
      <el-table-column
        label="关系状态"
        width="100"
      >
        <template #default="{ row }">
          <el-tag
            size="small"
            :type="RELATION_STATUS_TAGS[row.status] || 'info'"
          >
            {{ RELATION_STATUS_LABELS[row.status] || row.status }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column
        label="节点进度"
        min-width="190"
      >
        <template #default="{ row }">
          <div class="progress-line">
            节点 1：{{ NODE1_LABELS[row.node1Status] || row.node1Status }}
          </div>
          <div class="progress-line">
            节点 2：{{ NODE2_LABELS[row.node2Status] || row.node2Status }} ·
            观察期：{{ OBSERVE_LABELS[row.observeStatus] || row.observeStatus }}
          </div>
        </template>
      </el-table-column>
      <el-table-column
        label="绑定时间"
        width="150"
      >
        <template #default="{ row }">
          {{ formatTime(row.boundAt) }}
        </template>
      </el-table-column>
      <el-table-column
        label="异常原因"
        min-width="180"
      >
        <template #default="{ row }">
          <span class="muted">{{ row.abnormalReason || '—' }}</span>
        </template>
      </el-table-column>
      <el-table-column
        label="操作"
        width="100"
        fixed="right"
      >
        <template #default="{ row }">
          <el-button
            v-if="row.status === 'active'"
            link
            type="danger"
            @click="handleFreeze(row)"
          >
            冻结
          </el-button>
          <el-button
            v-else-if="row.status === 'frozen'"
            link
            type="success"
            @click="handleUnfreeze(row)"
          >
            解冻
          </el-button>
          <span
            v-else
            class="muted"
          >—</span>
        </template>
      </el-table-column>
      <template #empty>
        <div class="empty">
          没有符合条件的邀请关系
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
        class="relation-card"
      >
        <div class="card-head">
          <el-tag
            size="small"
            :type="RELATION_STATUS_TAGS[row.status] || 'info'"
          >
            {{ RELATION_STATUS_LABELS[row.status] || row.status }}
          </el-tag>
          <span class="card-time">{{ formatTime(row.boundAt) }}</span>
        </div>
        <div class="card-line">
          邀请人：{{ row.inviterName || '—' }} · {{ row.inviterPhoneMasked || '—' }}
        </div>
        <div class="card-line">
          被邀请人：{{ row.inviteeName || '—' }} · {{ row.inviteePhoneMasked || '—' }}
        </div>
        <div class="card-line muted">
          节点 1：{{ NODE1_LABELS[row.node1Status] || row.node1Status }} · 节点 2：
          {{ NODE2_LABELS[row.node2Status] || row.node2Status }} · 观察期：
          {{ OBSERVE_LABELS[row.observeStatus] || row.observeStatus }}
        </div>
        <div
          v-if="row.abnormalReason"
          class="card-line danger-text"
        >
          异常：{{ row.abnormalReason }}
        </div>
        <div class="card-actions">
          <el-button
            v-if="row.status === 'active'"
            size="small"
            type="danger"
            @click="handleFreeze(row)"
          >
            冻结
          </el-button>
          <el-button
            v-else-if="row.status === 'frozen'"
            size="small"
            type="success"
            @click="handleUnfreeze(row)"
          >
            解冻
          </el-button>
        </div>
      </article>
      <div
        v-if="!loading && list.length === 0"
        class="empty"
      >
        没有符合条件的邀请关系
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
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import { ElMessage, ElMessageBox } from 'element-plus'
import { formatTime } from '@promo/shared/utils/helpers'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { fetchRelations, freezeRelation, unfreezeRelation, type ReferralRelation } from './api'
import {
  NODE1_LABELS,
  NODE2_LABELS,
  OBSERVE_LABELS,
  RELATION_STATUS_LABELS,
  RELATION_STATUS_TAGS,
} from './utils'

const STATUS_OPTIONS = [
  { label: '全部状态', value: '' },
  { label: '待实名', value: 'pending_verify' },
  { label: '生效中', value: 'active' },
  { label: '已冻结', value: 'frozen' },
  { label: '无效', value: 'invalid' },
]

const loading = ref(false)
const list = ref<ReferralRelation[]>([])
const status = ref('')
const keyword = ref('')
const page = ref(1)
const pageSize = 20
const total = ref(0)

const loadList = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await fetchRelations({
      status: status.value || undefined,
      keyword: keyword.value.trim() || undefined,
      page: page.value,
      pageSize,
    })
    list.value = result.list
    total.value = result.total
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载邀请关系失败'))
  } finally {
    loading.value = false
  }
}

const handleFilter = (): void => {
  page.value = 1
  void loadList()
}

const handleFreeze = async (row: ReferralRelation): Promise<void> => {
  try {
    const { value } = await ElMessageBox.prompt(
      '冻结后该邀请关系不再产生订单分成，已入账金额不回退。请填写冻结原因：',
      '冻结邀请关系',
      {
        inputPlaceholder: '如：异常刷单',
        inputPattern: /^.{2,500}$/,
        inputErrorMessage: '原因需为 2~500 个字符',
        confirmButtonText: '确认冻结',
        confirmButtonClass: 'el-button--danger',
      }
    )
    await freezeRelation(row.id, value.trim())
    ElMessage.success('关系已冻结')
    await loadList()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getErrorMessage(error, '冻结失败'))
  }
}

const handleUnfreeze = async (row: ReferralRelation): Promise<void> => {
  try {
    await ElMessageBox.confirm('解冻后恢复该关系的后续订单分成，确认解冻？', '解冻邀请关系', {
      confirmButtonText: '确认解冻',
      type: 'warning',
    })
    await unfreezeRelation(row.id)
    ElMessage.success('关系已解冻')
    await loadList()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getErrorMessage(error, '解冻失败'))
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
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.status-select {
  width: 140px;
}

.keyword-input {
  width: 280px;
}

.muted {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.danger-text {
  color: var(--el-color-danger);
}

.progress-line {
  font-size: 12px;
  line-height: 18px;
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

  .keyword-input {
    flex: 1 1 160px;
    width: auto;
  }

  .mobile-list {
    display: block;
  }

  .relation-card {
    padding: 12px;
    background: #fff;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
    box-shadow: 0 1px 4px rgb(0 0 0 / 4%);
  }

  .relation-card + .relation-card {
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
    margin-top: 10px;
    text-align: right;
  }
}
</style>