<template>
  <!-- 订单记录列表（每页 10 条，底部翻页）；资金号/删除/券商备注已迁移到交单中心左滑操作 -->
  <div class="record-list">
    <!-- 检索结果条数：取服务端 total（全量匹配数），与分页、导出同一口径 -->
    <p
      v-if="showResultSummary"
      class="record-summary"
      role="status"
      aria-live="polite"
    >
      共筛选出 <span class="record-summary__count">{{ total }}</span> 条数据
    </p>
    <div class="record-items">
      <article
        v-for="record in records"
        :key="record.id"
        class="record-card"
      >
        <div class="record-left">
          <h4 class="record-title">
            {{ record.productName }} <van-tag
              v-if="record.optionLabel"
              type="primary"
              plain
              size="medium"
              style="vertical-align: middle; margin-left: 4px;"
            >
              {{ record.optionLabel }}
            </van-tag><van-tag
              v-if="record.isCompoundCode"
              type="warning"
              size="medium"
              style="vertical-align: middle; margin-left: 4px;"
            >
              复合码
            </van-tag><van-tag
              v-if="record.fundAccount"
              type="primary"
              plain
              size="medium"
              style="vertical-align: middle; margin-left: 4px;"
            >
              {{ record.fundAccount }}
            </van-tag><van-tag
              v-if="record.submitted && !record.received"
              type="warning"
              size="medium"
              style="vertical-align: middle; margin-left: 4px;"
            >
              已交单
            </van-tag><van-tag
              v-if="record.received"
              type="success"
              size="medium"
              style="vertical-align: middle; margin-left: 4px;"
            >
              已收单
            </van-tag><button
              v-if="isMergedOrder(record)"
              type="button"
              class="merged-tag"
              @click.stop="emit('show-merged', record)"
            >
              <van-tag
                type="success"
                size="medium"
                style="vertical-align: middle;"
              >
                {{ formatMergedOrderTag(record.mergedCount) }}
              </van-tag>
            </button>
          </h4>
          <div
            v-if="record.userName || record.userPhone"
            class="record-user-info"
          >
            <span v-if="record.userName">姓名：{{ record.userName }}</span>
            <span
              v-if="record.userPhone"
              style="margin-left: 8px;"
            >手机：{{ maskPhone(record.userPhone) }}</span>
          </div>
          <span class="record-time">{{ formatTime(record.createdAt) }}</span>
          <span
            v-if="record.remark"
            class="record-remark"
          >备注：{{ record.remark }}</span>
          <!-- 预付信息：比例取下单快照，金额区分已打款与待打款 -->
          <div
            v-if="prepayCardInfo(record.commission).ratioText || prepayCardInfo(record.commission).amountText"
            class="record-prepay"
          >
            <span
              v-if="prepayCardInfo(record.commission).ratioText"
              class="record-prepay__item"
            >预付比例 {{ prepayCardInfo(record.commission).ratioText }}</span>
            <span
              v-if="prepayCardInfo(record.commission).amountText"
              class="record-prepay__item"
              :class="prepayCardInfo(record.commission).pending
                ? 'record-prepay__item--pending'
                : 'record-prepay__item--paid'"
            >
              {{ prepayCardInfo(record.commission).pending ? '预付待打款' : '已预付' }}
              {{ prepayCardInfo(record.commission).amountText }}
            </span>
          </div>
          <span
            v-if="record.rejectReason"
            class="reject-reason"
          >驳回原因：{{ record.rejectReason }}</span>
        </div>
        <div class="record-right">
          <span
            class="record-price"
          >{{ formatMoney(Number(record.productPrice) || 0) }}</span>
          <van-tag
            :type="statusType(record.status)"
            size="medium"
            round
          >
            {{ statusLabel(record.status) }}
          </van-tag>
        </div>
      </article>
    </div>

    <!-- 首屏加载中 -->
    <van-loading
      v-if="loading && records.length === 0"
      class="record-loading"
      size="20"
      vertical
    >
      加载中...
    </van-loading>

    <!-- 加载失败：独立错误态，避免与「暂无做单记录」混淆 -->
    <van-empty
      v-if="!loading && error && records.length === 0"
      description="加载失败"
    >
      <van-button
        size="small"
        type="primary"
        plain
        @click="emit('retry')"
      >
        重新加载
      </van-button>
    </van-empty>

    <!-- 空状态：有检索条件时提示无匹配，并提供一键清空 -->
    <van-empty
      v-else-if="!loading && records.length === 0"
      :description="filtered ? '没有找到符合条件的记录' : '暂无做单记录'"
    >
      <van-button
        v-if="filtered"
        size="small"
        type="primary"
        plain
        @click="emit('clear-filters')"
      >
        清空筛选
      </van-button>
    </van-empty>

    <!-- 分页：每页 10 条 -->
    <div
      v-if="total > pageSize"
      class="record-pager"
    >
      <span class="record-pager__hint">共 {{ total }} 条</span>
      <van-pagination
        :model-value="page"
        :total-items="total"
        :items-per-page="pageSize"
        @update:model-value="onPageChange"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { formatMoney } from '@promo/shared/utils/helpers'
import { isMergedOrder, formatMergedOrderTag } from '@promo/shared/utils/constants'
import { statusType, statusLabel, formatTime, maskPhone, prepayCardInfo } from '../utils'
import type { Order } from '@promo/shared/types'

const props = defineProps<{
  records: Order[]
  loading: boolean
  error?: boolean
  page: number
  total: number
  pageSize: number
  /** 是否处于检索状态：决定空态文案与「清空筛选」入口 */
  filtered?: boolean
}>()

const emit = defineEmits<{
  'page-change': [page: number]
  retry: []
  'show-merged': [record: Order]
  'clear-filters': []
}>()

// 翻页：交给父组件按页码拉取，避免重复触发当前页
const onPageChange = (target: number) => {
  if (target === props.page) return
  emit('page-change', target)
}

// 结果条数：仅有检索条件、加载完成、无错误且确有结果时展示，
// 避免与「加载中」「加载失败」「没有找到符合条件的记录」互相矛盾
const showResultSummary = computed(
  () => props.filtered === true && !props.loading && !props.error && props.total > 0
)
</script>

<style scoped lang="scss">
// 记录列表
.record-list {
  padding: 8px 14px 0;
}

.record-items {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

// 首屏加载中
.record-loading {
  padding: 28px 0 12px;
}

// 检索结果条数：紧贴列表上方，窄屏下保持单行，数字不换行
.record-summary {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;

  &__count {
    font-weight: 650;
    color: var(--brand-deep);
    font-variant-numeric: tabular-nums;
  }
}

// 分页条：左侧总数，右侧 Vant 分页器（与移动端列表惯用形态一致）
.record-pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  // 底部留白与交单中心同一口径
  padding: 6px 2px var(--list-bottom-gap);

  &__hint {
    flex-shrink: 0;
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
  }

  :deep(.van-pagination) {
    flex: 1;
    min-width: 0;
    justify-content: flex-end;
  }

  :deep(.van-pagination__item) {
    min-width: 30px;
    height: 30px;
    font-size: 13px;
  }
}

.record-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background-color: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--swipe-radius);
  padding: 12px 14px;
}

.record-left {
  flex: 1;
  min-width: 0;
}

.record-title {
  font-size: 13px;
  font-weight: 650;
  color: var(--ink);
  margin-bottom: 5px;
  line-height: 1.5;
  word-break: break-all;
}

.record-user-info {
  font-size: 11px;
  color: var(--muted);
  margin-bottom: 4px;
}

.record-time {
  font-size: 10.5px;
  color: var(--faint);
  display: block;
  margin-bottom: 2px;
}

// 收单备注：管理后台为复合码订单补充的子任务名称，隶属该条做单数据
.record-remark {
  font-size: 11px;
  color: var(--muted);
  display: block;
  margin-top: 2px;
  word-break: break-all;
}

// 预付信息：整行独占，空间不足时在两项之间换行，单项不折行、不截断
.record-prepay {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 10px;
  margin-top: 3px;
  font-size: 11px;
  color: var(--muted);
  line-height: 1.5;

  &__item {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  &__item--paid {
    color: var(--success);
  }

  &__item--pending {
    color: var(--warn);
  }
}

.reject-reason {
  font-size: 11px;
  color: var(--danger);
  display: block;
  margin-top: 4px;
}

.record-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  flex-shrink: 0;
  margin-left: 12px;
}

.record-price {
  font-size: 15px;
  font-weight: 750;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

// 「已合并去重」标签可点击：保留 van-tag 视觉，按钮只做点击热区
.merged-tag {
  display: inline-flex;
  vertical-align: middle;
  padding: 0;
  margin-left: 4px;
  font: inherit;
  line-height: 1;
  color: inherit;
  cursor: pointer;
  background: none;
  border: 0;

  &:focus-visible {
    outline: 2px solid #07c160;
    outline-offset: 2px;
    border-radius: 4px;
  }
}
</style>
