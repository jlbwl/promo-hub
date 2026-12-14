<template>
  <div
    class="submission-page"
    :class="{ 'has-submit-bar': showSubmitBar }"
  >
    <!-- 顶部主视觉：与收藏 / 我的等页面同款浅色背景标题栏 -->
    <header class="submission-mast">
      <div class="mast-inner">
        <div class="title-row">
          <h1>交单中心</h1>
          <UsageGuideButton v-bind="SUBMISSION_USAGE_GUIDE" />
        </div>
        <p
          v-if="activeTab === 'unsubmitted'"
          class="shelf-life-tip"
        >
          超过 3 天未交单的待审核订单将自动废弃进回收站
        </p>
      </div>
    </header>

    <!-- 筛选区第一行：状态页签（与佣金页状态胶囊同一形态，带实时计数） -->
    <div class="status-bar">
      <div class="status-inner">
        <CategoryList
          :categories="tabCategories"
          :active-category="activeTab"
          @select="onSelectTab"
        />
      </div>

      <!-- 已收单：服务端模糊搜索（姓名/手机号/产品/订单号），覆盖全部已收单而非当前页 -->
      <div
        v-if="activeTab === 'received'"
        class="search-inner"
      >
        <van-search
          :model-value="receivedKeyword"
          shape="round"
          clearable
          placeholder="搜索姓名 / 手机号 / 产品 / 订单号"
          @update:model-value="setReceivedKeyword"
        />
      </div>

      <!-- 待交单 / 待收单：分组维度切换（全量加载后在前端分组，无分页） -->
      <div
        v-if="activeTab !== 'received'"
        class="groupby-inner"
      >
        <span class="groupby-label">分组</span>
        <div
          class="filter-chips"
          role="group"
          aria-label="列表分组"
        >
          <button
            type="button"
            :class="{ active: groupBy === 'customer' }"
            :aria-pressed="groupBy === 'customer'"
            @click="setGroupBy('customer')"
          >
            姓名+手机号
          </button>
          <button
            type="button"
            :class="{ active: groupBy === 'product' }"
            :aria-pressed="groupBy === 'product'"
            @click="setGroupBy('product')"
          >
            产品名称
          </button>
        </div>
      </div>

      <!-- 筛选区：交单日期（弱化样式），仅待收单 / 已收单可用，待交单没有交单时间 -->
      <div
        v-if="activeTab !== 'unsubmitted'"
        class="date-inner"
      >
        <button
          type="button"
          class="date-trigger"
          aria-label="选择交单日期"
          @click="showDatePopup = true"
        >
          <van-icon name="calendar-o" />
          <span class="date-trigger-text">{{ submittedDate || '全部日期' }}</span>
          <van-icon
            name="arrow-down"
            class="date-trigger-arrow"
          />
        </button>

        <div class="filter-chips">
          <button
            type="button"
            :class="{ active: !submittedDate }"
            @click="setSubmittedDate('')"
          >
            全部
          </button>
          <button
            type="button"
            :class="{ active: submittedDate === todayStr }"
            @click="setSubmittedDate(todayStr)"
          >
            今天
          </button>
          <button
            type="button"
            :class="{ active: submittedDate === yesterdayStr }"
            @click="setSubmittedDate(yesterdayStr)"
          >
            昨天
          </button>
        </div>
      </div>
    </div>

    <van-pull-refresh
      v-model="refreshing"
      @refresh="refreshData"
    >
      <!-- 数据汇总栏：随页签与日期条件联动，加载中 / 加载失败时不显示（面板内已有对应占位） -->
      <div
        v-if="filterSummary.visible"
        class="filter-summary"
      >
        <span class="filter-summary-text">
          <template v-if="filterSummary.total > 0">
            共筛选出 <span class="filter-summary-count">{{ filterSummary.total }}</span> 条记录
          </template>
          <template v-else>
            暂无数据
          </template>
        </span>
        <van-button
          class="filter-summary-export"
          size="mini"
          plain
          type="primary"
          icon="down"
          :loading="exporting"
          :disabled="filterSummary.total === 0"
          @click="exportFilteredOrders"
        >
          导出 Excel
        </van-button>
      </div>

      <!-- ============ 待交单：分组汇总 + 排除式勾选 ============ -->
      <div
        v-if="activeTab === 'unsubmitted'"
        class="tab-panel"
      >
        <van-loading
          v-if="unsubmittedLoading && unsubmittedOrders.length === 0"
          class="panel-loading"
          size="20"
          vertical
        >
          加载中...
        </van-loading>

        <van-empty
          v-else-if="unsubmittedError && unsubmittedOrders.length === 0"
          description="加载失败"
        >
          <van-button
            size="small"
            type="primary"
            plain
            @click="retryCurrent"
          >
            重试
          </van-button>
        </van-empty>

        <van-empty
          v-else-if="unsubmittedGroups.length === 0"
          description="暂无待交单的订单"
        />

        <div
          v-else
          class="group-list"
        >
          <p
            v-if="unsubmittedTruncated"
            class="limit-hint"
          >
            待交单数据较多，仅展示前 {{ unsubmittedOrders.length }} 条，请先交单后再刷新
          </p>
          <section
            v-for="group in unsubmittedGroups"
            :key="group.key"
            class="group-card"
          >
            <button
              type="button"
              class="group-header"
              @click="toggleGroupExpand('unsubmitted', group.key)"
            >
              <div class="group-title">
                <span class="group-product">{{ group.title }}</span>
                <span
                  v-if="group.phone"
                  class="group-phone"
                >{{ maskPhone(group.phone) }}</span>
              </div>
              <div class="group-meta">
                <span class="group-count">× {{ group.orders.length }} 单</span>
                <span
                  v-if="groupSelectedCount(group) < group.orders.length"
                  class="group-excluded"
                >排除 {{ group.orders.length - groupSelectedCount(group) }}</span>
                <van-icon
                  :name="isGroupExpanded('unsubmitted', group.key) ? 'arrow-up' : 'arrow-down'"
                  class="group-arrow"
                />
              </div>
            </button>

            <div
              v-if="isGroupExpanded('unsubmitted', group.key)"
              class="group-detail"
            >
              <div
                v-for="order in group.orders"
                :key="order.id"
                class="detail-row"
              >
                <button
                  type="button"
                  class="exclude-toggle"
                  :class="{ excluded: isExcluded(order.id) }"
                  :aria-pressed="!isExcluded(order.id)"
                  :aria-label="`${order.userName || '该单'} ${isExcluded(order.id) ? '已排除，点击恢复交单' : '已选中交单，点击排除'}`"
                  @click="toggleExclude(order.id)"
                >
                  <van-icon :name="isExcluded(order.id) ? 'close' : 'checked'" />
                </button>
                <div class="detail-info">
                  <span class="detail-customer">
                    {{ order.userName || '-' }}
                    <span
                      v-if="order.userPhone"
                      class="detail-phone"
                    >{{ maskPhone(order.userPhone) }}</span>
                  </span>
                  <span
                    v-if="groupBy === 'customer'"
                    class="detail-product"
                  >
                    {{ order.productName || '未命名产品' }}<template v-if="order.optionLabel"> · {{ order.optionLabel }}</template>
                  </span>
                  <span class="detail-time">{{ formatTime(order.createdAt) }}</span>
                </div>
                <span
                  class="detail-state"
                  :class="{ excluded: isExcluded(order.id) }"
                >{{ isExcluded(order.id) ? '已排除' : '已选中' }}</span>
              </div>
            </div>
          </section>
        </div>
      </div>

      <!-- ============ 待收单：已交单待平台收单，可撤回 ============ -->
      <div
        v-else-if="activeTab === 'pendingReceipt'"
        class="tab-panel"
      >
        <van-loading
          v-if="pendingReceiptState.loading && pendingReceiptState.list.length === 0"
          class="panel-loading"
          size="20"
          vertical
        >
          加载中...
        </van-loading>

        <van-empty
          v-else-if="pendingReceiptState.error && pendingReceiptState.list.length === 0"
          description="加载失败"
        >
          <van-button
            size="small"
            type="primary"
            plain
            @click="retryCurrent"
          >
            重试
          </van-button>
        </van-empty>

        <van-empty
          v-else-if="pendingReceiptGroups.length === 0"
          description="暂无待收单的订单"
        />

        <div
          v-else
          class="group-list"
        >
          <p
            v-if="pendingReceiptTruncated"
            class="limit-hint"
          >
            待收单数据较多，仅展示前 {{ pendingReceiptState.list.length }} 条，请用交单日期缩小范围
          </p>
          <section
            v-for="group in pendingReceiptGroups"
            :key="group.key"
            class="group-card"
          >
            <button
              type="button"
              class="group-header"
              @click="toggleGroupExpand('pendingReceipt', group.key)"
            >
              <div class="group-title">
                <span class="group-product">{{ group.title }}</span>
                <span
                  v-if="group.phone"
                  class="group-phone"
                >{{ maskPhone(group.phone) }}</span>
              </div>
              <div class="group-meta">
                <span class="group-count">× {{ group.orders.length }} 单</span>
                <van-icon
                  :name="isGroupExpanded('pendingReceipt', group.key) ? 'arrow-up' : 'arrow-down'"
                  class="group-arrow"
                />
              </div>
            </button>

            <div
              v-if="isGroupExpanded('pendingReceipt', group.key)"
              class="group-detail"
            >
              <div
                v-for="order in group.orders"
                :key="order.id"
                class="detail-row receipt-row"
              >
                <div class="detail-info">
                  <span class="detail-customer">
                    {{ order.userName || '-' }}
                    <span
                      v-if="order.userPhone"
                      class="detail-phone"
                    >{{ maskPhone(order.userPhone) }}</span>
                  </span>
                  <span class="detail-time">
                    {{ order.productName || '-' }}<template v-if="order.optionLabel"> · {{ order.optionLabel }}</template>
                  </span>
                  <span class="detail-time">交单：{{ formatTime(order.submittedAt) || '交单时间未知' }}</span>
                </div>
                <div class="receipt-side">
                  <span class="card-price">{{ formatMoney(Number(order.productPrice) || 0) }}</span>
                  <van-button
                    size="small"
                    type="warning"
                    plain
                    @click="unsubmitOrder(order)"
                  >
                    撤回
                  </van-button>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>

      <!-- ============ 已收单：只读对账 ============ -->
      <div
        v-else
        class="tab-panel"
      >
        <van-loading
          v-if="receivedState.loading && receivedState.list.length === 0"
          class="panel-loading"
          size="20"
          vertical
        >
          加载中...
        </van-loading>

        <van-empty
          v-else-if="receivedState.error && receivedState.list.length === 0"
          description="加载失败"
        >
          <van-button
            size="small"
            type="primary"
            plain
            @click="retryCurrent"
          >
            重试
          </van-button>
        </van-empty>

        <van-empty
          v-else-if="receivedState.list.length === 0"
          :description="receivedKeyword ? '未找到匹配的已收单记录' : '暂无已收单的订单'"
        />

        <template v-else>
          <article
            v-for="order in receivedState.list"
            :key="order.id"
            class="order-card"
          >
            <div class="card-main">
              <h4 class="card-title">
                {{ order.productName || '-' }}
                <van-tag
                  v-if="order.optionLabel"
                  type="primary"
                  plain
                  size="medium"
                >
                  {{ order.optionLabel }}
                </van-tag>
              </h4>
              <span class="card-time">收单时间：{{ formatTime(order.receivedAt || '') }}</span>
              <span class="card-time">交单时间：{{ formatTime(order.submittedAt) || '交单时间未知' }}</span>
              <span class="card-customer">
                {{ order.userName || '-' }}
                <span v-if="order.userPhone">{{ maskPhone(order.userPhone) }}</span>
              </span>
            </div>
            <div class="card-side">
              <span class="card-price">{{ formatMoney(Number(order.productPrice) || 0) }}</span>
              <van-tag
                :type="statusType(order.status)"
                size="medium"
                round
              >
                {{ statusLabel(order.status) }}
              </van-tag>
            </div>
          </article>

          <van-pagination
            v-if="receivedState.total > 10"
            :model-value="receivedState.page"
            :total-items="receivedState.total"
            :items-per-page="10"
            mode="simple"
            @change="changeListPage('received', $event)"
          />
        </template>
      </div>
    </van-pull-refresh>

    <!-- 交单日期日历：直接使用 Calendar 自带的弹出层（poppable），
         不能再套 van-popup，否则 Calendar 自身 show=false 会导致弹层内容为空 -->
    <van-calendar
      v-model:show="showDatePopup"
      :default-date="calendarDefaultDate"
      :min-date="calendarMinDate"
      :max-date="calendarMaxDate"
      title="选择交单日期"
      teleport="body"
      @confirm="onDateConfirm"
    />

    <!-- 复合码备注弹窗：只负责保存备注/排除，交单仍回交单中心点「一键交单」 -->
    <van-popup
      v-model:show="remarkDialogVisible"
      position="bottom"
      round
      teleport="body"
      :close-on-click-overlay="false"
      class="remark-popup"
    >
      <div class="remark-popup-head">
        <h3>填写复合码备注</h3>
        <p>
          共 {{ compoundOrdersToRemark.length }} 单复合码产品，请逐条填写子任务名称；
          保存后未填写的将自动排除，可回到交单中心再次点击「一键交单」。
        </p>
      </div>

      <div class="remark-popup-list">
        <div
          v-for="order in compoundOrdersToRemark"
          :key="order.id"
          class="remark-item"
        >
          <div class="remark-item-head">
            <span class="remark-item-name">{{ order.userName || '-' }}</span>
            <span
              v-if="order.userPhone"
              class="remark-item-phone"
            >{{ maskPhone(order.userPhone) }}</span>
            <span class="remark-item-time">{{ formatTime(order.createdAt) }}</span>
          </div>
          <div class="remark-item-product">
            {{ order.productName || '-' }}
            <span v-if="order.optionLabel">· {{ order.optionLabel }}</span>
          </div>
          <van-field
            v-model="compoundRemarks[order.id]"
            class="remark-item-input"
            type="textarea"
            rows="2"
            autosize
            maxlength="500"
            placeholder="填写复合码子任务名称/备注"
          />
        </div>
      </div>

      <footer class="remark-popup-foot">
        <van-button
          block
          plain
          @click="goToGroupSubmission"
        >
          去交单群交单
        </van-button>
        <van-button
          block
          type="primary"
          :loading="savingRemarks"
          @click="saveCompoundRemarks"
        >
          保存备注
        </van-button>
      </footer>
    </van-popup>

    <!-- 待交单底部操作栏：已选计数 + 一键交单（安全区适配） -->
    <footer
      v-if="showSubmitBar"
      class="submit-bar"
    >
      <span class="submit-count">已选 {{ selectedCount }} 单</span>
      <van-button
        type="primary"
        round
        block
        :loading="submitting"
        :disabled="selectedCount <= 0"
        @click="submitAll"
      >
        一键交单
      </van-button>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import CategoryList from '../components/CategoryList.vue'
import UsageGuideButton from '../components/UsageGuideButton.vue'
import { SUBMISSION_USAGE_GUIDE } from '../components/usageGuides'
import { useSubmission } from './submission/composables/useSubmission'
import { formatMoney } from '@promo/shared/utils/helpers'
import { formatTime, maskPhone, statusType, statusLabel } from './commission/utils'

const {
  activeTab,
  summary,
  refreshing,
  unsubmittedOrders,
  unsubmittedLoading,
  unsubmittedError,
  unsubmittedGroups,
  selectedCount,
  submitting,
  isExcluded,
  toggleExclude,
  toggleGroupExpand,
  isGroupExpanded,
  groupSelectedCount,
  submitAll,
  groupBy,
  setGroupBy,
  unsubmittedTruncated,
  compoundOrdersToRemark,
  remarkDialogVisible,
  compoundRemarks,
  savingRemarks,
  saveCompoundRemarks,
  goToGroupSubmission,
  pendingReceiptState,
  pendingReceiptGroups,
  pendingReceiptTruncated,
  receivedState,
  receivedKeyword,
  setReceivedKeyword,
  submittedDate,
  setSubmittedDate,
  exporting,
  exportFilteredOrders,
  changeListPage,
  unsubmitOrder,
  selectTab,
  refreshData,
  retryCurrent,
} = useSubmission()

// ============ 交单日期筛选 ============
const showDatePopup = ref(false)

/** 本地日历日期串（YYYY-MM-DD）：不能用 toISOString，避免 UTC 偏移导致日期前后错一天 */
const formatLocalDate = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const todayStr = computed(() => formatLocalDate(new Date()))
const yesterdayStr = computed(() => {
  const date = new Date()
  date.setDate(date.getDate() - 1)
  return formatLocalDate(date)
})
const calendarDefaultDate = computed(() =>
  submittedDate.value ? new Date(`${submittedDate.value}T00:00:00`) : new Date()
)
// 交单中心上线时间在 2026 年，留足两年历史区间；未来日期不可选
const calendarMinDate = computed(() => new Date(new Date().getFullYear() - 2, 0, 1))
const calendarMaxDate = computed(() => new Date())

const onDateConfirm = (date: Date | Date[]): void => {
  const picked = Array.isArray(date) ? date[0] : date
  if (!picked) return
  setSubmittedDate(formatLocalDate(picked))
  showDatePopup.value = false
}

// 底部交单操作栏：仅待交单页签且有分组时出现，页面只为它预留底部高度
const showSubmitBar = computed(() =>
  activeTab.value === 'unsubmitted' && unsubmittedGroups.value.length > 0
)

// ============ 数据汇总栏 ============
// 仅待收单 / 已收单显示：待交单没有交单时间、不参与日期筛选，整栏隐藏，
// 列表随 v-if 自动向上对齐，不留空白。
// 待收单 / 已收单的 total 由服务端按当前日期条件返回，天然带筛选口径。
// 首屏加载中或加载失败时隐藏汇总栏，避免与面板内的加载 / 重试占位重复。
const filterSummary = computed(() => {
  if (activeTab.value === 'unsubmitted') return { visible: false, total: 0 }
  const state = activeTab.value === 'pendingReceipt' ? pendingReceiptState : receivedState
  const busy = state.loading && state.list.length === 0
  return { visible: !busy && !state.error, total: state.total }
})

// 页签胶囊：名称带实时计数
const tabCategories = computed(() => [
  { id: 'unsubmitted', name: `待交单 ${summary.unsubmitted}`, value: 'unsubmitted' },
  { id: 'pendingReceipt', name: `待收单 ${summary.pendingReceipt}`, value: 'pendingReceipt' },
  { id: 'received', name: `已收单 ${summary.received}`, value: 'received' },
])

// CategoryList 抛出的是字符串 id，这里收敛到页签联合类型
const onSelectTab = (id: string) => {
  selectTab(id as 'unsubmitted' | 'pendingReceipt' | 'received')
}
</script>

<style scoped lang="scss">
.submission-page {
  min-height: 100%;
  background: var(--paper);

  // 仅底部操作栏出现时为其预留高度，其他页签不额外留白
  &.has-submit-bar {
    padding-bottom: 96px;
  }
}

// 顶部主视觉：沿用收藏 / 我的等页面的浅色渐变、斜纹与字号规范
.submission-mast {
  position: relative;
  overflow: hidden;
  padding: 16px 14px 14px;
  background: var(--mast);
  border-bottom: 1px solid var(--mast-bottom);
  color: var(--mast-ink);

  &::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: repeating-linear-gradient(
      96deg,
      var(--stripe) 0 1px,
      transparent 1px 7px
    );
  }
}

.mast-inner {
  position: relative;
  z-index: 1;
}

.title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;

  h1 {
    margin: 0;
    font-size: var(--fs-display);
    font-weight: 650;
    letter-spacing: 0.01em;
    color: var(--mast-ink);
  }
}

.shelf-life-tip {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--mast-muted);
}

.status-bar {
  position: sticky;
  top: 0;
  z-index: 5;
  background: var(--paper);
}

// ============ 筛选区第二行：交单日期筛选（字号缩小、颜色弱化，与页签行拉开间距） ============
.date-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 12px 0;
  padding: 0 14px;
}

.date-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1;
  cursor: pointer;

  .date-trigger-text {
    font-weight: 600;
  }

  .date-trigger-arrow {
    font-size: 11px;
    color: var(--muted);
  }
}

// 分组维度切换行：仅待交单 / 待收单显示，与日期筛选行同一水平留白
.groupby-inner {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 12px 0;
  padding: 0 14px;

  .groupby-label {
    flex: 0 0 auto;
    font-size: 11.5px;
    color: var(--muted);
  }
}

// 已收单搜索行：占满整行，避免和日期胶囊挤在一起
.search-inner {
  margin: 8px 0 0;

  :deep(.van-search) {
    padding: 0 8px;
    background: transparent;
  }

  :deep(.van-search__content) {
    background: var(--mast-chip-bg);
  }
}

.filter-chips {
  display: flex;
  align-items: center;
  gap: 6px;

  button {
    height: 24px;
    padding: 0 9px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: transparent;
    color: var(--muted);
    font-size: 11.5px;
    line-height: 1;
    cursor: pointer;

    &.active {
      border-color: var(--brand);
      background: var(--brand);
      color: #fff;
      font-weight: 650;
    }
  }
}

// ============ 数据汇总栏：筛选区与列表之间的轻量提示条 ============
.filter-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 0 14px 10px;
  padding: 7px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--mast-chip-bg);
  font-size: 12px;
  line-height: 1.4;
  color: var(--muted);

  .filter-summary-text {
    flex: 1;
    min-width: 0;
  }

  .filter-summary-count {
    font-weight: 650;
    color: var(--brand-deep);
  }

  .filter-summary-export {
    flex-shrink: 0;
  }
}

.tab-panel {
  padding: 4px 14px var(--list-bottom-gap);
}

.panel-loading {
  display: flex;
  justify-content: center;
  padding: 48px 0;
}

// ============ 待交单分组卡片 ============
.group-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.group-card {
  background: #fff;
  border-radius: 12px;
  overflow: hidden;
  box-shadow: 0 4px 16px -14px rgba(80, 60, 35, 0.35);
}

.group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 14px;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;

  .group-title {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;

    .group-product {
      font-size: 15px;
      font-weight: 600;
      color: var(--mast-ink);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .group-phone {
      flex: 0 0 auto;
      font-size: 11.5px;
      color: var(--muted);
    }
  }

  .group-meta {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 8px;

    .group-count {
      font-size: 13px;
      font-weight: 600;
      color: var(--brand-deep);
    }

    .group-excluded {
      font-size: 11px;
      color: var(--muted);
    }

    .group-arrow {
      color: var(--muted);
    }
  }
}

.group-detail {
  border-top: 1px solid var(--line);
}

.detail-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;

  & + .detail-row {
    border-top: 1px dashed var(--line);
  }

  .exclude-toggle {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border: none;
    border-radius: 50%;
    background: var(--brand);
    color: #fff;
    font-size: 15px;
    cursor: pointer;

    &.excluded {
      background: transparent;
      border: 1px solid var(--line);
      color: var(--muted);
    }
  }

  .detail-info {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;

    .detail-customer {
      font-size: 13.5px;
      color: var(--mast-ink);

      .detail-phone {
        margin-left: 8px;
        color: var(--muted);
        font-size: 12.5px;
      }
    }

    .detail-time {
      font-size: 11.5px;
      color: var(--muted);
    }

    // 按姓名+手机号分组时，行内补充产品名称，避免看不出对应哪个产品
    .detail-product {
      overflow: hidden;
      font-size: 12.5px;
      color: var(--mast-ink);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }

  .detail-state {
    flex: 0 0 auto;
    // 固定占位，保证「已选中 / 已排除」切换时右侧不抖动
    min-width: 48px;
    text-align: right;
    font-size: 12px;
    color: var(--brand-deep);

    &.excluded {
      color: var(--muted);
    }
  }
}

// 全量拉取触达上限时的提示条：明确告知只展示前 N 条
.limit-hint {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid #f3d9b5;
  border-radius: 8px;
  background: #fdf6ec;
  color: #a66a1f;
  font-size: 12px;
  line-height: 1.5;
}

// 待收单明细行：右侧金额 + 撤回
.receipt-row {
  .receipt-side {
    display: flex;
    flex: 0 0 auto;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;

    .card-price {
      font-size: 14px;
      font-weight: 650;
      color: var(--brand-deep);
    }
  }
}

// ============ 已收单卡片 ============
.order-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 14px;
  margin-bottom: 10px;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 4px 16px -14px rgba(80, 60, 35, 0.35);

  .card-main {
    min-width: 0;

    .card-title {
      margin: 0 0 6px;
      font-size: 15px;
      font-weight: 600;
      color: var(--mast-ink);
    }

    .card-time,
    .card-customer {
      display: block;
      font-size: 12px;
      color: var(--muted);
      line-height: 1.7;
    }
  }

  .card-side {
    display: flex;
    flex: 0 0 auto;
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;

    .card-price {
      font-size: 15px;
      font-weight: 650;
      color: var(--brand-deep);
    }
  }
}

// ============ 底部交单操作栏 ============
.submit-bar {
  position: fixed;
  right: 0;
  // 避让底部 Tabbar：与收藏页批量操作栏同一口径，贴在其上方
  bottom: calc(var(--van-tabbar-height) + env(safe-area-inset-bottom));
  left: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 16px;
  background: #fff;
  border-top: 1px solid var(--line);

  .submit-count {
    flex: 0 0 auto;
    font-size: 13px;
    color: var(--muted);
    white-space: nowrap;
  }
}

// ============ 复合码备注弹窗 ============
.remark-popup {
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  padding-bottom: env(safe-area-inset-bottom);
}

.remark-popup-head {
  flex: 0 0 auto;
  padding: 16px 16px 10px;

  h3 {
    margin: 0 0 6px;
    font-size: 16px;
    font-weight: 650;
    color: var(--mast-ink);
  }

  p {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--muted);
  }
}

.remark-popup-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 14px 6px;
}

.remark-item {
  padding: 12px;
  margin-bottom: 10px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--paper);

  .remark-item-head {
    display: flex;
    align-items: baseline;
    gap: 8px;

    .remark-item-name {
      font-size: 14px;
      font-weight: 600;
      color: var(--mast-ink);
    }

    .remark-item-phone {
      font-size: 12px;
      color: var(--muted);
    }

    .remark-item-time {
      margin-left: auto;
      font-size: 11.5px;
      color: var(--muted);
    }
  }

  .remark-item-product {
    margin-top: 2px;
    font-size: 12.5px;
    color: var(--muted);
  }

  .remark-item-input {
    margin-top: 8px;
    border-radius: 8px;
    background: #fff;
  }
}

.remark-popup-foot {
  flex: 0 0 auto;
  display: flex;
  gap: 10px;
  padding: 10px 16px 16px;
  border-top: 1px solid var(--line);
  background: #fff;
}
</style>
