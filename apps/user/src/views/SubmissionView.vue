<template>
  <div
    class="submission-page"
    :class="{ 'has-submit-bar': showSubmitBar || activeTab === 'pendingReceipt' }"
  >
    <!-- 顶部标题头：与收藏 / 佣金同一套结构（标题 → 分割线 → 统计标签） -->
    <PageMast>
      <template #actions>
        <UsageGuideButton v-bind="SUBMISSION_USAGE_GUIDE" />
      </template>
      <template #title>
        <h1 class="mast-title">
          交单中心
        </h1>
      </template>
      <template #subtitle>
        <!-- 始终占位：仅待交单展示文案，避免切换页签时整块头部高度跳动 -->
        <p
          class="shelf-life-tip"
          :class="{ 'is-hidden': activeTab !== 'unsubmitted' }"
          :aria-hidden="activeTab !== 'unsubmitted'"
        >
          超过 3 天未交单的待审核订单将自动废弃进回收站
        </p>
      </template>
      <template #stats>
        <MastStats
          :items="tabStats"
          :active="activeTab"
          interactive
          @select="onSelectTab"
        />
      </template>
    </PageMast>

    <!-- 筛选区第一行：状态页签（与佣金页状态胶囊同一形态；计数已上提到标题头统计标签）
         + 分组维度切换（待交单 / 待收单；并到页签行右侧，不再单独占一行） -->
    <div class="status-bar">
      <div class="status-inner">
        <CategoryList
          class="status-tabs"
          :categories="tabCategories"
          :active-category="activeTab"
          @select="onSelectTab"
        />

        <!-- 已收单没有分组维度：页签行只留页签，不露切换按钮 -->
        <div
          v-if="activeTab !== 'received'"
          class="groupby-switch"
          role="group"
          aria-label="列表分组"
        >
          <button
            type="button"
            :class="{ active: groupBy === 'customer' }"
            :aria-pressed="groupBy === 'customer'"
            aria-label="按姓名和手机号分组"
            @click="setGroupBy('customer')"
          >
            姓名
          </button>
          <button
            type="button"
            :class="{ active: groupBy === 'product' }"
            :aria-pressed="groupBy === 'product'"
            aria-label="按产品名称分组"
            @click="setGroupBy('product')"
          >
            产品
          </button>
        </div>
      </div>

      <!-- 已收单工具行：搜索（保持原有实现）+ 筛选（筛选能力来自原「佣金信息」页） -->
      <div
        v-if="activeTab === 'received'"
        class="search-inner"
      >
        <van-search
          class="received-search"
          :model-value="receivedKeyword"
          shape="round"
          clearable
          placeholder="搜索姓名 / 手机号 / 产品 / 订单号"
          @update:model-value="setReceivedKeyword"
        />
        <button
          type="button"
          class="filter-trigger"
          :class="{ 'is-active': filterCount > 0 }"
          aria-label="打开筛选面板"
          @click="showFilterSheet = true"
        >
          <van-icon name="filter-o" />
          <span>筛选</span>
          <span
            v-if="filterCount > 0"
            class="filter-trigger__badge"
          >{{ filterCount }}</span>
        </button>
      </div>

      <!-- 已收单：生效中的筛选条件摘要 + 一键清空（只清面板条件，不动搜索词与收单日期） -->
      <div
        v-if="activeTab === 'received' && filterText"
        class="active-filter-row"
      >
        <span class="active-filter-text">{{ filterText }}</span>
        <button
          type="button"
          class="active-filter-clear"
          @click="clearFilters"
        >
          清空
        </button>
      </div>

      <!-- 日期筛选：唯一的日期维度（待收单=交单日期、已收单=收单日期），支持全部 / 今天 / 昨天 / 自定义区间 -->
      <div
        v-if="activeTab !== 'unsubmitted'"
        class="date-inner"
      >
        <button
          type="button"
          class="date-trigger"
          :aria-label="`选择${dateFilterLabel}范围`"
          @click="showDatePopup = true"
        >
          <van-icon name="calendar-o" />
          <span class="date-trigger-text">{{ dateRangeText }}</span>
          <van-icon
            name="arrow-down"
            class="date-trigger-arrow"
          />
        </button>

        <div class="filter-chips">
          <button
            type="button"
            :class="{ active: !submittedStartDate }"
            @click="setSubmittedDate('')"
          >
            全部
          </button>
          <button
            type="button"
            :class="{ active: submittedStartDate === todayStr && submittedEndDate === todayStr }"
            @click="setSubmittedDate(todayStr)"
          >
            今天
          </button>
          <button
            type="button"
            :class="{ active: submittedStartDate === yesterdayStr && submittedEndDate === yesterdayStr }"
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
        <ExportExcelButton
          :loading="exporting"
          :disabled="filterSummary.total === 0"
          @click="exportFilteredOrders"
        />
      </div>

      <!-- ============ 待交单：分组汇总 + 排除式勾选 + 回收站入口 ============ -->
      <div
        v-if="activeTab === 'unsubmitted'"
        class="tab-panel"
        :style="swipeVars"
        @touchstart.capture="handleEdgeTouchCapture"
      >
        <!-- 待交单工具行：回收站（被删除的订单在这里恢复 / 永久删除） -->
        <div class="panel-toolbar">
          <button
            type="button"
            class="recycle-trigger"
            aria-label="打开回收站"
            @click="openRecycleBin"
          >
            <van-icon name="trash-o" />
            <span>回收站</span>
          </button>
        </div>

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
              @click="onToggleGroupExpand('unsubmitted', group.key)"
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
                class="detail-swipe"
              >
                <van-swipe-cell
                  :ref="el => onCellRef(order.id, el)"
                  v-bind="swipeRowAttrs(`${order.userName || '待交单订单'} 左滑操作`)"
                  :right-width="getSwipeWidth(order)"
                  :threshold="swipeThreshold"
                  class="press-flow detail-swipe__cell"
                  :class="{ 'is-swipe-active': isSwipeActive(order.id), 'is-swipe-dragging': isRowDragging(order.id), 'needs-remark': needsRemark(order) }"
                  @keydown="handleRowKeydown(order.id, $event)"
                  @open="handleSwipeOpen(order.id)"
                  @close="handleSwipeClose(order.id)"
                  @touchstart.passive="handleSwipeTouchStart(order.id, $event)"
                  @touchmove.passive="handleSwipeTouchMove($event)"
                  @touchend="handleSwipeTouchEnd"
                  @touchcancel="handleSwipeTouchEnd"
                >
                  <!-- 视觉隐藏的展开控件：承载 aria-expanded / aria-controls，不进 Tab 序列 -->
                  <button
                    v-bind="swipeToggleAttrs(order.id)"
                    class="swipe-a11y-toggle"
                    @click.stop="toggleRow(order.id)"
                  />
                  <div
                    class="detail-row"
                    :class="{ 'detail-row--inline-actions': isDesktopPointer }"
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
                      <OrderMetaTags :order="order" />
                    </div>
                    <span
                      class="detail-state"
                      :class="{ excluded: isExcluded(order.id) }"
                    >{{ isExcluded(order.id) ? '已排除' : '已选中' }}</span>
                    <!-- 桌面端宽屏：左滑不可用，把同一组操作直接放到明细行内（组头不放） -->
                    <div
                      v-if="isDesktopPointer"
                      class="row-actions-desktop"
                      @click.stop
                      @touchstart.stop
                    >
                      <OrderSwipeActions
                        variant="inline"
                        :order="order"
                        :actions="swipeActionsFor(order)"
                        :phase="actionPhase(order)"
                        :submitting-fund="submittingFundIds.includes(order.id)"
                        :saving-remark="savingRemarkIds.includes(order.id)"
                        @open-remark="openRemarkInput(order)"
                        @open-fund="openFundInput(order)"
                        @open-delete="openDeleteConfirm(order)"
                        @confirm-delete="confirmDelete(order)"
                        @submit-fund="value => onSubmitFund(order, value)"
                        @save-remark="value => onSaveRemark(order, value)"
                      />
                    </div>
                  </div>
                  <template #right>
                    <OrderSwipeActions
                      :order="order"
                      :actions="swipeActionsFor(order)"
                      :phase="actionPhase(order)"
                      :submitting-fund="submittingFundIds.includes(order.id)"
                      :saving-remark="savingRemarkIds.includes(order.id)"
                      :actions-attrs="swipeActionsAttrs(order.id)"
                      :actions-ref="getActionsRef(order.id)"
                      @open-remark="openRemarkInput(order)"
                      @open-fund="openFundInput(order)"
                      @open-delete="openDeleteConfirm(order)"
                      @confirm-delete="confirmDelete(order)"
                      @submit-fund="value => onSubmitFund(order, value)"
                      @save-remark="value => onSaveRemark(order, value)"
                    />
                  </template>
                </van-swipe-cell>
              </div>
            </div>
          </section>
        </div>
      </div>

      <!-- ============ 待收单：已交单待平台收单，可撤回 ============ -->
      <div
        v-else-if="activeTab === 'pendingReceipt'"
        class="tab-panel"
        :style="swipeVars"
        @touchstart.capture="handleEdgeTouchCapture"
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
              @click="onToggleGroupExpand('pendingReceipt', group.key)"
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
                class="detail-swipe"
              >
                <van-swipe-cell
                  :ref="el => onCellRef(order.id, el)"
                  v-bind="swipeRowAttrs(`${order.userName || '待收单订单'} 左滑操作`)"
                  :right-width="getSwipeWidth(order)"
                  :threshold="swipeThreshold"
                  class="press-flow detail-swipe__cell"
                  :class="{ 'is-swipe-active': isSwipeActive(order.id), 'is-swipe-dragging': isRowDragging(order.id) }"
                  @keydown="handleRowKeydown(order.id, $event)"
                  @open="handleSwipeOpen(order.id)"
                  @close="handleSwipeClose(order.id)"
                  @touchstart.passive="handleSwipeTouchStart(order.id, $event)"
                  @touchmove.passive="handleSwipeTouchMove($event)"
                  @touchend="handleSwipeTouchEnd"
                  @touchcancel="handleSwipeTouchEnd"
                >
                  <button
                    v-bind="swipeToggleAttrs(order.id)"
                    class="swipe-a11y-toggle"
                    @click.stop="toggleRow(order.id)"
                  />
                  <div
                    class="detail-row receipt-row"
                    :class="{ 'detail-row--inline-actions': isDesktopPointer }"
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
                      <OrderMetaTags :order="order" />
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
                    <!-- 桌面端宽屏：左滑不可用，把同一组操作直接放到明细行内（组头不放） -->
                    <div
                      v-if="isDesktopPointer"
                      class="row-actions-desktop"
                      @click.stop
                      @touchstart.stop
                    >
                      <OrderSwipeActions
                        variant="inline"
                        :order="order"
                        :actions="swipeActionsFor(order)"
                        :phase="actionPhase(order)"
                        :submitting-fund="submittingFundIds.includes(order.id)"
                        :saving-remark="savingRemarkIds.includes(order.id)"
                        @open-remark="openRemarkInput(order)"
                        @open-fund="openFundInput(order)"
                        @open-delete="openDeleteConfirm(order)"
                        @confirm-delete="confirmDelete(order)"
                        @submit-fund="value => onSubmitFund(order, value)"
                        @save-remark="value => onSaveRemark(order, value)"
                      />
                    </div>
                  </div>
                  <template #right>
                    <OrderSwipeActions
                      :order="order"
                      :actions="swipeActionsFor(order)"
                      :phase="actionPhase(order)"
                      :submitting-fund="submittingFundIds.includes(order.id)"
                      :saving-remark="savingRemarkIds.includes(order.id)"
                      :actions-attrs="swipeActionsAttrs(order.id)"
                      :actions-ref="getActionsRef(order.id)"
                      @open-remark="openRemarkInput(order)"
                      @open-fund="openFundInput(order)"
                      @open-delete="openDeleteConfirm(order)"
                      @confirm-delete="confirmDelete(order)"
                      @submit-fund="value => onSubmitFund(order, value)"
                      @save-remark="value => onSaveRemark(order, value)"
                    />
                  </template>
                </van-swipe-cell>
              </div>
            </div>
          </section>
        </div>
      </div>

      <!-- ============ 已收单：按收单自然日折叠的只读对账 ============ -->
      <div
        v-else
        class="tab-panel"
        :style="swipeVars"
        @touchstart.capture="handleEdgeTouchCapture"
      >
        <van-loading
          v-if="receivedState.loading && receivedState.days.length === 0"
          class="panel-loading"
          size="20"
          vertical
        >
          加载中...
        </van-loading>

        <van-empty
          v-else-if="receivedState.error && receivedState.days.length === 0"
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
          v-else-if="receivedState.days.length === 0"
          :description="receivedKeyword
            ? '未找到匹配的已收单记录'
            : hasActiveFilters ? '没有符合筛选条件的记录' : '暂无已收单的订单'"
        />

        <template v-else>
          <!-- 全部天数都被收起时明确提示数据仍在，避免误判为空 -->
          <p
            v-if="receivedAllCollapsed"
            class="limit-hint collapsed-hint"
          >
            共 {{ receivedState.total }} 单，已按日期全部收起，点击日期可展开
          </p>

          <div
            ref="receivedListEl"
            class="day-list"
          >
            <section
              v-for="day in receivedState.days"
              :key="day.date || 'unknown'"
              class="day-group"
              :data-day="day.date"
            >
              <button
                type="button"
                class="day-header"
                :aria-expanded="isReceivedDayExpanded(day.date)"
                :aria-controls="receivedDayPanelId(day.date)"
                @click="onToggleReceivedDay(day)"
              >
                <span class="day-title">{{ receivedDayTitle(day.date) }}</span>
                <span class="day-meta">
                  <span class="day-count">共 {{ day.count }} 单</span>
                  <van-icon
                    :name="isReceivedDayExpanded(day.date) ? 'arrow-up' : 'arrow-down'"
                    class="day-arrow"
                  />
                </span>
              </button>

              <div
                v-if="isReceivedDayExpanded(day.date)"
                :id="receivedDayPanelId(day.date)"
                class="day-detail"
              >
                <p
                  v-if="day.hasMore"
                  class="limit-hint day-limit-hint"
                >
                  当天共 {{ day.count }} 单，仅展示最近 {{ day.orders.length }} 单，可用收单日期查看当天全部
                </p>
                <div
                  v-for="order in day.orders"
                  :key="order.id"
                  class="receipt-swipe"
                >
                  <van-swipe-cell
                    :ref="el => onCellRef(order.id, el)"
                    v-bind="swipeRowAttrs(`${order.productName || '已收单记录'} 左滑操作`, !hasRowActions(order))"
                    :right-width="getSwipeWidth(order)"
                    :threshold="swipeThreshold"
                    class="press-flow receipt-swipe__cell"
                    :class="{ 'is-swipe-active': isSwipeActive(order.id), 'is-swipe-dragging': isRowDragging(order.id) }"
                    @keydown="handleRowKeydown(order.id, $event)"
                    @open="handleSwipeOpen(order.id)"
                    @close="handleSwipeClose(order.id)"
                    @touchstart.passive="handleSwipeTouchStart(order.id, $event)"
                    @touchmove.passive="handleSwipeTouchMove($event)"
                    @touchend="handleSwipeTouchEnd"
                    @touchcancel="handleSwipeTouchEnd"
                  >
                    <!-- 已收单只读：没有任何可用操作时不渲染隐藏展开控件，避免读屏播报空菜单 -->
                    <button
                      v-if="hasRowActions(order)"
                      v-bind="swipeToggleAttrs(order.id)"
                      class="swipe-a11y-toggle"
                      @click.stop="toggleRow(order.id)"
                    />
                    <article
                      class="order-card"
                      :class="{ 'order-card--inline-actions': isDesktopPointer }"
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
                        <OrderMetaTags :order="order" />
                        <p
                          v-if="rejectReasonText(order)"
                          class="card-reject-reason"
                        >
                          驳回原因：{{ rejectReasonText(order) }}
                        </p>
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
                      <!-- 桌面端宽屏：左滑不可用，把同一组操作直接放到卡片内（无可用操作时不渲染） -->
                      <div
                        v-if="isDesktopPointer && hasRowActions(order)"
                        class="row-actions-desktop"
                        @click.stop
                        @touchstart.stop
                      >
                        <OrderSwipeActions
                          variant="inline"
                          :order="order"
                          :actions="swipeActionsFor(order)"
                          :phase="actionPhase(order)"
                          :submitting-fund="submittingFundIds.includes(order.id)"
                          :saving-remark="savingRemarkIds.includes(order.id)"
                          @open-remark="openRemarkInput(order)"
                          @open-fund="openFundInput(order)"
                          @open-delete="openDeleteConfirm(order)"
                          @confirm-delete="confirmDelete(order)"
                          @submit-fund="value => onSubmitFund(order, value)"
                          @save-remark="value => onSaveRemark(order, value)"
                        />
                      </div>
                    </article>
                    <template #right>
                      <OrderSwipeActions
                        v-if="hasRowActions(order)"
                        :order="order"
                        :actions="swipeActionsFor(order)"
                        :phase="actionPhase(order)"
                        :submitting-fund="submittingFundIds.includes(order.id)"
                        :saving-remark="savingRemarkIds.includes(order.id)"
                        :actions-attrs="swipeActionsAttrs(order.id)"
                        :actions-ref="getActionsRef(order.id)"
                        @open-remark="openRemarkInput(order)"
                        @open-fund="openFundInput(order)"
                        @open-delete="openDeleteConfirm(order)"
                        @confirm-delete="confirmDelete(order)"
                        @submit-fund="value => onSubmitFund(order, value)"
                        @save-remark="value => onSaveRemark(order, value)"
                      />
                    </template>
                  </van-swipe-cell>
                </div>
              </div>
            </section>
          </div>

          <van-pagination
            v-if="listPageCount(receivedState) > 1"
            :model-value="receivedState.page"
            :total-items="Math.max(receivedState.totalDays, 1)"
            :items-per-page="RECEIVED_DAYS_PER_PAGE"
            mode="simple"
            @change="changeListPage('received', $event)"
          />
        </template>
      </div>
    </van-pull-refresh>

    <!-- 日期日历（唯一的日期筛选）：区间选择，单日点两下同一天即可；
         Calendar 自带弹出层（poppable），不能再套 van-popup，否则自身 show=false 会渲染为空 -->
    <van-calendar
      v-model:show="showDatePopup"
      type="range"
      allow-same-day
      :default-date="calendarDefaultDate"
      :min-date="calendarMinDate"
      :max-date="calendarMaxDate"
      :formatter="calendarDayFormatter"
      :title="`选择${dateFilterLabel}`"
      teleport="body"
      @month-show="onCalendarMonthShow"
      @confirm="onDateConfirm"
    />

    <!-- 已收单筛选面板：结算状态 / 交单状态（日期由上方日期入口统一承担），与「佣金信息」页共用同一组件 -->
    <CommissionFilterSheet
      v-model:show="showFilterSheet"
      :status="filterStatus"
      :submitted="filterSubmitted"
      :show-date="false"
      @apply="onApplyFilter"
      @clear="clearFilters"
    />

    <!-- 回收站：已删除订单的查看 / 恢复 / 永久删除，与「佣金信息」页共用同一组件 -->
    <RecycleBinSheet
      v-model:show="showRecycleBin"
      :orders="deletedOrders"
      :batch-purging="batchPurging"
      @restore="handleRestore"
      @purge="handlePurge"
      @batch-purge="handleBatchPurge"
    />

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
        @click="onSubmitAll"
      >
        一键交单
      </van-button>
    </footer>

    <!-- 待收单底部操作栏：整页一键撤销回待交单（二次确认由弹窗显示撤销数量） -->
    <footer
      v-if="activeTab === 'pendingReceipt'"
      class="submit-bar revoke-bar"
    >
      <span class="submit-count">待收单 {{ pendingReceiptState.list.length }} 单</span>
      <van-button
        type="danger"
        round
        block
        icon="revoke"
        :loading="revoking"
        :disabled="revokeDisabled"
        @click="onRevokeAll"
      >
        一键撤销交单
      </van-button>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { showConfirmDialog, showToast } from 'vant'
import CategoryList from '../components/CategoryList.vue'
import ExportExcelButton from '../components/ExportExcelButton.vue'
import PageMast from '../components/PageMast.vue'
import MastStats, { type MastStatItem } from '../components/MastStats.vue'
import UsageGuideButton from '../components/UsageGuideButton.vue'
import { SUBMISSION_USAGE_GUIDE } from '../components/usageGuides'
import { useSubmission, type ReceivedDayGroup } from './submission/composables/useSubmission'
import OrderSwipeActions, { type SwipeActionKey, type SwipeActionPhase } from './submission/components/OrderSwipeActions.vue'
import OrderMetaTags from './submission/components/OrderMetaTags.vue'
import CommissionFilterSheet from './commission/components/CommissionFilterSheet.vue'
import RecycleBinSheet from './commission/components/RecycleBinSheet.vue'
import { useSwipeActionWidth, useSwipeRow } from '../composables/useSwipeRow'
import { canDeleteOrder, canSubmitFundAccount } from './commission/orderActions'
import type { CommissionStatusFilter, SubmittedFilter } from './commission/query'
import { formatDate, formatMoney } from '@promo/shared/utils/helpers'
import { get } from '@promo/shared/utils/request'
import { logger } from '@promo/shared/utils/logger'
import { formatTime, maskPhone, statusType, statusLabel } from './commission/utils'
import type { Order } from '@promo/shared/types'
import type { CalendarDayItem, SwipeCellInstance } from 'vant'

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
  compoundOrdersMissingRemark,
  excludeOrders,
  saveOrderRemark,
  submitFundAccountForOrder,
  deleteOrderAndSync,
  pendingReceiptState,
  pendingReceiptGroups,
  pendingReceiptTruncated,
  receivedState,
  receivedKeyword,
  setReceivedKeyword,
  // 已收单：按天折叠（天数分页 + 折叠状态）
  RECEIVED_DAYS_PER_PAGE,
  isReceivedDayExpanded,
  toggleReceivedDay,
  receivedAllCollapsed,
  // 唯一的日期筛选：待收单=交单日期，已收单=收单日期，支持单日与区间
  submittedStartDate,
  submittedEndDate,
  dateRangeText,
  setSubmittedDate,
  setSubmittedRange,
  // 已收单筛选（结算状态 / 交单状态）与回收站（入口在待交单）
  filterStatus,
  filterSubmitted,
  filterCount,
  filterText,
  hasActiveFilters,
  applyFilters,
  clearFilters,
  showRecycleBin,
  deletedOrders,
  batchPurging,
  openRecycleBin,
  handleRestore,
  handlePurge,
  handleBatchPurge,
  exporting,
  exportFilteredOrders,
  listPageCount,
  changeListPage,
  unsubmitOrder,
  revoking,
  revokeAllPendingReceipt,
  selectTab,
  refreshData,
  retryCurrent,
} = useSubmission()

// ============ 日期筛选（唯一日期维度，支持单日与自定义区间） ============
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

/** 区间日历的默认定位：已选区间优先，未选时落在今天 */
const calendarDefaultDate = computed<Date[] | undefined>(() => {
  if (!submittedStartDate.value) return undefined
  const start = new Date(`${submittedStartDate.value}T00:00:00`)
  const end = new Date(`${submittedEndDate.value || submittedStartDate.value}T00:00:00`)
  return [start, end]
})
// 交单中心上线时间在 2026 年，留足两年历史区间；未来日期不可选
const calendarMinDate = computed(() => new Date(new Date().getFullYear() - 2, 0, 1))
const calendarMaxDate = computed(() => new Date())

/** 区间日历确认：单日选择起止相同，区间按起止自然日闭区间下发 */
const onDateConfirm = (date: Date | Date[]): void => {
  const dates = Array.isArray(date) ? date : [date]
  if (dates.length === 0) return
  const start = formatLocalDate(dates[0])
  const end = dates[1] ? formatLocalDate(dates[1]) : start
  setSubmittedRange(start, end)
  showDatePopup.value = false
}

// ============ 已收单筛选面板（复用「佣金信息」页的组件与条件口径） ============
const showFilterSheet = ref(false)

const onApplyFilter = (payload: {
  status: CommissionStatusFilter
  submitted: SubmittedFilter
}): void => {
  applyFilters({ status: payload.status, submitted: payload.submitted })
}

// ============ 已收单：按收单自然日折叠 ============
/** 天分组标题的比较基准：分组日期是北京时区自然日，今天/昨天也必须按北京时间取 */
const receivedTodayStr = computed(() => formatDate(new Date(), 'YYYY-MM-DD'))
const receivedYesterdayStr = computed(() =>
  formatDate(new Date(Date.now() - 24 * 60 * 60 * 1000), 'YYYY-MM-DD')
)

/** 组头标题：今天 / 昨天 / 12月18日（跨年补年份），无收单时间的历史单单独成组 */
const receivedDayTitle = (date: string): string => {
  if (!date) return '收单时间未知'
  if (date === receivedTodayStr.value) return '今天'
  if (date === receivedYesterdayStr.value) return '昨天'
  const label = `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`
  // 只省略当年的年份，跨年仍带年份，避免「12月18日」指向哪一年产生歧义
  return date.slice(0, 4) === receivedTodayStr.value.slice(0, 4) ? label : `${date.slice(0, 4)}年${label}`
}

/** 天分组明细区的 id：承载 aria-controls，收起时不渲染 */
const receivedDayPanelId = (date: string): string => `received-day-${date || 'unknown'}`

/** 已驳回订单的驳回原因：仅驳回状态且确有内容时返回，空值与空白串不占位 */
const rejectReasonText = (order: Order): string =>
  order.status === 'rejected' ? (order.rejectReason || '').trim() : ''

/** 已收单天分组列表容器：折叠时用它找滚动父级与相邻参照元素 */
const receivedListEl = ref<HTMLElement | null>(null)

/** 最近的纵向滚动容器（此页是 .tabbar-content 内部滚动，不能直接改 window.scrollTop） */
const findScrollParent = (el: HTMLElement | null): HTMLElement | null => {
  let node = el?.parentElement || null
  while (node) {
    const overflowY = getComputedStyle(node).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return node
    node = node.parentElement
  }
  return null
}

/**
 * 折叠 / 展开某一天：
 * - 折叠前先收起该组内的左滑菜单，避免行被卸载后残留半开状态；
 * - 组头已滚到视口上方时，用下一个分组的位移做滚动补偿，防止正在看的内容整体上跳；
 * - 组头可见时不做补偿：此时下方内容本来就该往上收。
 */
const onToggleReceivedDay = async (day: ReceivedDayGroup): Promise<void> => {
  if (isReceivedDayExpanded(day.date)) {
    day.orders.forEach((order) => cellRefs[order.id]?.close?.('right'))
  }
  const groupEl = receivedListEl.value?.querySelector<HTMLElement>(`[data-day="${day.date}"]`) || null
  const anchor = (groupEl?.nextElementSibling as HTMLElement | null) || null
  const scroller = findScrollParent(groupEl)
  const headerTop = groupEl?.getBoundingClientRect().top ?? 0
  const before = anchor?.getBoundingClientRect().top ?? 0

  toggleReceivedDay(day.date)
  await nextTick()
  measureCurrentRows()

  const after = anchor?.getBoundingClientRect().top ?? 0
  const delta = after - before
  if (scroller && anchor && delta !== 0 && headerTop < 0) {
    scroller.scrollTop += delta
  }
}

// ============ 日历按天单量：按月窗口按需拉取（服务端聚合，前端不拉明细） ============
/** 当前页签日期筛选的名称：待收单=交单日期，已收单=收单日期（与角标归日口径一致） */
const dateFilterLabel = computed(() => (activeTab.value === 'received' ? '收单日期' : '交单日期'))

/** 已取回的日期单量：YYYY-MM-DD → 单量；0 单日期不会写入 */
const calendarCounts = ref<Record<string, number>>({})
/** 本次打开日历已请求过的「页签 + 月份」：同月只拉一次，失败后允许重试 */
const calendarRequestedKeys = new Set<string>()

/** 某个月的自然日闭区间（月初 ~ 月末） */
const calendarMonthRange = (date: Date): { start: string; end: string } => ({
  start: formatLocalDate(new Date(date.getFullYear(), date.getMonth(), 1)),
  end: formatLocalDate(new Date(date.getFullYear(), date.getMonth() + 1, 0)),
})

/**
 * 拉取某个月的按天单量。
 * 服务端按月窗口聚合（跨度上限 92 天）并只返回有单的日期，
 * 日历滚动到哪个月才拉哪个月，绝不会为了角标把明细逐日拉下来。
 */
const loadCalendarMonth = async (date: Date): Promise<void> => {
  const tab = activeTab.value
  if (tab === 'unsubmitted') return
  const { start, end } = calendarMonthRange(date)
  const key = `${tab}:${start}`
  if (calendarRequestedKeys.has(key)) return
  calendarRequestedKeys.add(key)
  try {
    const res = await get<{ days: Array<{ date: string; count: number }> }>(
      '/user/orders/submission-calendar',
      { tab, start, end }
    )
    const days = res.data?.days || []
    if (days.length === 0) return
    calendarCounts.value = {
      ...calendarCounts.value,
      ...Object.fromEntries(days.filter(day => day.count > 0).map(day => [day.date, day.count])),
    }
  } catch (error) {
    // 统计失败不影响日期筛选本身：移除标记，下次滚到该月再试
    calendarRequestedKeys.delete(key)
    logger.warn('[交单中心] 日历单量获取失败:', error)
  }
}

// 打开日历即重置并拉取默认月份（已选区间起始日所在月或今天），保证角标是当前页签的最新数据
watch(showDatePopup, (open) => {
  if (!open) return
  calendarCounts.value = {}
  calendarRequestedKeys.clear()
  void loadCalendarMonth(calendarDefaultDate.value?.[0] ?? new Date())
})

/** 日历滚动到新的月份：按需补拉该月 */
const onCalendarMonthShow = (payload: { date: Date }): void => {
  void loadCalendarMonth(payload.date)
}

/** 日期下方角标：有单才写数字，0 单日期保持原样（不显示 0） */
const calendarDayFormatter = (day: CalendarDayItem): CalendarDayItem => {
  if (!day.date || day.type === 'disabled') return day
  const count = calendarCounts.value[formatLocalDate(day.date)]
  if (!count) return day
  return { ...day, bottomInfo: String(count), className: 'calendar-day--has-orders' }
}

// 底部交单操作栏：仅待交单页签且有分组时出现，页面只为它预留底部高度
const showSubmitBar = computed(() =>
  activeTab.value === 'unsubmitted' && unsubmittedGroups.value.length > 0
)

// 待收单底部撤销栏常驻：无数据时按钮置灰，明确告知「当前没有可撤销的单」
const revokeDisabled = computed(() =>
  revoking.value || pendingReceiptState.loading || pendingReceiptState.list.length === 0
)

const onRevokeAll = (): void => {
  void revokeAllPendingReceipt()
}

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

// 页签胶囊：数字已上提到顶部统计标签，这里只保留文案，避免同一屏出现两组相同数字
const tabCategories = computed(() => [
  { id: 'unsubmitted', name: '待交单', value: 'unsubmitted' },
  { id: 'pendingReceipt', name: '待收单', value: 'pendingReceipt' },
  { id: 'received', name: '已收单', value: 'received' },
])

// 顶部统计标签：与页签切换共用同一份 summary，点击即切页签
const tabStats = computed<MastStatItem[]>(() => [
  { key: 'unsubmitted', label: '待交单', value: summary.unsubmitted },
  { key: 'pendingReceipt', label: '待收单', value: summary.pendingReceipt },
  { key: 'received', label: '已收单', value: summary.received },
])

// CategoryList 抛出的是字符串 id，这里收敛到页签联合类型
const onSelectTab = (id: string) => {
  selectTab(id as 'unsubmitted' | 'pendingReceipt' | 'received')
}

// ============ 桌面端宽屏：鼠标没有滑动手势，行内直接给同一组操作按钮 ============
// 同时要求宽屏 + 精细指针（鼠标/触控板）：触屏平板即便宽屏也保留左滑
const DESKTOP_POINTER_QUERY = '(min-width: 768px) and (hover: hover) and (pointer: fine)'
const isDesktopPointer = ref(false)
let desktopPointerQuery: MediaQueryList | null = null

const syncDesktopPointer = (event?: MediaQueryListEvent): void => {
  isDesktopPointer.value = event ? event.matches : desktopPointerQuery?.matches === true
}

// ============ 左滑操作（与佣金页同一套 useSwipeRow 手势） ============
const {
  registerCell,
  unregisterCell,
  isActive: isSwipeActive,
  isRowDragging,
  isRowOpen,
  handleOpen: handleSwipeOpen,
  handleClose: handleRowClose,
  handleTouchStart: handleSwipeTouchStart,
  handleTouchMove: handleSwipeTouchMove,
  handleTouchEnd: handleSwipeTouchEnd,
  handleRowKeydown,
  handleEdgeTouchCapture,
  swipeRowAttrs,
  swipeToggleAttrs,
  swipeActionsAttrs,
  toggleRow,
  reset: resetSwipeRows,
  actionWidth,
  actionWidthLong,
  styleVars: swipeVars,
  threshold: swipeThreshold,
} = useSwipeRow()

const cellRefs: Record<string, SwipeCellInstance> = {}

const onCellRef = (id: string, cell: unknown): void => {
  const instance = cell as SwipeCellInstance | null
  if (instance && typeof instance.open === 'function') {
    cellRefs[id] = instance
    registerCell(id, instance)
    return
  }
  delete cellRefs[id]
  unregisterCell(id)
}

/** 行操作区当前状态：决定按钮集合与兜底宽度 */
const confirmingIds = ref<string[]>([])
const fundInputIds = ref<string[]>([])
const remarkInputIds = ref<string[]>([])
const submittingFundIds = ref<string[]>([])
const savingRemarkIds = ref<string[]>([])
/** 正在切换操作区按钮集合的行：close 事件不清除刚设置的状态 */
const switchingIds = ref<string[]>([])

const dropId = (list: { value: string[] }, id: string): void => {
  const index = list.value.indexOf(id)
  if (index > -1) list.value.splice(index, 1)
}

const actionPhase = (order: Order): SwipeActionPhase => {
  if (confirmingIds.value.includes(order.id)) return 'confirm'
  if (fundInputIds.value.includes(order.id)) return 'fund'
  if (remarkInputIds.value.includes(order.id)) return 'remark'
  return 'normal'
}

// 操作区宽度：只在按钮集合变化后测量一次并缓存，滑动中不读写布局
const {
  refFor: getActionsRef,
  get: getCachedActionWidth,
  measure: measureActionWidth,
  measureAll: measureActionWidths,
  clear: clearActionWidths,
} = useSwipeActionWidth()

/**
 * 各页签可用的左滑入口：
 * - 已交单（待收单）服务端只允许改资金号（status='pending' 才可写，撤回前仍属待审核），
 *   券商备注与删除在该状态下不提供服务，菜单里不再展示；
 * - 已收单为只读对账记录，备注/资金号/删除都会被状态校验拦截，两端都不再展示；
 * - 券商备注只针对复合码订单（作为子任务备注），非复合码订单不展示该入口。
 */
const swipeActionsFor = (order: Order): SwipeActionKey[] => {
  if (activeTab.value === 'pendingReceipt') return ['fund']
  if (activeTab.value === 'received') return []
  return order.isCompoundCode === true ? ['remark', 'fund', 'delete'] : ['fund', 'delete']
}

/** 该行是否有可用操作：没有时左滑菜单、行内按钮与隐藏展开控件都不渲染 */
const hasRowActions = (order: Order): boolean => swipeActionsFor(order).length > 0

const baseSwipeWidth = (order: Order): number => {
  const phase = actionPhase(order)
  if (phase === 'confirm') return 200
  if (phase === 'fund' || phase === 'remark') return 240
  const actionCount = swipeActionsFor(order).length
  // 没有可用操作（已收单只读）：菜单宽度 0，左滑不会露出空菜单
  if (actionCount === 0) return 0
  // 入口宽度：长文案按钮「提交资金号」+ 常规按钮
  return actionWidthLong + actionWidth * (actionCount - 1)
}

/** 宽度缓存签名：状态或入口集合变化都要重新测量 */
const swipeSignature = (order: Order): string =>
  `${actionPhase(order)}:${swipeActionsFor(order).join(',')}`

const getSwipeWidth = (order: Order): number =>
  getCachedActionWidth(order.id, swipeSignature(order), baseSwipeWidth(order))

const findOrder = (id: string): Order | undefined =>
  unsubmittedOrders.value.find(item => item.id === id) ||
  pendingReceiptState.list.find(item => item.id === id) ||
  receivedState.list.find(item => item.id === id)

const currentRows = (): Array<{ id: string; signature: string }> => {
  const list = activeTab.value === 'unsubmitted'
    ? unsubmittedOrders.value
    : activeTab.value === 'pendingReceipt'
      ? pendingReceiptState.list
      : receivedState.list
  return list.map(order => ({ id: order.id, signature: swipeSignature(order) }))
}

const measureCurrentRows = (): void => {
  void nextTick(() => measureActionWidths(currentRows()))
}

onMounted(() => {
  measureCurrentRows()
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
  desktopPointerQuery = window.matchMedia(DESKTOP_POINTER_QUERY)
  syncDesktopPointer()
  desktopPointerQuery.addEventListener?.('change', syncDesktopPointer)
})

// 数据替换 / 切页签 / 分组展开后按钮集合都变了，统一重新测量
watch(
  () => [activeTab.value, unsubmittedOrders.value, pendingReceiptState.list, receivedState.list],
  measureCurrentRows
)

const onToggleGroupExpand = (tab: 'unsubmitted' | 'pendingReceipt', key: string): void => {
  toggleGroupExpand(tab, key)
  measureCurrentRows()
}

onBeforeUnmount(() => {
  desktopPointerQuery?.removeEventListener?.('change', syncDesktopPointer)
  desktopPointerQuery = null
  clearActionWidths()
})

// 侧拉菜单关闭：复位该行的二次操作状态，并回到普通按钮集合的宽度
const handleSwipeClose = (id: string): void => {
  handleRowClose(id)
  if (switchingIds.value.includes(id)) return
  dropId(confirmingIds, id)
  dropId(fundInputIds, id)
  dropId(remarkInputIds, id)
  const order = findOrder(id)
  if (order) {
    void nextTick(() => measureActionWidth(id, swipeSignature(order)))
  }
}

/** 切换操作区状态：先渲染新按钮集合并测量，再让仍展开的行平移到正确位置 */
const switchActionPhase = async (id: string, apply: () => void): Promise<void> => {
  switchingIds.value.push(id)
  apply()
  await nextTick()
  const order = findOrder(id)
  if (order) measureActionWidth(id, swipeSignature(order))
  await nextTick()
  // 桌面端按钮就在行内，不再平移左滑菜单，避免同一操作出现两份输入框
  if (!isDesktopPointer.value) cellRefs[id]?.open?.('right')
  dropId(switchingIds, id)
}

/** 券商备注：已收单后禁止修改，其余非待审核状态按服务端约束提示 */
const openRemarkInput = (order: Order): void => {
  if (order.received) {
    showToast('已收单，不可修改券商备注')
    return
  }
  if (!canSubmitFundAccount(order.status)) {
    showToast('仅待审核订单可修改券商备注')
    return
  }
  void switchActionPhase(order.id, () => {
    if (!remarkInputIds.value.includes(order.id)) remarkInputIds.value.push(order.id)
  })
}

/** 提交资金号：仅待审核状态可改 */
const openFundInput = (order: Order): void => {
  if (!canSubmitFundAccount(order.status)) {
    showToast('仅待审核订单可修改资金号')
    return
  }
  void switchActionPhase(order.id, () => {
    if (!fundInputIds.value.includes(order.id)) fundInputIds.value.push(order.id)
  })
}

/** 删除：待审核状态两步确认，其余状态直接提示 */
const openDeleteConfirm = (order: Order): void => {
  if (!canDeleteOrder(order.status)) {
    showToast('仅支持删除待审核状态的订单')
    return
  }
  void switchActionPhase(order.id, () => {
    if (!confirmingIds.value.includes(order.id)) confirmingIds.value.push(order.id)
  })
}

const confirmDelete = async (order: Order): Promise<void> => {
  const ok = await deleteOrderAndSync(order)
  if (ok) dropId(confirmingIds, order.id)
}

const onSubmitFund = async (order: Order, value: string): Promise<void> => {
  if (submittingFundIds.value.includes(order.id)) return
  const fundAccount = value.trim()
  if (!fundAccount) {
    showToast('请输入资金号')
    return
  }
  submittingFundIds.value.push(order.id)
  try {
    const ok = await submitFundAccountForOrder(order, fundAccount)
    if (!ok) return
    dropId(fundInputIds, order.id)
    await nextTick()
    measureActionWidth(order.id, swipeSignature(order))
    if (isRowOpen(order.id)) {
      await nextTick()
      cellRefs[order.id]?.open?.('right')
    }
  } finally {
    dropId(submittingFundIds, order.id)
  }
}

const onSaveRemark = async (order: Order, value: string): Promise<void> => {
  if (savingRemarkIds.value.includes(order.id)) return
  const remark = value.trim()
  savingRemarkIds.value.push(order.id)
  try {
    const ok = await saveOrderRemark(order, remark)
    if (!ok) return
    dropId(remarkInputIds, order.id)
    await nextTick()
    measureActionWidth(order.id, swipeSignature(order))
    if (isRowOpen(order.id)) {
      await nextTick()
      cellRefs[order.id]?.open?.('right')
    }
  } finally {
    dropId(savingRemarkIds, order.id)
  }
}

// ============ 一键交单：复合码未填券商备注时先提示左滑填写 ============
/** 是否已提示过未填券商备注：为 true 时给对应行加红框，填好后自动消失 */
const remarkWarning = ref(false)

/** 本次待交单中未填券商备注、且仍处于「已选中」的复合码订单 */
const needsRemark = (order: Order): boolean =>
  remarkWarning.value &&
  order.isCompoundCode === true &&
  !(order.remark || '').trim() &&
  !isExcluded(order.id)

watch(
  () => compoundOrdersMissingRemark.value.length,
  (count) => {
    if (count === 0) remarkWarning.value = false
  }
)

const onSubmitAll = async (): Promise<void> => {
  const missing = compoundOrdersMissingRemark.value
  if (missing.length > 0) {
    // 先标红再弹窗：弹窗背后的数据行能看到哪几单需要处理
    remarkWarning.value = true
    try {
      await showConfirmDialog({
        title: '券商备注未填写',
        message: `${missing.length} 单未填写券商备注，请左滑填写或者先排除上述订单后续交单群单独交`,
        confirmButtonText: '去填写',
        cancelButtonText: '排除',
      })
      // 「去填写」：关闭弹窗即可，订单保持「已选中」和红框，引导左滑填写
      return
    } catch {
      // 「排除」：从「已选中」切到「已排除」，红框与提示状态随之消失，后续可去交单群单独交
      excludeOrders(missing.map(order => order.id))
      showToast(`已排除 ${missing.length} 单，请前往交单群单独交`)
      return
    }
  }
  remarkWarning.value = false
  await submitAll()
}

// 切页签时复位左滑与提示状态，避免残留上一页签的展开行/红框
watch(activeTab, () => {
  resetSwipeRows()
  // 已收单筛选面板只在已收单页签有意义：切页签时收起，避免浮在其它页签上
  showFilterSheet.value = false
  confirmingIds.value = []
  fundInputIds.value = []
  remarkInputIds.value = []
  submittingFundIds.value = []
  savingRemarkIds.value = []
  remarkWarning.value = false
  clearActionWidths()
  measureCurrentRows()
})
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

// 顶部标题头内的标题：字号与收藏 / 佣金保持同一规范
.mast-title {
  margin: 0;
  font-size: var(--fs-display);
  font-weight: 650;
  letter-spacing: 0.01em;
  color: var(--mast-ink);
}

.shelf-life-tip {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--mast-muted);

  // 非待交单页签只隐藏文案，保留行高，切页签时头部高度不变
  &.is-hidden {
    visibility: hidden;
  }
}

.status-bar {
  position: sticky;
  top: 0;
  z-index: 5;
  padding: 0 14px;
  background: var(--paper);
}

// ============ 筛选区第二行：交单日期筛选（字号缩小、颜色弱化，与页签行拉开间距） ============
// 水平留白由外层 .status-bar 统一提供：这里再加一层会与页签行 / 切换按钮 / 汇总栏错位
.date-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 12px 0;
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

// 页签行：状态页签 + 分组维度切换同排。
// 页签区可压缩（窄屏自己横向滚动），切换按钮始终贴右侧、不换行、不把页面撑出横向滚动。
.status-inner {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  min-width: 0;

  .status-tabs {
    flex: 1 1 auto;
    min-width: 0;
  }
}

// 分组维度切换：紧凑分段控件，与页签行底边对齐（页签条自带 10px 顶部留白）
.groupby-switch {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-bottom: 1px;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--mast-chip-bg);

  button {
    height: 22px;
    padding: 0 10px;
    border: none;
    border-radius: 999px;
    background: transparent;
    color: var(--muted);
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;

    &.active {
      background: var(--brand);
      color: #fff;
      font-weight: 650;
    }
  }
}

// 已收单工具行：搜索框占满剩余宽度，筛选按钮固定在右侧
.search-inner {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0 0;

  .received-search {
    flex: 1;
    min-width: 0;
  }

  :deep(.van-search) {
    padding: 0 8px;
    background: transparent;
  }

  :deep(.van-search__content) {
    background: var(--mast-chip-bg);
  }
}

// 待交单工具行：回收站入口右对齐，与下方分组列表留出间距
.panel-toolbar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 8px;
}

// 筛选 / 回收站入口：轻量胶囊，与日期入口同一视觉层级
.filter-trigger,
.recycle-trigger {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}

.filter-trigger.is-active {
  border-color: var(--brand);
  color: var(--brand);
  font-weight: 650;
}

.filter-trigger__badge {
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 7px;
  background: var(--brand);
  color: #fff;
  font-size: 9px;
  line-height: 14px;
  text-align: center;
}

// 生效条件摘要：紧贴工具行下方，过长时单行省略
.active-filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}

.active-filter-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.active-filter-clear {
  flex: 0 0 auto;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--brand);
  font-size: 11.5px;
  cursor: pointer;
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

// ============ 左滑行：裁剪 / 动画口径与佣金页、回收站保持一致 ============
.detail-swipe,
.receipt-swipe {
  background-color: #fff;
}

.detail-swipe + .detail-swipe .detail-row {
  border-top: 1px dashed var(--line);
}

.detail-swipe__cell {
  overflow: hidden;
  contain: paint;
  // 分组卡片已统一裁切圆角，行内不再二次收圆角
  border-radius: 0;
  clip-path: inset(0);
  background-color: #fff;

  &:focus-visible {
    outline: 2px solid #07c160;
    outline-offset: -2px;
  }
}

.receipt-swipe {
  overflow: hidden;
  margin-bottom: 10px;
  border-radius: var(--swipe-radius);
  box-shadow: 0 4px 16px -14px rgba(80, 60, 35, 0.35);
}

.receipt-swipe__cell {
  overflow: hidden;
  contain: paint;
  border-radius: var(--swipe-radius);
  clip-path: inset(0 round var(--swipe-radius));
  background-color: #fff;

  &:focus-visible {
    outline: 2px solid #07c160;
    outline-offset: -2px;
  }
}

// ============ 已收单：按收单自然日折叠 ============
.day-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.day-group {
  border-radius: var(--swipe-radius);
}

.day-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 11px 14px;
  border: 1px solid var(--line);
  border-radius: var(--swipe-radius);
  background: var(--mast-chip-bg);
  cursor: pointer;

  .day-title {
    flex: 0 0 auto;
    font-size: 13.5px;
    font-weight: 650;
    color: var(--mast-ink);
    white-space: nowrap;
  }

  .day-meta {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    min-width: 0;
    font-size: 11.5px;
    color: var(--muted);
    white-space: nowrap;

    .day-count {
      color: var(--brand-deep);
      font-weight: 600;
    }

    .day-arrow {
      flex: 0 0 auto;
      color: var(--muted);
    }
  }
}

.day-detail {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 10px;

  // 卡片自带的下间距交给 .day-detail 的 gap 统一控制，避免组内间距翻倍
  .receipt-swipe {
    margin-bottom: 0;
  }

  .day-limit-hint {
    margin: 0;
  }
}

.collapsed-hint {
  margin-bottom: 10px;
}

// Vant 把收起动画时长写死在内联样式上，覆写为三端共用的 SWIPE 时长与曲线；// 拖拽期豁免覆写，Vant 内联的 0s 才能保证逐帧跟手
:deep(.van-swipe-cell:not(.is-swipe-dragging) .van-swipe-cell__wrapper) {
  transition-duration: var(--swipe-duration) !important;
  transition-timing-function: var(--swipe-easing) !important;
}

// 关闭态菜单不参与绘制；展开或横向拖拽时放行
:deep(.van-swipe-cell__right) {
  display: flex;
  align-items: stretch;
  height: 100%;
  visibility: hidden;
  transition: visibility 0s linear var(--swipe-duration);
}

:deep(.van-swipe-cell.is-swipe-active .van-swipe-cell__right) {
  visibility: visible;
  transition-delay: 0s;
}

// 未填券商备注的复合码订单：红色边框标识，左滑填好后自动消失
.detail-swipe__cell.needs-remark .detail-row {
  box-shadow: inset 0 0 0 2px var(--danger);
}

.detail-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;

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

// ============ 桌面端宽屏：操作按钮换到明细行内独占一行 ============
// 类名只在宽屏 + 精细指针时绑定，移动端 DOM 与样式均不变化
.detail-row--inline-actions,
.order-card--inline-actions {
  flex-wrap: wrap;
}

.row-actions-desktop {
  display: flex;
  flex: 0 0 100%;
  justify-content: flex-end;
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
  background: #fff;
  // 圆角与投影由外层 .receipt-swipe 统一承载：卡片自带圆角会在左滑展开时
  // 露出右侧圆角边缘，与操作按钮之间形成断层漏底
  border-radius: 0;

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

    // 驳回原因：跟在订单信息之后独占一行，宽度受限在卡片主区，不挤压右侧状态标签
    .card-reject-reason {
      margin: 4px 0 0;
      font-size: 12px;
      line-height: 1.6;
      color: var(--danger);
      word-break: break-all;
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

  // 待收单撤销栏：危险色描边与计数，与「一键交单」区分主次，避免误触
  &.revoke-bar {
    border-top-color: var(--danger);

    .submit-count {
      color: var(--danger);
      font-weight: 600;
    }
  }
}

// ============ 桌面 / 宽屏：与佣金页同一口径（1180 版心 + 24px 留白） ============
@include desktop {
  // 标题头版心与留白由 PageMast 统一承担，这里只约束下方各条内容。
  // 日期行 / 搜索行是 .status-bar 的子节点，留白已由 .status-bar 下发，不再重复叠加。
  .status-bar,
  .filter-summary,
  .tab-panel {
    max-width: 1180px;
    margin-right: auto;
    margin-left: auto;
    padding-right: 24px;
    padding-left: 24px;
  }

  // 底部 Tabbar 在桌面已隐藏，操作条贴底并随版心居中
  .submit-bar {
    right: auto;
    bottom: 0;
    left: 50%;
    width: min(1180px, calc(100vw - 48px));
    padding: 10px 24px;
    transform: translateX(-50%);
    border: 1px solid var(--line);
    border-bottom: none;
    border-radius: var(--r-md) var(--r-md) 0 0;
  }
}

// >=1024px：左侧栏占位后，固定操作栏改为相对内容列居中
@include desktop-sidebar {
  .submit-bar {
    left: calc(var(--shell-sidebar-w, 0px) + (100vw - var(--shell-sidebar-w, 0px)) / 2);
    width: min(1180px, calc(100vw - var(--shell-sidebar-w, 0px) - 48px));
  }
}

</style>

<style lang="scss">
// 日历按天单量角标：van-calendar 会 teleport 到 body，Vant 内部节点不带本组件的
// scoped 标记，这里必须用非 scoped 样式；只有带 calendar-day--has-orders 的日期格生效
.van-calendar__day.calendar-day--has-orders {
  color: var(--brand-deep);
  font-weight: 600;

  // Vant 把角标绝对定位在日期格底部，只改字号/颜色，不影响行高与点击区域
  .van-calendar__bottom-info {
    color: var(--brand-deep);
    font-size: 10px;
    font-weight: 600;
  }

  // 选中日底色是品牌色，角标跟随白字，避免棕底棕字看不清
  .van-calendar__selected-day .van-calendar__bottom-info {
    color: #fff8ed;
  }
}
</style>
