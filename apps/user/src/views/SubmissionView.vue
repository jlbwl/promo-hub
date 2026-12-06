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

    <!-- 页签：与佣金页状态胶囊同一形态，带实时计数 -->
    <div class="status-bar">
      <div class="status-inner">
        <CategoryList
          :categories="tabCategories"
          :active-category="activeTab"
          @select="onSelectTab"
        />
      </div>
    </div>

    <van-pull-refresh
      v-model="refreshing"
      @refresh="refreshData"
    >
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
          <section
            v-for="group in unsubmittedGroups"
            :key="group.key"
            class="group-card"
          >
            <button
              type="button"
              class="group-header"
              @click="toggleGroupExpand(group.key)"
            >
              <div class="group-title">
                <span class="group-product">{{ group.productName || '-' }}</span>
                <van-tag
                  v-if="group.optionLabel"
                  type="primary"
                  plain
                  size="medium"
                >
                  {{ group.optionLabel }}
                </van-tag>
              </div>
              <div class="group-meta">
                <span class="group-count">× {{ group.orders.length }} 单</span>
                <span
                  v-if="groupSelectedCount(group) < group.orders.length"
                  class="group-excluded"
                >排除 {{ group.orders.length - groupSelectedCount(group) }}</span>
                <van-icon
                  :name="isGroupExpanded(group.key) ? 'arrow-up' : 'arrow-down'"
                  class="group-arrow"
                />
              </div>
            </button>

            <div
              v-if="isGroupExpanded(group.key)"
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
                  <span class="detail-time">{{ formatTime(order.createdAt) }}</span>
                </div>
                <button
                  type="button"
                  class="discard-btn"
                  @click="discardOrder(order)"
                >
                  废弃
                </button>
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
          v-else-if="pendingReceiptState.list.length === 0"
          description="暂无待收单的订单"
        />

        <template v-else>
          <article
            v-for="order in pendingReceiptState.list"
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
              <span class="card-time">交单时间：{{ formatTime(order.submittedAt || '') }}</span>
              <span class="card-customer">
                {{ order.userName || '-' }}
                <span v-if="order.userPhone">{{ maskPhone(order.userPhone) }}</span>
              </span>
            </div>
            <div class="card-side">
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
          </article>

          <van-pagination
            v-if="pendingReceiptState.total > 10"
            :model-value="pendingReceiptState.page"
            :total-items="pendingReceiptState.total"
            :items-per-page="10"
            mode="simple"
            @change="changeListPage('pendingReceipt', $event)"
          />
        </template>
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
          description="暂无已收单的订单"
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
import { computed } from 'vue'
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
  discardOrder,
  pendingReceiptState,
  receivedState,
  changeListPage,
  unsubmitOrder,
  selectTab,
  refreshData,
  retryCurrent,
} = useSubmission()

// 底部交单操作栏：仅待交单页签且有分组时出现，页面只为它预留底部高度
const showSubmitBar = computed(() =>
  activeTab.value === 'unsubmitted' && unsubmittedGroups.value.length > 0
)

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
  }

  .discard-btn {
    flex: 0 0 auto;
    padding: 4px 10px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: transparent;
    color: var(--muted);
    font-size: 12px;
    cursor: pointer;

    &:active {
      color: #ee0a24;
      border-color: #ee0a24;
    }
  }
}

// ============ 待收单 / 已收单卡片 ============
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
</style>
