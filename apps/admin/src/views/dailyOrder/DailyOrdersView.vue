<template>
  <div
    ref="pageRef"
    class="daily-orders"
  >
    <!-- 查询工具条：日期切换即重新取数 -->
    <div class="toolbar">
      <!-- 移动端：日期与导出同一行，统计说明折叠为浮层 -->
      <div
        v-if="isMobile"
        class="mobile-toolbar"
      >
        <button
          type="button"
          class="date-trigger"
          aria-label="选择日期"
          @click="openDateDrawer"
        >
          <el-icon class="date-trigger-icon">
            <Calendar />
          </el-icon>
          <span class="date-trigger-text">{{ date }}</span>
          <el-icon class="date-trigger-arrow">
            <ArrowDown />
          </el-icon>
        </button>

        <div class="mobile-toolbar-actions">
          <el-dropdown
            class="export-dropdown"
            trigger="click"
            :disabled="loading || !hasData"
            @command="handleExport"
          >
            <button
              type="button"
              class="export-btn mobile-export-btn"
              :disabled="loading || !hasData"
            >
              <el-icon><Download /></el-icon>
              <span>导出</span>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  command="all"
                  :disabled="exporting"
                >
                  导出全部
                </el-dropdown-item>
                <el-dropdown-item
                  command="received"
                  :disabled="exporting"
                >
                  仅导出已收单
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>

          <el-popover
            placement="bottom-end"
            :width="280"
            trigger="click"
            :teleported="true"
            popper-class="daily-caliber-popover"
          >
            <template #reference>
              <button
                type="button"
                class="note-trigger"
                aria-label="统计说明"
              >
                <el-icon><InfoFilled /></el-icon>
                <span>统计说明</span>
              </button>
            </template>
            <p class="caliber-note mobile-caliber-note">
              统计口径：按<strong>做单时间（createdAt，北京时间自然日）</strong>统计；已排除已删除、已合并去重记录；驳回单金额按 0 计；顶部与分组中的金额为「应发预付款」，仅统计已收单且预付未作废、未冲正、未抵扣的流水。
            </p>
          </el-popover>
        </div>
      </div>

      <!-- 桌面端：保持原有布局 -->
      <template v-else>
        <div class="toolbar-main">
          <span class="toolbar-label">日期</span>
          <el-date-picker
            v-model="date"
            class="date-picker"
            type="date"
            value-format="YYYY-MM-DD"
            format="YYYY-MM-DD"
            :clearable="false"
            :editable="false"
            placeholder="选择日期"
            @change="handleDateChange"
          />
          <el-dropdown
            class="export-dropdown"
            trigger="click"
            :disabled="loading || !hasData"
            @command="handleExport"
          >
            <el-button
              class="export-btn"
              type="primary"
              :loading="exporting"
              :disabled="loading || !hasData"
            >
              导出 Excel
              <el-icon class="el-icon--right">
                <ArrowDown />
              </el-icon>
            </el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  command="all"
                  :disabled="exporting"
                >
                  导出全部
                </el-dropdown-item>
                <el-dropdown-item
                  command="received"
                  :disabled="exporting"
                >
                  仅导出已收单
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
        <p class="caliber-note">
          统计口径：按<strong>做单时间（createdAt，北京时间自然日）</strong>统计；已排除已删除、已合并去重记录；驳回单金额按 0 计；顶部与分组中的金额为「应发预付款」，仅统计已收单且预付未作废、未冲正、未抵扣的流水。
        </p>
      </template>
    </div>

    <!-- 移动端下拉刷新指示器（桌面端隐藏） -->
    <div
      class="pull-refresh"
      :style="{ height: `${offset}px` }"
    >
      <span v-if="offset > 0">{{ hintText }}</span>
    </div>

    <!-- 移动端日期选择：底部抽屉 + 月历，选中即重新取数 -->
    <el-drawer
      v-model="dateDrawerVisible"
      direction="btt"
      size="auto"
      :with-header="false"
      append-to-body
      class="date-picker-drawer"
    >
      <div class="date-drawer">
        <div class="date-drawer-head">
          <span>选择日期</span>
          <el-button
            link
            type="primary"
            @click="dateDrawerVisible = false"
          >
            取消
          </el-button>
        </div>
        <el-calendar
          v-model="calendarDate"
          class="date-calendar"
        >
          <template #date-cell="{ data: cell }">
            <button
              type="button"
              class="calendar-day"
              :class="{
                'is-active': cell.day === date,
                'is-other-month': cell.type !== 'current-month',
              }"
              @click="handleMobileDateSelect(cell.day)"
            >
              {{ Number(cell.day.slice(-2)) }}
            </button>
          </template>
        </el-calendar>
      </div>
    </el-drawer>

    <LoadFailed
      v-if="loadError"
      message="每日收单数据加载失败"
      :retrying="loading"
      @retry="fetchData"
    />
    <template v-else>
      <!-- 排序视角：仅切换前端分组层级，不重新请求、不改变金额口径 -->
      <div class="mode-switch">
        <span class="mode-switch-label">排序视角</span>
        <div
          class="mode-segmented"
          role="group"
          aria-label="排序视角"
        >
          <button
            type="button"
            class="mode-btn"
            :class="{ active: mode === 'submit' }"
            :aria-pressed="mode === 'submit'"
            @click="setMode('submit')"
          >
            交单模式
          </button>
          <button
            type="button"
            class="mode-btn"
            :class="{ active: mode === 'prepay' }"
            :aria-pressed="mode === 'prepay'"
            @click="setMode('prepay')"
          >
            预付模式
          </button>
        </div>
        <span class="mode-tip">
          {{ mode === 'submit' ? '按渠道分组，再按团队汇总交单记录' : '按团队分组，再按渠道核算应发预付款' }}
        </span>
      </div>

      <!-- 当日汇总 -->
      <div
        v-loading="loading"
        class="summary-card"
      >
        <div class="summary-item">
          <span class="summary-label">日期</span>
          <span class="summary-value">{{ data?.date || date }}</span>
        </div>
        <div class="summary-item">
          <span class="summary-label">总单数</span>
          <span class="summary-value">{{ data?.total.orderCount || 0 }} 单</span>
        </div>
        <div class="summary-item">
          <span class="summary-label">总预付款</span>
          <span class="summary-value amount">¥{{ formatCents(data?.total.prepayAmountCents || 0) }}</span>
        </div>
        <div class="summary-item">
          <span class="summary-label">已收单</span>
          <span class="summary-value received">{{ receivedTotal }} / {{ data?.total.orderCount || 0 }} 单</span>
        </div>
        <div class="summary-item">
          <span class="summary-label">待收单</span>
          <span class="summary-value">
            <el-button
              size="small"
              type="primary"
              :disabled="submittedUnreceivedTotal === 0"
              :loading="receivingSubmitted"
              @click="handleReceiveSubmitted"
            >
              收下全部已交单（{{ submittedUnreceivedTotal }}）
            </el-button>
          </span>
        </div>
        <div class="summary-item">
          <span class="summary-label">渠道经理</span>
          <span class="summary-value">{{ groups.length }} 位</span>
        </div>
      </div>

      <el-empty
        v-if="!loading && !hasData"
        description="当日暂无做单数据"
      />

      <div
        v-else-if="hasData"
        class="manager-groups"
      >
        <!-- 桌面：一级分组卡片 + 组内二级分段表格（交单/预付模式共用同一套渲染） -->
        <template v-if="!isMobile">
          <section
            v-for="section in viewSections"
            :key="section.key"
            class="manager-card"
          >
            <header class="manager-header">
              <div class="manager-title">
                <span class="manager-name">{{ section.title }}</span>
                <span
                  v-if="section.subtitle"
                  class="manager-team"
                >{{ section.subtitle }}</span>
              </div>
              <div
                v-if="mode === 'prepay'"
                class="team-payment-row"
              >
                <TeamPaymentSummary
                  :team-name="section.title"
                  :team-user-id="section.paymentTeamUserId"
                  :payment="section.payment"
                />
              </div>
              <div
                v-if="section.filterKey"
                class="team-filter"
                role="group"
                :aria-label="`${section.title} 收单状态筛选`"
              >
                <button
                  type="button"
                  class="team-filter-btn"
                  :class="{ active: filterOf(section.filterKey) === 'received' }"
                  @click="toggleFilter(section.filterKey, 'received')"
                >
                  只看已收单
                </button>
                <button
                  type="button"
                  class="team-filter-btn"
                  :class="{ active: filterOf(section.filterKey) === 'unreceived' }"
                  @click="toggleFilter(section.filterKey, 'unreceived')"
                >
                  只看未收单
                </button>
                <button
                  type="button"
                  class="team-filter-btn"
                  :class="{ active: filterOf(section.filterKey) === 'submitted' }"
                  @click="toggleFilter(section.filterKey, 'submitted')"
                >
                  只看已交单
                </button>
                <button
                  type="button"
                  class="team-filter-btn"
                  :class="{ active: filterOf(section.filterKey) === 'unsubmitted' }"
                  @click="toggleFilter(section.filterKey, 'unsubmitted')"
                >
                  只看未交单
                </button>
              </div>
              <div class="manager-subtotal">
                <span>{{ section.orderCount }} 单</span>
                <span class="received-count">已收单 {{ section.receivedCount || 0 }}</span>
                <span class="amount">应发预付款 ¥{{ formatCents(section.prepayAmountCents) }}</span>
                <span
                  v-if="filterOf(section.filterKey) !== 'all'"
                  class="team-stat-hint"
                >· 按全部订单统计</span>
              </div>
              <button
                v-if="section.filterKey && sectionPendingPrepayCount(section) > 0"
                type="button"
                class="batch-pay-btn"
                :disabled="batchPayingKey !== null"
                @click="handleBatchPrepayPaid({
                  key: section.filterKey,
                  teamName: section.title,
                  count: sectionPendingPrepayCount(section),
                  amountCents: sectionPendingPrepayAmount(section),
                  orders: section.blocks.flatMap((block) => block.orders),
                })"
              >
                {{ batchPayingKey === section.filterKey
                  ? '打款中…'
                  : `批量打款预付 ${sectionPendingPrepayCount(section)}` }}
              </button>
            </header>

            <div
              v-if="section.filterKey && sectionEmpty(section)"
              class="team-empty section-empty"
            >
              {{ filterEmptyText(section.filterKey) }}
            </div>

            <div
              v-for="block in visibleBlocks(section)"
              :key="block.key"
              class="team-block"
            >
              <div class="team-header">
                <span class="team-name">{{ block.title }}</span>
                <span
                  v-if="block.subtitle"
                  class="team-subtitle"
                >{{ block.subtitle }}</span>
                <div
                  v-if="block.showFilter"
                  class="team-filter"
                  role="group"
                  :aria-label="`${block.title} 收单状态筛选`"
                >
                  <button
                    type="button"
                    class="team-filter-btn"
                    :class="{ active: filterOf(block.filterKey) === 'received' }"
                    @click="toggleFilter(block.filterKey, 'received')"
                  >
                    只看已收单
                  </button>
                  <button
                    type="button"
                    class="team-filter-btn"
                    :class="{ active: filterOf(block.filterKey) === 'unreceived' }"
                    @click="toggleFilter(block.filterKey, 'unreceived')"
                  >
                    只看未收单
                  </button>
                  <button
                    type="button"
                    class="team-filter-btn"
                    :class="{ active: filterOf(block.filterKey) === 'submitted' }"
                    @click="toggleFilter(block.filterKey, 'submitted')"
                  >
                    只看已交单
                  </button>
                  <button
                    type="button"
                    class="team-filter-btn"
                    :class="{ active: filterOf(block.filterKey) === 'unsubmitted' }"
                    @click="toggleFilter(block.filterKey, 'unsubmitted')"
                  >
                    只看未交单
                  </button>
                </div>
                <span class="team-subtotal">
                  小计 {{ block.orderCount }} 单 · 已收单 {{ block.receivedCount || 0 }} 单 · 应发预付款 ¥{{ formatCents(block.prepayAmountCents) }}
                  <span
                    v-if="filterOf(block.filterKey) !== 'all'"
                    class="team-stat-hint"
                  >· 按全部订单统计</span>
                </span>
                <button
                  v-if="!section.filterKey && pendingPrepayCountOfOrders(block.orders) > 0"
                  type="button"
                  class="batch-pay-btn"
                  :disabled="batchPayingKey !== null"
                  @click="handleBatchPrepayPaid({
                    key: block.key,
                    teamName: block.team.teamName,
                    managerId: block.group.managerId,
                    count: pendingPrepayCountOfOrders(block.orders),
                    amountCents: pendingPrepayAmountOfOrders(block.orders),
                    orders: block.orders,
                  })"
                >
                  {{ batchPayingKey === block.key
                    ? '打款中…'
                    : `批量打款预付 ${pendingPrepayCountOfOrders(block.orders)}` }}
                </button>
              </div>
              <el-table
                v-if="filteredBlockOrders(block).length"
                :data="filteredBlockOrders(block)"
                size="small"
                border
                class="order-table"
              >
                <el-table-column
                  prop="productName"
                  label="产品名称"
                  min-width="180"
                  show-overflow-tooltip
                >
                  <template #default="{ row }">
                    <span>{{ row.productName || '-' }}</span>
                    <el-tag
                      v-if="row.optionLabel"
                      size="small"
                      type="info"
                      style="margin-left: 6px;"
                    >
                      {{ row.optionLabel }}
                    </el-tag>
                  </template>
                </el-table-column>
                <el-table-column
                  prop="remark"
                  label="备注"
                  min-width="160"
                  show-overflow-tooltip
                >
                  <template #default="{ row }">
                    <span :class="{ 'remark-empty': !row.remark }">{{ row.remark || '--' }}</span>
                  </template>
                </el-table-column>
                <el-table-column
                  prop="userName"
                  label="用户姓名"
                  width="110"
                  show-overflow-tooltip
                />
                <el-table-column
                  prop="userPhone"
                  label="手机号"
                  width="130"
                >
                  <template #default="{ row }">
                    {{ maskPhone(row.userPhone) }}
                  </template>
                </el-table-column>
                <el-table-column
                  prop="productPrice"
                  label="推广费"
                  width="100"
                  align="right"
                >
                  <template #default="{ row }">
                    <span style="font-weight: 500;">{{ displayProductPrice(row) }}</span>
                  </template>
                </el-table-column>
                <el-table-column
                  prop="status"
                  label="状态"
                  width="100"
                  align="center"
                >
                  <template #default="{ row }">
                    <el-tag :type="statusTagType(row.status)">
                      {{ statusText(row.status) }}
                    </el-tag>
                  </template>
                </el-table-column>
                <el-table-column
                  label="审核结果"
                  width="120"
                  show-overflow-tooltip
                >
                  <template #default="{ row }">
                    <span :style="row.status === 'rejected' ? 'color: #f56c6c;' : ''">{{ auditResultText(row) }}</span>
                  </template>
                </el-table-column>
                <el-table-column
                  label="已交单"
                  width="90"
                  align="center"
                >
                  <template #default="{ row }">
                    <el-tag
                      size="small"
                      :type="row.submitted ? 'warning' : 'info'"
                      :effect="row.submitted ? 'dark' : 'plain'"
                    >
                      {{ row.submitted ? '已交单' : '未交单' }}
                    </el-tag>
                  </template>
                </el-table-column>
                <el-table-column
                  label="已收单"
                  width="100"
                  align="center"
                >
                  <template #default="{ row }">
                    <el-tag
                      size="small"
                      :type="row.received ? 'success' : 'info'"
                      :effect="row.received ? 'dark' : 'plain'"
                    >
                      {{ row.received ? '已收单' : '未收单' }}
                    </el-tag>
                  </template>
                </el-table-column>
                <el-table-column
                  label="当天预付比例"
                  width="120"
                  align="center"
                >
                  <template #default="{ row }">
                    <div class="prepay-ratio-cell">
                      <span :class="{ 'is-off': !prepayRatioView(row).enabled }">
                        {{ prepayRatioView(row).text }}
                      </span>
                      <el-tag
                        v-if="prepayRatioView(row).hint"
                        size="small"
                        type="info"
                      >
                        {{ prepayRatioView(row).hint }}
                      </el-tag>
                    </div>
                  </template>
                </el-table-column>
                <el-table-column
                  label="佣金阶段"
                  width="210"
                  align="center"
                >
                  <template #default="{ row }">
                    <div
                      v-if="row.commission && (row.commission.prepay || row.commission.tail)"
                      class="commission-cell"
                    >
                      <span
                        v-if="row.commission.prepay"
                        class="commission-line"
                      >
                        预付 ¥{{ formatCents(row.commission.prepay.amountCents) }}
                        <el-tag
                          size="small"
                          :type="commissionStageTagType(row.commission.prepay.status)"
                        >
                          {{ commissionStageText(row.commission.prepay.status) }}
                        </el-tag>
                      </span>
                      <span
                        v-if="row.commission.tail"
                        class="commission-line"
                      >
                        尾款 ¥{{ formatCents(row.commission.tail.amountCents) }}
                        <el-tag
                          size="small"
                          :type="commissionStageTagType(row.commission.tail.status)"
                        >
                          {{ commissionStageText(row.commission.tail.status) }}
                        </el-tag>
                      </span>
                    </div>
                    <span
                      v-else
                      class="commission-empty"
                    >--</span>
                  </template>
                </el-table-column>
                <el-table-column
                  label="操作"
                  width="150"
                  align="center"
                >
                  <template #default="{ row }">
                    <div class="row-actions">
                      <el-button
                        link
                        type="primary"
                        class="received-action"
                        :loading="togglingId === row.id"
                        @click="handleToggleReceived(row, block.team, block.group)"
                      >
                        {{ row.received ? '取消标记' : '标记已收单' }}
                      </el-button>
                      <el-button
                        link
                        type="primary"
                        class="remark-action"
                        @click="openRemarkDialog(row, block.team, block.group)"
                      >
                        备注
                      </el-button>
                    </div>
                  </template>
                </el-table-column>
                <el-table-column
                  label="做单时间"
                  width="160"
                  align="center"
                >
                  <template #default="{ row }">
                    {{ formatTime(row.createdAt) }}
                  </template>
                </el-table-column>
                <el-table-column
                  label="完成时间"
                  width="160"
                  align="center"
                >
                  <template #default="{ row }">
                    {{ row.completedAt ? formatTime(row.completedAt) : '--' }}
                  </template>
                </el-table-column>
                <el-table-column
                  label="发放日期"
                  width="160"
                  align="center"
                >
                  <template #default="{ row }">
                    {{ row.settledAt ? formatTime(row.settledAt) : '--' }}
                  </template>
                </el-table-column>
              </el-table>
              <div
                v-else
                class="team-empty"
              >
                {{ blockEmptyText(block) }}
              </div>
            </div>
          </section>
        </template>

        <!-- 移动端：一级分组可折叠，组内二级分段使用卡片，不出现宽表格 -->
        <template v-else>
          <section
            v-for="section in viewSections"
            :key="section.key"
            class="manager-collapse"
          >
            <!-- 预付模式：团队级筛选放在折叠头之外（折叠头本身是按钮，不能嵌套按钮） -->
            <div
              v-if="section.filterKey"
              class="mobile-section-filter"
            >
              <div
                v-if="mode === 'prepay'"
                class="team-payment-row"
              >
                <TeamPaymentSummary
                  :team-name="section.title"
                  :team-user-id="section.paymentTeamUserId"
                  :payment="section.payment"
                />
              </div>
              <div
                class="team-filter"
                role="group"
                :aria-label="`${section.title} 收单状态筛选`"
              >
                <button
                  type="button"
                  class="team-filter-btn"
                  :class="{ active: filterOf(section.filterKey) === 'received' }"
                  @click="toggleFilter(section.filterKey, 'received')"
                >
                  只看已收单
                </button>
                <button
                  type="button"
                  class="team-filter-btn"
                  :class="{ active: filterOf(section.filterKey) === 'unreceived' }"
                  @click="toggleFilter(section.filterKey, 'unreceived')"
                >
                  只看未收单
                </button>
                <button
                  type="button"
                  class="team-filter-btn"
                  :class="{ active: filterOf(section.filterKey) === 'submitted' }"
                  @click="toggleFilter(section.filterKey, 'submitted')"
                >
                  只看已交单
                </button>
                <button
                  type="button"
                  class="team-filter-btn"
                  :class="{ active: filterOf(section.filterKey) === 'unsubmitted' }"
                  @click="toggleFilter(section.filterKey, 'unsubmitted')"
                >
                  只看未交单
                </button>
              </div>
              <span
                v-if="filterOf(section.filterKey) !== 'all'"
                class="team-stat-hint"
              >· 按全部订单统计</span>
              <button
                v-if="sectionPendingPrepayCount(section) > 0"
                type="button"
                class="batch-pay-btn"
                :disabled="batchPayingKey !== null"
                @click="handleBatchPrepayPaid({
                  key: section.filterKey,
                  teamName: section.title,
                  count: sectionPendingPrepayCount(section),
                  amountCents: sectionPendingPrepayAmount(section),
                  orders: section.blocks.flatMap((block) => block.orders),
                })"
              >
                {{ batchPayingKey === section.filterKey
                  ? '打款中…'
                  : `批量打款预付 ${sectionPendingPrepayCount(section)}` }}
              </button>
            </div>

            <button
              type="button"
              class="collapse-header"
              :aria-expanded="expandedSectionKey === section.key"
              @click="toggleSection(section.key)"
            >
              <span class="collapse-main">
                <span class="manager-name">{{ section.title }}</span>
                <span
                  v-if="section.subtitle"
                  class="collapse-sub"
                >{{ section.subtitle }}</span>
                <span class="collapse-meta">
                  {{ section.orderCount }} 单 · 已收单 {{ section.receivedCount || 0 }} 单 · 应发预付款 ¥{{ formatCents(section.prepayAmountCents) }}
                </span>
              </span>
              <el-icon
                class="collapse-arrow"
                :class="{ expanded: expandedSectionKey === section.key }"
              >
                <ArrowDown />
              </el-icon>
            </button>

            <div
              v-if="expandedSectionKey === section.key"
              class="collapse-body"
            >
              <!-- 预付模式下团队筛选后整组无匹配：只给一个空态，避免多个空分段 -->
              <div
                v-if="section.filterKey && sectionEmpty(section)"
                class="team-empty section-empty"
              >
                {{ filterEmptyText(section.filterKey) }}
              </div>

              <div
                v-for="block in visibleBlocks(section)"
                :key="block.key"
                class="mobile-team"
              >
                <div class="mobile-team-header">
                  <div class="mobile-team-title">
                    <span class="team-name">{{ block.title }}</span>
                    <span
                      v-if="block.subtitle"
                      class="team-subtitle"
                    >{{ block.subtitle }}</span>
                    <div
                      v-if="block.showFilter"
                      class="team-filter"
                      role="group"
                      :aria-label="`${block.title} 收单状态筛选`"
                    >
                      <button
                        type="button"
                        class="team-filter-btn"
                        :class="{ active: filterOf(block.filterKey) === 'received' }"
                        @click="toggleFilter(block.filterKey, 'received')"
                      >
                        只看已收单
                      </button>
                      <button
                        type="button"
                        class="team-filter-btn"
                        :class="{ active: filterOf(block.filterKey) === 'unreceived' }"
                        @click="toggleFilter(block.filterKey, 'unreceived')"
                      >
                        只看未收单
                      </button>
                      <button
                        type="button"
                        class="team-filter-btn"
                        :class="{ active: filterOf(block.filterKey) === 'submitted' }"
                        @click="toggleFilter(block.filterKey, 'submitted')"
                      >
                        只看已交单
                      </button>
                      <button
                        type="button"
                        class="team-filter-btn"
                        :class="{ active: filterOf(block.filterKey) === 'unsubmitted' }"
                        @click="toggleFilter(block.filterKey, 'unsubmitted')"
                      >
                        只看未交单
                      </button>
                    </div>
                  </div>
                  <span class="team-subtotal">
                    小计 {{ block.orderCount }} 单 · 已收单 {{ block.receivedCount || 0 }} 单 · 应发预付款 ¥{{ formatCents(block.prepayAmountCents) }}
                    <span
                      v-if="filterOf(block.filterKey) !== 'all'"
                      class="team-stat-hint"
                    >· 按全部订单统计</span>
                  </span>
                  <button
                    v-if="!section.filterKey && pendingPrepayCountOfOrders(block.orders) > 0"
                    type="button"
                    class="batch-pay-btn"
                    :disabled="batchPayingKey !== null"
                    @click="handleBatchPrepayPaid({
                      key: block.key,
                      teamName: block.team.teamName,
                      managerId: block.group.managerId,
                      count: pendingPrepayCountOfOrders(block.orders),
                      amountCents: pendingPrepayAmountOfOrders(block.orders),
                      orders: block.orders,
                    })"
                  >
                    {{ batchPayingKey === block.key
                      ? '打款中…'
                      : `批量打款预付 ${pendingPrepayCountOfOrders(block.orders)}` }}
                  </button>
                </div>

                <!-- 筛选后无匹配订单：给出空态提示，避免出现空白区域 -->
                <div
                  v-if="!filteredBlockOrders(block).length"
                  class="team-empty"
                >
                  {{ blockEmptyText(block) }}
                </div>
                <!-- 移动端左滑标记：每条订单卡片一行，状态与桌面端一致 -->
                <SwipeActionCell
                  v-for="order in filteredBlockOrders(block)"
                  :key="order.id"
                  class="order-swipe"
                  :data-swipe-order="order.id"
                  :open="openOrderId === order.id"
                  @update:open="handleSwipeOpen(order.id, $event)"
                >
                  <article class="order-card">
                    <div class="card-top">
                      <span class="card-product">{{ order.productName || '-' }}</span>
                      <div class="card-tags">
                        <el-tag
                          size="small"
                          :type="order.submitted ? 'warning' : 'info'"
                          :effect="order.submitted ? 'dark' : 'plain'"
                        >
                          {{ order.submitted ? '已交单' : '未交单' }}
                        </el-tag>
                        <el-tag
                          size="small"
                          :type="order.received ? 'success' : 'info'"
                          :effect="order.received ? 'dark' : 'plain'"
                        >
                          {{ order.received ? '已收单' : '未收单' }}
                        </el-tag>
                        <el-tag
                          :type="statusTagType(order.status)"
                          size="small"
                        >
                          {{ statusText(order.status) }}
                        </el-tag>
                      </div>
                    </div>
                    <div class="card-row">
                      <span class="card-label">规格</span>
                      <span class="card-value">{{ order.optionLabel || '--' }}</span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">备注</span>
                      <button
                        type="button"
                        class="card-remark-btn"
                        :class="{ 'is-empty': !order.remark }"
                        @click="openRemarkDialog(order, block.team, block.group)"
                      >
                        {{ order.remark || '填写备注' }}
                      </button>
                    </div>
                    <div class="card-row">
                      <span class="card-label">客户</span>
                      <span class="card-value">{{ order.userName || '-' }} · {{ maskPhone(order.userPhone) }}</span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">做单时间</span>
                      <span class="card-value">{{ formatTime(order.createdAt, '--') }}</span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">审核结果</span>
                      <span
                        class="card-value"
                        :class="{ rejected: order.status === 'rejected' }"
                      >{{ auditResultText(order) }}</span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">推广费</span>
                      <span class="card-value price">¥{{ displayProductPrice(order) }}</span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">预付比例</span>
                      <span class="card-value">
                        <span :class="{ 'prepay-ratio-off': !prepayRatioView(order).enabled }">
                          {{ prepayRatioView(order).text }}
                        </span>
                        <el-tag
                          v-if="prepayRatioView(order).hint"
                          size="small"
                          type="info"
                          style="margin-left: 6px;"
                        >
                          {{ prepayRatioView(order).hint }}
                        </el-tag>
                      </span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">佣金阶段</span>
                      <span class="card-value commission-value">
                        <template v-if="order.commission && (order.commission.prepay || order.commission.tail)">
                          <span
                            v-if="order.commission.prepay"
                            class="commission-chip"
                          >
                            预付 ¥{{ formatCents(order.commission.prepay.amountCents) }} ·
                            {{ commissionStageText(order.commission.prepay.status) }}
                          </span>
                          <span
                            v-if="order.commission.tail"
                            class="commission-chip"
                          >
                            尾款 ¥{{ formatCents(order.commission.tail.amountCents) }} ·
                            {{ commissionStageText(order.commission.tail.status) }}
                          </span>
                        </template>
                        <template v-else>--</template>
                      </span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">完成时间</span>
                      <span class="card-value">
                        {{ order.completedAt ? formatTime(order.completedAt) : '--' }}
                      </span>
                    </div>
                    <div
                      v-if="order.received && order.receivedByName"
                      class="card-row"
                    >
                      <span class="card-label">标记人</span>
                      <span class="card-value">{{ order.receivedByName }}</span>
                    </div>
                  </article>
                  <template #actions>
                    <button
                      type="button"
                      class="swipe-action"
                      :class="order.received ? 'is-offline is-unmarked' : 'is-success is-received'"
                      :data-order-id="order.id"
                      :disabled="togglingId === order.id"
                      @click="handleToggleReceived(order, block.team, block.group)"
                    >
                      {{ order.received ? '取消标记' : '标记已收单' }}
                    </button>
                  </template>
                </SwipeActionCell>
              </div>
            </div>
          </section>
        </template>
      </div>
    </template>

    <!-- 收单备注：收单确认时填写，也可随时修正；备注隶属该条做单数据，全局展示 -->
    <el-dialog
      v-model="remarkDialogVisible"
      :title="remarkMode === 'receive' ? '收单确认 · 填写备注' : '编辑备注'"
      width="420px"
      class="remark-dialog"
      append-to-body
    >
      <div class="remark-dialog-body">
        <p class="remark-dialog-product">
          {{ remarkTargetOrder?.productName || '-' }}
          <span v-if="remarkTargetOrder?.optionLabel">· {{ remarkTargetOrder.optionLabel }}</span>
        </p>
        <p class="remark-dialog-tip">
          备注归属该条做单数据，用于区分复合码内的子任务名称；保存后在各端做单记录中展示。
        </p>
        <textarea
          v-model="remarkDraft"
          class="remark-input"
          rows="3"
          :maxlength="REMARK_MAX_LENGTH"
          placeholder="填写子任务名称或其它说明（选填）"
        />
        <div class="remark-counter">
          {{ remarkDraft.length }} / {{ REMARK_MAX_LENGTH }}
        </div>
        <p
          v-if="remarkMode === 'receive'"
          class="remark-dialog-tip"
        >
          确认后将同时把该条做单数据标记为已收单。
        </p>
      </div>
      <template #footer>
        <div class="remark-dialog-footer">
          <el-button @click="remarkDialogVisible = false">
            取消
          </el-button>
          <el-button
            type="primary"
            class="remark-save-btn"
            :loading="remarkSaving"
            :disabled="remarkSaving"
            @click="handleConfirmRemark"
          >
            {{ remarkMode === 'receive' ? '确认收单' : '保存备注' }}
          </el-button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowDown, Calendar, Download, InfoFilled } from '@element-plus/icons-vue'
import { get, post, put } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { Order } from '@promo/shared/types'
import LoadFailed from '../../components/LoadFailed.vue'
import SwipeActionCell from '@promo/shared/components/SwipeActionCell.vue'
import TeamPaymentSummary from './components/TeamPaymentSummary.vue'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import {
  auditResultText,
  commissionStageTagType,
  commissionStageText,
  displayProductPrice,
  formatCents,
  formatTime,
  maskPhone,
  statusTagType,
  statusText,
} from '../commission/utils'
import {
  dailyOrderFilterKey,
  downloadDailyOrdersExcel,
  downloadPrepayPaidExcel,
  prepayRatioView,
  readDailyOrderMode,
  saveDailyOrderMode,
  todayDate,
} from './utils'
import type { DailyOrderExportMode, DailyOrderExportScope } from './utils'
import type {
  DailyOrderManagerGroup,
  DailyOrderResult,
  DailyOrderTeamGroup,
  DailyOrderTeamPayment,
  DailyPrepayBatchPaidResult,
  ReceiveSubmittedResult,
} from './types'

const { isMobile } = useIsMobile()

const date = ref(todayDate())
const loading = ref(false)
const exporting = ref(false)
const loadError = ref(false)
const data = ref<DailyOrderResult | null>(null)
// 2.9：只接受最后一次取数的响应；并校验响应日期与所选日期一致
let fetchSeq = 0
const isValidDateValue = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const parsed = new Date(year, month - 1, day)
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day
}
// 移动端同一时刻只展开一个一级分组
const expandedSectionKey = ref<string | null>(null)
// 移动端同一时刻只展开一条订单卡片的左滑菜单
const openOrderId = ref<string | null>(null)
// 正在提交标记的订单，防止重复点击
const togglingId = ref<string | null>(null)
// 正在批量打款的团队键，防止重复提交
const batchPayingKey = ref<string | null>(null)
// 「收下全部已交单」进行中标记，防止重复提交
const receivingSubmitted = ref(false)
// 移动端底部日期抽屉
const dateDrawerVisible = ref(false)
const calendarDate = ref(new Date(`${date.value}T00:00:00`))

// 收单备注最大长度（与服务端 orders.remark 列一致）
const REMARK_MAX_LENGTH = 500
// 收单备注弹窗：receive=收单确认时填写，edit=单独修正备注
const remarkDialogVisible = ref(false)
const remarkSaving = ref(false)
const remarkMode = ref<'receive' | 'edit'>('receive')
const remarkDraft = ref('')
const remarkTarget = ref<{
  order: Order
  team: DailyOrderTeamGroup
  group: DailyOrderManagerGroup
} | null>(null)
const remarkTargetOrder = computed(() => remarkTarget.value?.order || null)

const groups = computed<DailyOrderManagerGroup[]>(() => data.value?.groups || [])
const hasData = computed(() => (data.value?.total.orderCount || 0) > 0)
const receivedTotal = computed(() => data.value?.total.receivedCount || 0)

/** 当日已交单且未收单的单数：批量收单按钮的数量展示与可用性判断 */
const submittedUnreceivedTotal = computed(() => {
  if (!data.value) return 0
  let count = 0
  for (const group of data.value.groups) {
    for (const team of group.teams) {
      for (const order of team.orders) {
        if (order.submitted && !order.received) count += 1
      }
    }
  }
  return count
})

const groupKey = (group: DailyOrderManagerGroup) => group.managerId || 'unassigned'

/**
 * 排序视角：
 * - submit（交单模式）：渠道经理 → 团队，适合按渠道汇总交单记录
 * - prepay（预付模式）：团队 → 渠道经理，适合核算各团队应发预付款
 * 两种模式共用同一份接口数据，仅在前端重排，不新增请求。
 */
const mode = ref<DailyOrderExportMode>(readDailyOrderMode())

/** 二级分段：交单模式下是一个团队，预付模式下是一个渠道 */
interface OrderBlock {
  key: string
  title: string
  subtitle?: string
  orderCount: number
  receivedCount: number
  prepayAmountCents: number
  orders: Order[]
  /** 行筛选所属团队键 */
  filterKey: string
  /** 是否在本行渲染「只看已收单/未收单」 */
  showFilter: boolean
  team: DailyOrderTeamGroup
  group: DailyOrderManagerGroup
}

/** 一级分组：交单模式下是渠道经理，预付模式下是团队 */
interface OrderSection {
  key: string
  title: string
  subtitle?: string
  orderCount: number
  receivedCount: number
  prepayAmountCents: number
  /** 一级分组自身的团队筛选键（仅预付模式） */
  filterKey?: string
  /** 团队收款信息（仅预付模式，服务端已脱敏） */
  payment?: DailyOrderTeamPayment | null
  /** 团队主账户 ID，用于查看完整收款信息（仅预付模式） */
  paymentTeamUserId?: string
  blocks: OrderBlock[]
}

const submitSections = (source: DailyOrderManagerGroup[]): OrderSection[] =>
  source.map((group) => {
    const managerKey = groupKey(group)
    return {
      key: `submit:${managerKey}`,
      title: group.managerName,
      subtitle:
        group.managerTeamName && group.managerTeamName !== group.managerName
          ? group.managerTeamName
          : undefined,
      orderCount: group.orderCount,
      receivedCount: group.receivedCount || 0,
      prepayAmountCents: group.prepayAmountCents,
      blocks: group.teams.map((team) => {
        const filterKey = dailyOrderFilterKey('submit', group.managerId, team.teamName)
        return {
          key: filterKey,
          title: `团队：${team.teamName}`,
          orderCount: team.orderCount,
          receivedCount: team.receivedCount || 0,
          prepayAmountCents: team.prepayAmountCents,
          orders: team.orders,
          filterKey,
          showFilter: true,
          team,
          group,
        }
      }),
    }
  })

const prepaySections = (source: DailyOrderManagerGroup[]): OrderSection[] => {
  const sections = new Map<string, OrderSection>()
  source.forEach((group) => {
    const managerKey = groupKey(group)
    group.teams.forEach((team) => {
      const sectionKey = dailyOrderFilterKey('prepay', group.managerId, team.teamName)
      let section = sections.get(sectionKey)
      if (!section) {
        section = {
          key: sectionKey,
          title: team.teamName,
          orderCount: 0,
          receivedCount: 0,
          prepayAmountCents: 0,
          // 筛选按团队维度生效，覆盖该团队下所有渠道
          filterKey: sectionKey,
          // 同名团队跨渠道合并，收款信息取第一个团队分组（同一团队一张卡）
          payment: team.payment,
          paymentTeamUserId: team.teamUserId,
          blocks: [],
        }
        sections.set(sectionKey, section)
      }
      section.orderCount += team.orderCount
      section.receivedCount += team.receivedCount || 0
      section.prepayAmountCents += team.prepayAmountCents
      section.blocks.push({
        key: `${sectionKey}::${managerKey}`,
        title: `渠道：${group.managerName}`,
        subtitle:
          group.managerTeamName && group.managerTeamName !== group.managerName
            ? group.managerTeamName
            : undefined,
        orderCount: team.orderCount,
        receivedCount: team.receivedCount || 0,
        prepayAmountCents: team.prepayAmountCents,
        orders: team.orders,
        filterKey: sectionKey,
        showFilter: false,
        team,
        group,
      })
    })
  })
  return [...sections.values()]
}

const viewSections = computed<OrderSection[]>(() =>
  mode.value === 'prepay' ? prepaySections(groups.value) : submitSections(groups.value)
)

/** 团队内的待打款预付：只认已收单且预付状态仍为 pending */
const pendingPrepayOfOrders = (orders: Order[]) =>
  orders.filter((order) => order.received && order.commission?.prepay?.status === 'pending')

const pendingPrepayCountOfOrders = (orders: Order[]) => pendingPrepayOfOrders(orders).length

const pendingPrepayAmountOfOrders = (orders: Order[]) =>
  pendingPrepayOfOrders(orders).reduce(
    (sum, order) => sum + (Number(order.commission?.prepay?.amountCents) || 0),
    0
  )

/** 预付模式下按团队聚合，按钮口径与团队小计一致 */
const sectionPendingPrepayCount = (section: OrderSection) =>
  section.blocks.reduce((sum, block) => sum + pendingPrepayCountOfOrders(block.orders), 0)

const sectionPendingPrepayAmount = (section: OrderSection) =>
  section.blocks.reduce((sum, block) => sum + pendingPrepayAmountOfOrders(block.orders), 0)

/**
 * 团队内收单/交单状态筛选：仅影响列表行显示，不参与任何金额/单数汇总。
 * 键带模式前缀，交单模式按「经理 + 团队」隔离，预付模式按团队聚合。
 */
type TeamFilter = 'all' | 'received' | 'unreceived' | 'submitted' | 'unsubmitted'
const teamFilters = reactive<Record<string, TeamFilter>>({})

const filterOf = (key?: string | null): TeamFilter => (key && teamFilters[key]) || 'all'

// 互斥切换：再次点击当前已选中的按钮即回到「全部」
const toggleFilter = (key: string | null | undefined, value: Exclude<TeamFilter, 'all'>) => {
  if (!key) return
  teamFilters[key] = teamFilters[key] === value ? 'all' : value
}

const filteredBlockOrders = (block: OrderBlock): Order[] => {
  const filter = filterOf(block.filterKey)
  if (filter === 'received') return block.orders.filter((order) => order.received)
  if (filter === 'unreceived') return block.orders.filter((order) => !order.received)
  if (filter === 'submitted') return block.orders.filter((order) => order.submitted)
  if (filter === 'unsubmitted') return block.orders.filter((order) => !order.submitted)
  return block.orders
}

const FILTER_EMPTY_TEXTS: Record<Exclude<TeamFilter, 'all'>, string> = {
  received: '该分组暂无已收单订单',
  unreceived: '该分组暂无未收单订单',
  submitted: '该分组暂无已交单订单',
  unsubmitted: '该分组暂无未交单订单',
}

const filterEmptyText = (key?: string | null) => {
  const filter = filterOf(key)
  return filter === 'all' ? '' : FILTER_EMPTY_TEXTS[filter]
}

const blockEmptyText = (block: OrderBlock) => filterEmptyText(block.filterKey)

// 预付模式下筛选作用于整个团队：整组无匹配时只展示一个空态
const sectionEmpty = (section: OrderSection) =>
  !section.blocks.some((block) => filteredBlockOrders(block).length)

const visibleBlocks = (section: OrderSection): OrderBlock[] => {
  if (!section.filterKey) return section.blocks
  return section.blocks.filter((block) => filteredBlockOrders(block).length)
}

const FILTER_LABELS: Record<Exclude<TeamFilter, 'all'>, string> = {
  received: '只看已收单',
  unreceived: '只看未收单',
  submitted: '只看已交单',
  unsubmitted: '只看未交单',
}

// 当前视角下生效的团队筛选说明，导出时写入表头
const activeFilterLabels = computed<string[]>(() => {
  const labels: string[] = []
  viewSections.value.forEach((section) => {
    if (section.filterKey) {
      const value = filterOf(section.filterKey)
      if (value !== 'all') {
        labels.push(`${section.title}：${FILTER_LABELS[value]}`)
      }
    }
    section.blocks.forEach((block) => {
      if (!block.showFilter) return
      const value = filterOf(block.filterKey)
      if (value !== 'all') {
        labels.push(`${block.title.replace(/^团队：/, '')}：${FILTER_LABELS[value]}`)
      }
    })
  })
  return labels
})

// 只取当前视角的筛选，避免另一视角残留状态影响导出
const currentModeFilters = (): Record<string, TeamFilter> => {
  const prefix = mode.value === 'prepay' ? 'prepay:' : 'submit:'
  const active: Record<string, TeamFilter> = {}
  Object.entries(teamFilters).forEach(([key, value]) => {
    if (key.startsWith(prefix) && value && value !== 'all') active[key] = value
  })
  return active
}

// 切换视角只重排前端数据，不重新请求接口；同时记住该选择
const setMode = (next: DailyOrderExportMode) => {
  if (mode.value === next) return
  mode.value = next
  saveDailyOrderMode(next)
  openOrderId.value = null
  expandedSectionKey.value = null
}

const resetTeamFilters = () => {
  Object.keys(teamFilters).forEach((key) => delete teamFilters[key])
}

/**
 * @param preserveView 下拉刷新时保留当前视角、团队筛选与分组展开状态；
 * 切换日期时保持原有行为（重置筛选并按端别初始化展开状态）
 */
const fetchData = async ({ preserveView = false } = {}) => {
  const requestedDate = date.value
  // 日期非法时不发请求，避免后端把空/异常日期当成默认日期返回
  if (!isValidDateValue(requestedDate)) {
    if (!preserveView) {
      data.value = null
      loadError.value = true
    }
    ElMessage.error('日期格式不正确，请重新选择')
    return
  }
  const seq = ++fetchSeq
  loading.value = true
  loadError.value = false
  try {
    const res = await get<DailyOrderResult>('/admin/daily-orders', { date: requestedDate })
    // 快速切日期时，旧请求的响应不能覆盖当前日期的数据
    if (seq !== fetchSeq || requestedDate !== date.value) return
    const result = res.data || null
    // 服务端回显日期必须与请求日期一致，避免「看的是 A 天、操作的是 B 天」
    if (result && result.date !== requestedDate) {
      data.value = null
      loadError.value = true
      ElMessage.error('返回数据与所选日期不一致，请重新刷新')
      return
    }
    data.value = result
    if (!preserveView) {
      // 切换日期后重置团队筛选，避免沿用上一天的筛选状态
      resetTeamFilters()
      // 桌面默认展开第一个分组；移动端保持折叠，避免首屏过长
      expandedSectionKey.value = isMobile.value ? null : (viewSections.value[0]?.key ?? null)
    }
  } catch (error) {
    if (seq !== fetchSeq) return
    if (preserveView) {
      // 下拉刷新失败时保留已有数据，仅提示，避免整页退化为失败态
      ElMessage.error(getErrorMessage(error, '刷新失败，请重试'))
    } else {
      data.value = null
      loadError.value = true
      ElMessage.error(getErrorMessage(error, '获取每日收单数据失败'))
    }
  } finally {
    if (seq === fetchSeq) loading.value = false
  }
}

// 下拉刷新沿用当前日期、视角与团队筛选重新取数，不重置这些条件（共享实现）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(() =>
  fetchData({ preserveView: true }),
  pageRef
)

const handleDateChange = (value?: string | null) => {
  if (!value) {
    date.value = todayDate()
  }
  fetchData()
}

// 移动端：打开底部日期抽屉时定位到当前选中日期
const openDateDrawer = () => {
  calendarDate.value = new Date(`${date.value}T00:00:00`)
  dateDrawerVisible.value = true
}

// 移动端：选中日期后收起抽屉并重新取数
const handleMobileDateSelect = (day?: string) => {
  if (!day) return
  date.value = day
  dateDrawerVisible.value = false
  handleDateChange(day)
}

const toggleSection = (key: string) => {
  expandedSectionKey.value = expandedSectionKey.value === key ? null : key
}

const handleSwipeOpen = (orderId: string, open: boolean) => {
  if (open) {
    openOrderId.value = orderId
  } else if (openOrderId.value === orderId) {
    openOrderId.value = null
  }
}

/**
 * 标记/取消标记「已收单」：
 * - 标记：先弹出备注弹窗，确认时把备注与收单标记一次提交；
 * - 取消：直接提交，备注保留在订单上（备注隶属做单数据，不随标记删除）。
 * 服务端持久化后即时更新本地状态与已收单计数，金额口径不变（仅 receivedCount 增减）。
 */
const handleToggleReceived = (
  order: Order,
  team: DailyOrderTeamGroup,
  group: DailyOrderManagerGroup
) => {
  if (togglingId.value) return
  if (order.received) {
    void submitReceived(order, team, group, false)
    return
  }
  remarkTarget.value = { order, team, group }
  remarkMode.value = 'receive'
  remarkDraft.value = order.remark || ''
  remarkDialogVisible.value = true
}

/** 打开备注弹窗（单独修正备注，不改变收单状态） */
const openRemarkDialog = (
  order: Order,
  team: DailyOrderTeamGroup,
  group: DailyOrderManagerGroup
) => {
  if (togglingId.value || remarkSaving.value) return
  remarkTarget.value = { order, team, group }
  remarkMode.value = 'edit'
  remarkDraft.value = order.remark || ''
  remarkDialogVisible.value = true
}

const submitReceived = async (
  order: Order,
  team: DailyOrderTeamGroup,
  group: DailyOrderManagerGroup,
  nextReceived: boolean,
  remark?: string
): Promise<boolean> => {
  if (togglingId.value) return false
  togglingId.value = order.id
  try {
    const res = await put<{
      orderId: string
      received: boolean
      receivedAt?: string | null
      receivedByName?: string
      remark?: string
    }>(
      `/admin/daily-orders/${order.id}/received`,
      // 收单确认总是随标记提交备注（空串表示清空），取消标记不动备注
      nextReceived ? { received: true, remark: remark ?? '' } : { received: false }
    )

    const delta = nextReceived ? 1 : -1
    order.received = nextReceived
    order.receivedAt = res.data?.receivedAt || undefined
    order.receivedByName = res.data?.receivedByName || ''
    if (typeof res.data?.remark === 'string') order.remark = res.data.remark
    team.receivedCount = Math.max(0, (team.receivedCount || 0) + delta)
    group.receivedCount = Math.max(0, (group.receivedCount || 0) + delta)
    if (data.value) {
      data.value.total.receivedCount = Math.max(0, (data.value.total.receivedCount || 0) + delta)
    }

    ElMessage.success(nextReceived ? '已标记为已收单' : '已取消已收单标记')
    openOrderId.value = null
    return true
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '操作失败，请重试'))
    return false
  } finally {
    togglingId.value = null
  }
}

/** 只更新备注：不触发收单/预付逻辑，保存后同步本地订单行 */
const submitRemark = async (order: Order, remark: string) => {
  if (remarkSaving.value) return
  remarkSaving.value = true
  try {
    const res = await put<{ orderId: string; remark: string }>(
      `/admin/daily-orders/${order.id}/remark`,
      { remark }
    )
    order.remark = res.data?.remark ?? remark
    remarkDialogVisible.value = false
    ElMessage.success(remark ? '备注已保存' : '备注已清空')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '保存备注失败，请重试'))
  } finally {
    remarkSaving.value = false
  }
}

/** 备注弹窗确认：收单模式下同时标记已收单，编辑模式只保存备注 */
const handleConfirmRemark = async () => {
  const target = remarkTarget.value
  if (!target || remarkSaving.value) return
  const remark = remarkDraft.value.trim()
  if (remark.length > REMARK_MAX_LENGTH) {
    ElMessage.warning(`备注不能超过 ${REMARK_MAX_LENGTH} 个字符`)
    return
  }

  if (remarkMode.value === 'receive') {
    const ok = await submitReceived(target.order, target.team, target.group, true, remark)
    if (ok) remarkDialogVisible.value = false
    return
  }
  await submitRemark(target.order, remark)
}

/**
 * 团队批量预付打款：二次确认后一次请求完成，服务端逐笔复用核销规则。
 * 成功后按当前筛选状态刷新，不重置日期/视角/团队筛选。
 */
const handleBatchPrepayPaid = async (options: {
  key: string
  teamName: string
  managerId?: string
  count: number
  amountCents: number
  /** 本次批量范围对应的订单，用于导出时补齐明细 */
  orders: Order[]
}) => {
  if (batchPayingKey.value || options.count <= 0) return
  const teamLabel = options.teamName || '未归属团队'
  try {
    await ElMessageBox.confirm(
      `将把「${teamLabel}」当天已收单的 ${options.count} 笔待打款预付（合计 ¥${(
        options.amountCents / 100
      ).toFixed(2)}）全部标记为已打款，操作不可撤销，完成后将导出本次打款明细。`,
      '批量标记预付已打款',
      { confirmButtonText: '确认打款并导出', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }

  batchPayingKey.value = options.key
  try {
    const res = await post<DailyPrepayBatchPaidResult>(
      '/admin/daily-orders/prepay-batch-paid',
      { date: date.value, teamName: options.teamName, managerId: options.managerId || '' }
    )
    const paidCount = res.data?.paidCount || 0
    const skippedCount = res.data?.skipped?.length || 0
    ElMessage.success(
      skippedCount
        ? `已标记 ${paidCount} 笔，另有 ${skippedCount} 笔状态已变化被跳过`
        : `已标记 ${paidCount} 笔预付为已打款`
    )

    // 只导出本次实际打款成功的明细；导出失败不影响已完成的打款
    if (paidCount > 0) {
      try {
        await downloadPrepayPaidExcel({
          date: date.value,
          teamName: options.teamName,
          paid: res.data?.paid || [],
          orders: options.orders,
        })
      } catch {
        ElMessage.error('打款已完成，但明细导出失败，请稍后重试')
      }
    }

    await fetchData({ preserveView: true })
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '批量打款失败，请重试'))
  } finally {
    batchPayingKey.value = null
  }
}

/**
 * 「收下全部已交单」：把当日已交单且未收单的订单批量标记已收单。
 * 服务端逐笔复用收单 + 预付联动逻辑，单笔失败记入跳过清单不影响其它单。
 */
const handleReceiveSubmitted = async () => {
  if (receivingSubmitted.value || submittedUnreceivedTotal.value === 0) return
  try {
    await ElMessageBox.confirm(
      `将把当日 ${submittedUnreceivedTotal.value} 笔已交单的订单全部标记为已收单，并同步生成预付流水。`,
      '收下全部已交单',
      { confirmButtonText: '确认收单', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }

  receivingSubmitted.value = true
  try {
    const res = await post<ReceiveSubmittedResult>('/admin/daily-orders/receive-submitted', {
      date: date.value,
    })
    const receivedCount = res.data?.receivedCount || 0
    const skippedCount = res.data?.skipped?.length || 0
    if (skippedCount > 0) {
      ElMessage.warning(`已收单 ${receivedCount} 笔，${skippedCount} 笔失败（可逐条重试）`)
    } else {
      ElMessage.success(`已收单 ${receivedCount} 笔`)
    }
    await fetchData({ preserveView: true })
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '批量收单失败，请重试'))
  } finally {
    receivingSubmitted.value = false
  }
}

const handleExport = async (scope: DailyOrderExportScope) => {
  if (!data.value || !hasData.value) {
    ElMessage.info('当日暂无做单数据')
    return
  }
  if (scope === 'received' && receivedTotal.value === 0) {
    ElMessage.info('当日暂无已收单数据，无法按已收单导出')
    return
  }

  exporting.value = true
  try {
    await downloadDailyOrdersExcel(data.value, {
      scope,
      mode: mode.value,
      filters: currentModeFilters(),
      filterLabel: activeFilterLabels.value.join('；') || undefined,
    })
    ElMessage.success(scope === 'received' ? '已导出仅已收单数据' : '已导出全部数据')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '导出失败'))
  } finally {
    exporting.value = false
  }
}

onMounted(() => {
  fetchData()
})
</script>

<style lang="scss" scoped>
.daily-orders {
  min-width: 0;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  padding: 16px;
  background: #fff;
  border-radius: 8px;
}

.toolbar-main {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  min-width: 0;
}

.toolbar-label {
  font-size: 14px;
  color: #606266;
}

.date-picker {
  width: 180px;

  :deep(.el-input__wrapper) {
    min-height: 44px;
  }
}

.export-btn {
  min-height: 44px;
}

.caliber-note {
  width: 100%;
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;

  strong {
    color: #606266;
  }
}

/* 移动端下拉刷新指示器：桌面端隐藏 */
.pull-refresh {
  display: none;
}

/* 移动端筛选区：日期 + 导出同一行，统计说明折叠为浮层 */
.mobile-toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-width: 0;
}

.mobile-toolbar-actions {
  display: flex;
  flex-shrink: 0;
  gap: 8px;
  align-items: center;
}

/*
 * 视觉高度 38px；::after 相对 padding box 上下各扩 4px（叠加 1px 边框后
 * 实际覆盖 44px），保证可点区域不低于 44px，且不撑高筛选区。
 */
.date-trigger,
.mobile-export-btn,
.note-trigger {
  position: relative;
  display: inline-flex;
  gap: 4px;
  align-items: center;
  justify-content: center;
  height: 38px;
  min-height: 38px;
  padding: 0 8px;
  font: inherit;
  font-size: 12px;
  color: #303133;
  cursor: pointer;
  background: #f5f7fa;
  border: 1px solid #dcdfe6;
  border-radius: 8px;

  &::after {
    position: absolute;
    top: -4px;
    right: 0;
    bottom: -4px;
    left: 0;
    content: '';
  }

  &:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }
}

.date-trigger {
  flex: 1 1 auto;
  justify-content: flex-start;
  min-width: 0;
  max-width: 180px;
  background: #fff;
}

.date-trigger-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.date-trigger-icon {
  flex-shrink: 0;
  color: #409eff;
}

.date-trigger-arrow {
  flex-shrink: 0;
  font-size: 12px;
  color: #909399;
}

.mobile-export-btn {
  color: #fff;
  background: #409eff;
  border-color: #409eff;
}

.note-trigger {
  padding: 0 6px;
  color: #606266;
  background: #fff;
}

.mobile-caliber-note {
  margin: 0;
  color: #606266;
}

/* 浮层挂到 body，避免被筛选区/安全区裁切 */
:global(.daily-caliber-popover) {
  max-width: calc(100vw - 24px);
}

/* 底部日期抽屉 */
.date-drawer {
  padding: 4px 8px calc(12px + env(safe-area-inset-bottom));
}

.date-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px 4px;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}

.date-calendar {
  :deep(.el-calendar__header) {
    padding: 4px 8px 0;
  }

  :deep(.el-calendar__body) {
    padding: 4px 0 0;
  }

  :deep(.el-calendar-table td) {
    border: 0;
  }

  :deep(.el-calendar-table .el-calendar-day) {
    height: 44px;
    padding: 0;
  }

  :deep(.el-calendar-table .el-calendar-day:hover) {
    background: transparent;
  }
}

.calendar-day {
  width: 100%;
  height: 44px;
  padding: 0;
  font: inherit;
  font-size: 14px;
  color: #303133;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 50%;

  &:hover {
    background: #ecf5ff;
  }

  &.is-other-month {
    color: #c0c4cc;
  }

  &.is-active {
    color: #fff;
    background: #409eff;
  }
}

/* 排序视角切换：小尺寸分段控件，移动端不占满整行 */
.mode-switch {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin-top: 12px;
}

.mode-switch-label {
  font-size: 13px;
  color: #909399;
}

.mode-segmented {
  display: inline-flex;
  flex-shrink: 0;
  overflow: hidden;
  white-space: nowrap;
  background: #fff;
  border: 1px solid #dcdfe6;
  border-radius: 8px;
}

.mode-btn {
  padding: 4px 14px;
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  color: #606266;
  cursor: pointer;
  background: #fff;
  border: 0;

  & + & {
    border-left: 1px solid #dcdfe6;
  }

  &:hover {
    color: #409eff;
  }

  &.active {
    color: #fff;
    background: #409eff;
  }
}

.mode-tip {
  font-size: 12px;
  color: #909399;
}

.summary-card {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
  margin-top: 16px;
  padding: 16px;
  background: #fff;
  border-radius: 8px;
}

.summary-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.summary-label {
  font-size: 12px;
  color: #909399;
}

.summary-value {
  overflow-wrap: anywhere;
  font-size: 18px;
  font-weight: 600;
  color: #303133;

  &.amount {
    color: #f56c6c;
  }

  &.received {
    color: #67c23a;
  }
}

.manager-groups {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin-top: 16px;
  min-width: 0;
}

.manager-card {
  overflow: hidden;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}

.manager-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 12px 16px;
  background: #f5f7fa;
}

/* 团队收款信息独占一行，避免挤压筛选与批量打款按钮 */
.team-payment-row {
  flex: 1 1 100%;
  width: 100%;
  min-width: 0;
}

.manager-title {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  gap: 8px;
  align-items: baseline;
  min-width: 0;
}

.manager-name {
  overflow-wrap: anywhere;
  font-size: 15px;
  font-weight: 600;
  color: #303133;
}

.manager-team {
  overflow-wrap: anywhere;
  font-size: 12px;
  color: #909399;
}

.manager-subtotal {
  display: flex;
  flex-shrink: 0;
  gap: 12px;
  font-size: 13px;
  color: #606266;
  white-space: nowrap;

  .amount {
    font-weight: 600;
    color: #f56c6c;
  }

  .received-count {
    color: #67c23a;
  }
}

.team-block {
  padding: 12px 16px 16px;

  & + .team-block {
    border-top: 1px dashed #ebeef5;
  }
}

.team-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin-bottom: 8px;
  font-size: 13px;
}

.team-name {
  overflow-wrap: anywhere;
  font-weight: 600;
  color: #606266;
}

.team-subtitle {
  font-size: 12px;
  color: #909399;
}

/* 团队内收单状态筛选：小尺寸分段控件，整体不折行 */
.team-filter {
  display: inline-flex;
  flex-shrink: 0;
  overflow: hidden;
  white-space: nowrap;
  border: 1px solid #dcdfe6;
  border-radius: 6px;
}

.team-filter-btn {
  padding: 2px 8px;
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  color: #606266;
  cursor: pointer;
  background: #fff;
  border: 0;

  & + & {
    border-left: 1px solid #dcdfe6;
  }

  &:hover {
    color: #409eff;
  }

  &.active {
    color: #fff;
    background: #409eff;
  }
}

.team-stat-hint {
  color: #e6a23c;
  white-space: nowrap;
}

/* 团队批量预付打款：与筛选控件同尺寸，绿色区分资金动作 */
.batch-pay-btn {
  flex-shrink: 0;
  padding: 3px 10px;
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  color: #fff;
  cursor: pointer;
  background: #67c23a;
  border: 1px solid #67c23a;
  border-radius: 6px;

  &:hover {
    background: #85ce61;
    border-color: #85ce61;
  }

  &:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }
}

.team-subtotal {
  flex-shrink: 0;
  color: #909399;
  white-space: nowrap;
}

.team-header > .team-subtotal {
  margin-left: auto;
}

/* 筛选后无匹配订单的空态 */
.team-empty {
  padding: 18px 12px;
  font-size: 13px;
  color: #909399;
  text-align: center;
  background: #fafafa;
  border: 1px dashed #ebeef5;
  border-radius: 8px;
}

.team-empty.section-empty {
  margin: 12px 16px 16px;
}

.manager-collapse {
  overflow: hidden;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 12px;
}

.collapse-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-height: 44px;
  padding: 12px 15px;
  font: inherit;
  text-align: left;
  cursor: pointer;
  background: #f5f7fa;
  border: 0;
}

.collapse-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.collapse-sub {
  overflow-wrap: anywhere;
  font-size: 12px;
  color: #909399;
}

.collapse-meta {
  overflow-wrap: anywhere;
  font-size: 12px;
  color: #909399;
}

.collapse-arrow {
  flex-shrink: 0;
  color: #909399;
  transition: transform 0.2s ease;

  &.expanded {
    transform: rotate(180deg);
  }
}

.mobile-section-filter {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 15px 0;
}

.collapse-body {
  padding: 4px 12px 12px;
}

.mobile-team {
  & + .mobile-team {
    padding-top: 12px;
    margin-top: 12px;
    border-top: 1px dashed #ebeef5;
  }
}

.mobile-team-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 8px;
  font-size: 13px;
}

.mobile-team-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.order-swipe {
  border: 1px solid #ebeef5;

  & + .order-swipe {
    margin-top: 8px;
  }
}

.order-card {
  padding: 12px;
}

.card-top {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  justify-content: space-between;
}

.card-tags {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
}

.card-product {
  overflow-wrap: anywhere;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}

.card-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-top: 6px;
  font-size: 12px;
}

.card-label {
  flex-shrink: 0;
  color: #909399;
}

.card-value {
  min-width: 0;
  overflow-wrap: anywhere;
  color: #606266;
  text-align: right;

  &.rejected {
    color: #f56c6c;
  }

  &.price {
    font-weight: 600;
    color: #f56c6c;
  }

  &.commission-value {
    display: flex;
    flex-direction: column;
    gap: 2px;
    align-items: flex-end;
  }
}

/* 桌面前做单备注：空值弱化展示 */
.remark-empty {
  color: #c0c4cc;
}

.row-actions {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0 8px;
  align-items: center;
  justify-content: center;
}

/* 移动端备注：整行可点，空值弱化并提示「填写备注」 */
.card-remark-btn {
  min-width: 0;
  padding: 0;
  overflow-wrap: anywhere;
  font: inherit;
  font-size: 12px;
  color: #606266;
  text-align: right;
  cursor: pointer;
  background: none;
  border: 0;

  &.is-empty {
    color: #409eff;
  }
}

.remark-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.remark-dialog-product {
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}

.remark-dialog-tip {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;
}

.remark-input {
  width: 100%;
  padding: 8px 10px;
  font: inherit;
  font-size: 13px;
  line-height: 1.6;
  color: #303133;
  resize: vertical;
  border: 1px solid #dcdfe6;
  border-radius: 6px;
  outline: none;

  &:focus {
    border-color: #409eff;
  }
}

.remark-counter {
  font-size: 12px;
  color: #c0c4cc;
  text-align: right;
}

.remark-dialog-footer {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}

.commission-chip {
  font-size: 12px;
  line-height: 1.4;
  color: #606266;
}

/* 桌面表格：当天预付比例，正常与未开启/异常状态用颜色区分 */
.prepay-ratio-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  align-items: center;
  font-size: 12px;
  color: #303133;
  white-space: nowrap;
}

.prepay-ratio-cell .is-off,
.prepay-ratio-off {
  color: #909399;
}

/* 桌面表格：佣金阶段两行紧凑展示 */
.commission-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  align-items: center;
}

.commission-line {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  font-size: 12px;
  color: #606266;
  white-space: nowrap;
}

.commission-empty {
  font-size: 12px;
  color: #c0c4cc;
}

@media (max-width: 768px) {
  .toolbar {
    /* 8 + 38 + 8 = 54px，符合 50~60px 的筛选区高度 */
    padding: 8px 12px;
  }

  /* iOS 聚焦不放大：原生 textarea 不在全局 Element 控件保护范围内，单独补齐 ≥16px */
  .remark-input {
    font-size: 16px;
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

  .summary-card {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    /* 与筛选区保持 12px 间距 */
    margin-top: 12px;
    padding: 12px;
  }

  /* 移动端：视角切换保持小尺寸，只占一行左侧，不铺满整行 */
  .mode-switch {
    gap: 6px 8px;
    margin-top: 8px;
    padding: 0 12px;
  }

  .mode-btn {
    padding: 4px 10px;
    font-size: 12px;
    line-height: 18px;
  }

  .mode-tip {
    flex-basis: 100%;
  }

  /* 移动端批量打款按钮不铺满整行，与团队标题左对齐 */
  .batch-pay-btn {
    align-self: flex-start;
    margin-top: 6px;
  }

  .summary-value {
    font-size: 16px;
  }

  .manager-subtotal {
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
    white-space: normal;
  }

  .export-dropdown {
    flex: 0 0 auto;
  }
}

/* 320 级窄屏：压缩间距与内边距，保证日期完整展示且不横向溢出 */
@media (max-width: 360px) {
  .mobile-toolbar,
  .mobile-toolbar-actions {
    gap: 6px;
  }

  .date-trigger {
    padding: 0 6px;
  }

  .mobile-export-btn {
    padding: 0 6px;
  }

  .note-trigger {
    padding: 0 4px;
  }
}
</style>
