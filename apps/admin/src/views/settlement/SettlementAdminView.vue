<template>
  <div
    ref="pageRef"
    class="settlement-admin"
  >
    <div class="page-head">
      <div>
        <h3>线下结算</h3>
        <p>平台资金台账：经理 → 平台（经理结算 / 应收收款单）与 平台 → 推广者（团队结算）；金额统一精确到分。</p>
      </div>
      <div
        v-if="activeTab !== 'commission' || !isMobile"
        class="page-actions"
      >
        <el-button
          v-if="activeTab === 'receipt'"
          type="primary"
          @click="openCreateReceipt"
        >
          新建应收
        </el-button>
        <el-button
          v-if="activeTab === 'receipt'"
          :loading="receiptExporting"
          @click="handleExportReceipts"
        >
          导出应收
        </el-button>
        <el-button
          v-if="activeTab === 'ledger'"
          :loading="ledgerExporting === 'receivable'"
          @click="handleExportLedger('receivable')"
        >
          导出应收
        </el-button>
        <el-button
          v-if="activeTab === 'ledger'"
          :loading="ledgerExporting === 'payable'"
          @click="handleExportLedger('payable')"
        >
          导出应付
        </el-button>
        <el-button
          v-if="activeTab === 'batch'"
          @click="openReconciliation"
        >
          对账汇总
        </el-button>
        <el-button
          v-if="activeTab === 'batch'"
          :loading="exporting"
          @click="handleExportItems"
        >
          导出明细
        </el-button>
        <el-button
          v-if="!isMobile"
          type="primary"
          plain
          @click="refreshCurrent"
        >
          刷新
        </el-button>
      </div>
    </div>

    <el-radio-group
      ref="ledgerTabsRef"
      v-model="activeTab"
      class="ledger-tabs"
      @change="handleTabChange"
    >
      <el-radio-button label="batch">
        {{ isMobile ? '经理结算' : '经理结算（经理→平台）' }}
      </el-radio-button>
      <el-radio-button label="commission">
        {{ isMobile ? '团队结算' : '团队结算（平台→推广者）' }}
      </el-radio-button>
      <el-radio-button label="receipt">
        {{ isMobile ? '应收' : '应收（经理→平台）' }}
      </el-radio-button>
      <el-radio-button label="ledger">
        {{ isMobile ? '净额' : '净额对账' }}
      </el-radio-button>
    </el-radio-group>

    <!-- 桌面端：内联筛选，保持原样 -->
    <div
      v-if="!isMobile"
      class="filter-bar"
    >
      <el-select
        v-model="filterManager"
        placeholder="全部经理"
        clearable
        filterable
        class="filter-item"
        @change="handleFilterChange"
      >
        <el-option
          v-for="manager in managers"
          :key="manager.id"
          :label="manager.teamName || manager.name || manager.id"
          :value="manager.id"
        />
      </el-select>
      <el-select
        v-if="activeTab === 'batch'"
        v-model="filterStatus"
        placeholder="全部状态"
        clearable
        class="filter-item"
        @change="handleFilterChange"
      >
        <el-option
          v-for="option in SETTLEMENT_BATCH_STATUS_OPTIONS"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <el-select
        v-else-if="activeTab === 'commission'"
        v-model="filterStage"
        placeholder="全部类型"
        clearable
        class="filter-item"
        @change="handleFilterChange"
      >
        <el-option
          label="预付"
          value="prepay"
        />
        <el-option
          label="尾款"
          value="tail"
        />
      </el-select>
      <el-select
        v-else-if="activeTab === 'receipt'"
        v-model="filterReceiptStatus"
        placeholder="全部状态"
        clearable
        class="filter-item"
        @change="handleFilterChange"
      >
        <el-option
          v-for="option in RECEIPT_STATUS_OPTIONS"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <el-input
        v-model="filterKeyword"
        :placeholder="filterKeywordPlaceholder"
        clearable
        class="filter-search"
        @keyup.enter="handleFilterChange"
        @clear="handleFilterChange"
      />
      <el-date-picker
        v-model="filterDateRange"
        type="daterange"
        value-format="YYYY-MM-DD"
        start-placeholder="开始日期"
        end-placeholder="结束日期"
        class="date-range-picker"
        @change="handleFilterChange"
      />
      <el-button
        type="primary"
        @click="handleFilterChange"
      >
        查询
      </el-button>
      <el-button @click="handleReset">
        重置
      </el-button>
    </div>

    <!-- 移动端：筛选收进抽屉 -->
    <div
      v-else
      class="mobile-filter-bar settlement-filter-bar"
    >
      <el-button
        icon="Filter"
        class="mobile-filter-btn"
        @click="openFilterDrawer"
      >
        筛选
      </el-button>
    </div>

    <!-- 移动端下拉刷新指示器（桌面端隐藏） -->
    <div
      class="pull-refresh"
      :style="{ height: `${offset}px` }"
    >
      <span v-if="offset > 0">{{ hintText }}</span>
    </div>

    <MobileFilterDrawer
      v-if="isMobile"
      ref="filterDrawer"
      @confirm="handleDrawerConfirm"
      @reset="handleDrawerReset"
    >
      <el-select
        v-model="filterManager"
        placeholder="全部经理"
        clearable
        filterable
      >
        <el-option
          v-for="manager in managers"
          :key="manager.id"
          :label="manager.teamName || manager.name || manager.id"
          :value="manager.id"
        />
      </el-select>
      <el-select
        v-if="activeTab === 'batch'"
        v-model="filterStatus"
        placeholder="全部状态"
        clearable
      >
        <el-option
          v-for="option in SETTLEMENT_BATCH_STATUS_OPTIONS"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <el-select
        v-else-if="activeTab === 'commission'"
        v-model="filterStage"
        placeholder="全部类型"
        clearable
      >
        <el-option
          label="预付"
          value="prepay"
        />
        <el-option
          label="尾款"
          value="tail"
        />
      </el-select>
      <el-select
        v-else-if="activeTab === 'receipt'"
        v-model="filterReceiptStatus"
        placeholder="全部状态"
        clearable
      >
        <el-option
          v-for="option in RECEIPT_STATUS_OPTIONS"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <el-input
        v-model="filterKeyword"
        :placeholder="filterKeywordPlaceholder"
        clearable
      />
      <MobileDateRangeField
        v-model:start="drawerStartDate"
        v-model:end="drawerEndDate"
      />
    </MobileFilterDrawer>

    <LoadFailed
      v-if="loadError && currentList.length === 0"
      :message="activeTab === 'batch' ? '结算批次加载失败' : activeTab === 'commission' ? '团队结算数据加载失败' : activeTab === 'ledger' ? '净额对账加载失败' : '应收收款单加载失败'"
      :retrying="loading"
      @retry="refreshCurrent"
    />
    <template v-else>
      <LoadFailed
        v-if="loadError"
        compact
        message="刷新失败，当前显示的是上次数据"
        :retrying="loading"
        @retry="refreshCurrent"
      />

      <el-table
        v-if="!isMobile && activeTab === 'batch'"
        v-loading="loading"
        :data="list"
        border
        stripe
        empty-text="暂无结算批次"
        style="width: 100%;"
      >
        <el-table-column
          label="类型"
          width="96"
          align="center"
        >
          <template #default>
            <el-tag
              size="small"
              type="info"
            >
              经理结算
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          prop="batchNo"
          label="批次号"
          min-width="190"
          show-overflow-tooltip
        />
        <el-table-column
          prop="managerNameSnapshot"
          label="经理/团队"
          min-width="140"
          show-overflow-tooltip
        />
        <el-table-column
          label="状态"
          width="110"
          align="center"
        >
          <template #default="{ row }">
            <el-tag :type="batchStatusTag(row.status)">
              {{ batchStatusText(row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          label="应付总额"
          width="130"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">{{ formatCents(row.totalPayableCents) }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="到账金额"
          width="130"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">
              {{ row.fundingAmountCents === null ? '—' : formatCents(row.fundingAmountCents) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column
          label="打款 / 确认 / 总数"
          width="150"
          align="center"
        >
          <template #default="{ row }">
            {{ row.paidItemCount }} / {{ row.confirmedItemCount }} / {{ row.itemCount }}
          </template>
        </el-table-column>
        <el-table-column
          prop="createdAt"
          label="创建时间"
          width="170"
          align="center"
        />
        <el-table-column
          label="操作"
          width="100"
          align="center"
          fixed="right"
        >
          <template #default="{ row }">
            <el-button
              text
              type="primary"
              size="small"
              @click="openDetail(row)"
            >
              详情
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <!-- 平台应付：预付/尾款已打款，实时聚合，只读，无批次类操作 -->
      <el-table
        v-else-if="!isMobile && activeTab === 'commission'"
        v-loading="loading"
        :data="commissionList"
        border
        stripe
        empty-text="暂无团队结算记录"
        style="width: 100%;"
      >
        <el-table-column
          label="类型"
          width="90"
          align="center"
        >
          <template #default="{ row }">
            <el-tag
              size="small"
              :type="row.settleStage === 'tail' ? 'warning' : 'success'"
            >
              {{ row.settleStageText }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          prop="batchNo"
          label="批次号"
          min-width="200"
          show-overflow-tooltip
        />
        <el-table-column
          label="经理/团队"
          min-width="180"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            {{ row.managerNameSnapshot || '—' }} / {{ row.teamName || '—' }}
          </template>
        </el-table-column>
        <el-table-column
          prop="itemCount"
          label="打款笔数"
          width="100"
          align="center"
        />
        <el-table-column
          label="已打款金额"
          width="140"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">{{ formatCents(row.amountCents) }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="最后打款时间"
          width="170"
          align="center"
        >
          <template #default="{ row }">
            {{ formatLedgerTime(row.paidAt) }}
          </template>
        </el-table-column>
        <el-table-column
          label="操作"
          width="140"
          align="center"
          fixed="right"
        >
          <template #default="{ row }">
            <el-button
              text
              type="primary"
              size="small"
              @click="openCommissionDetail(row)"
            >
              明细
            </el-button>
            <el-button
              text
              type="primary"
              size="small"
              @click="handleExportCommissionBatch(row)"
            >
              导出
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <!-- 平台应收：经理 → 平台，独立收款单，不写旧批次 -->
      <el-table
        v-else-if="!isMobile && activeTab === 'receipt'"
        v-loading="loading"
        :data="receiptList"
        border
        stripe
        empty-text="暂无应收收款单"
        style="width: 100%;"
      >
        <el-table-column
          prop="receiptNo"
          label="收款单号"
          min-width="180"
          show-overflow-tooltip
        />
        <el-table-column
          label="经理/团队"
          min-width="160"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            {{ row.managerNameSnapshot || '—' }} / {{ row.teamName || '—' }}
          </template>
        </el-table-column>
        <el-table-column
          label="周期"
          min-width="180"
          align="center"
        >
          <template #default="{ row }">
            {{ row.periodStart }} 至 {{ row.periodEnd }}
          </template>
        </el-table-column>
        <el-table-column
          label="应缴金额"
          width="120"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">{{ formatCents(row.dueAmountCents) }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="已收金额"
          width="120"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">
              {{ row.paidAmountCents === null ? '—' : formatCents(row.paidAmountCents) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column
          label="状态"
          width="130"
          align="center"
        >
          <template #default="{ row }">
            <el-tag
              size="small"
              :type="receiptStatusTag(row.status)"
            >
              {{ row.statusText }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          prop="registeredAt"
          label="登记时间"
          width="170"
          align="center"
        >
          <template #default="{ row }">
            {{ formatLedgerTime(row.registeredAt) || '—' }}
          </template>
        </el-table-column>
        <el-table-column
          label="操作"
          width="210"
          align="center"
          fixed="right"
        >
          <template #default="{ row }">
            <el-button
              text
              type="primary"
              size="small"
              @click="openReceiptDetail(row)"
            >
              详情
            </el-button>
            <el-button
              v-if="row.status === 'registered'"
              text
              type="success"
              size="small"
              @click="handleQuickConfirmReceipt(row)"
            >
              确认
            </el-button>
            <el-button
              v-if="row.status === 'unregistered'"
              text
              type="warning"
              size="small"
              @click="openReceiptDetail(row, 'adjust')"
            >
              调整
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <!-- 移动端：批次卡片，字段与桌面表格一致 -->
      <div
        v-if="isMobile && activeTab === 'batch'"
        v-loading="loading"
        class="batch-card-list"
      >
        <el-empty
          v-if="!loading && list.length === 0"
          description="暂无结算批次"
        />
        <article
          v-for="batch in list"
          :key="batch.id"
          class="batch-card"
        >
          <header class="batch-card-head">
            <span class="batch-no">{{ batch.batchNo }}</span>
            <el-tag :type="batchStatusTag(batch.status)">
              {{ batchStatusText(batch.status) }}
            </el-tag>
          </header>
          <p class="batch-manager">
            {{ batch.managerNameSnapshot || '—' }}
          </p>
          <div class="batch-stats">
            <div class="batch-stat">
              <span>应付总额</span>
              <strong class="amount">{{ formatCents(batch.totalPayableCents) }}</strong>
            </div>
            <div class="batch-stat">
              <span>到账金额</span>
              <strong class="amount">
                {{ batch.fundingAmountCents === null ? '—' : formatCents(batch.fundingAmountCents) }}
              </strong>
            </div>
            <div class="batch-stat">
              <span>打款/确认/总数</span>
              <strong>{{ batch.paidItemCount }} / {{ batch.confirmedItemCount }} / {{ batch.itemCount }}</strong>
            </div>
          </div>
          <div class="batch-card-foot">
            <span class="batch-time">
              创建 {{ formatLedgerTime(batch.createdAt) }}
              <template v-if="batch.completedAt">
                · 完成 {{ formatLedgerTime(batch.completedAt) }}
              </template>
            </span>
            <button
              type="button"
              class="batch-detail-btn"
              @click="openDetail(batch)"
            >
              详情
            </button>
          </div>
        </article>
      </div>

      <!-- 移动端：预付/尾款虚拟批次卡片，仅查看与导出 -->
      <div
        v-if="isMobile && activeTab === 'commission'"
        v-loading="loading"
        class="batch-card-list"
      >
        <el-empty
          v-if="!loading && commissionList.length === 0"
          description="暂无团队结算记录"
        />
        <article
          v-for="batch in commissionList"
          :key="batch.id"
          class="batch-card"
        >
          <header class="batch-card-head">
            <span class="batch-no">{{ batch.batchNo }}</span>
            <el-tag
              size="small"
              :type="batch.settleStage === 'tail' ? 'warning' : 'success'"
            >
              {{ batch.settleStageText }}
            </el-tag>
          </header>
          <p class="batch-manager">
            {{ batch.managerNameSnapshot || '—' }} / {{ batch.teamName || '—' }}
          </p>
          <p class="batch-meta">
            最后打款 {{ formatLedgerTime(batch.paidAt) }}
          </p>
          <div class="batch-stats batch-stats--two">
            <div class="batch-stat">
              <span>已打款金额</span>
              <strong class="amount">{{ formatCents(batch.amountCents) }}</strong>
            </div>
            <div class="batch-stat">
              <span>打款笔数</span>
              <strong>{{ batch.itemCount }}</strong>
            </div>
          </div>
          <div class="batch-card-foot">
            <p class="batch-note">
              只读聚合，不可作废或确认到账
            </p>
            <div class="batch-card-actions">
              <button
                type="button"
                class="batch-detail-btn"
                @click="openCommissionDetail(batch)"
              >
                明细
              </button>
              <button
                type="button"
                class="batch-detail-btn"
                @click="handleExportCommissionBatch(batch)"
              >
                导出
              </button>
            </div>
          </div>
        </article>
      </div>

      <!-- 移动端：应收收款单卡片 -->
      <div
        v-if="isMobile && activeTab === 'receipt'"
        v-loading="loading"
        class="batch-card-list"
      >
        <el-empty
          v-if="!loading && receiptList.length === 0"
          description="暂无应收收款单"
        />
        <article
          v-for="receipt in receiptList"
          :key="receipt.id"
          class="batch-card"
        >
          <header class="batch-card-head">
            <span class="batch-no">{{ receipt.receiptNo }}</span>
            <el-tag
              size="small"
              :type="receiptStatusTag(receipt.status)"
            >
              {{ receipt.statusText }}
            </el-tag>
          </header>
          <p class="batch-manager">
            {{ receipt.managerNameSnapshot || '—' }} / {{ receipt.teamName || '—' }}
          </p>
          <p class="batch-meta">
            周期 {{ receipt.periodStart }} 至 {{ receipt.periodEnd }}
          </p>
          <div class="batch-stats batch-stats--two">
            <div class="batch-stat">
              <span>应缴金额</span>
              <strong class="amount">{{ formatCents(receipt.dueAmountCents) }}</strong>
            </div>
            <div class="batch-stat">
              <span>已收金额</span>
              <strong class="amount">
                {{ receipt.paidAmountCents === null ? '—' : formatCents(receipt.paidAmountCents) }}
              </strong>
            </div>
          </div>
          <div class="batch-card-foot">
            <p class="batch-note">
              {{ receipt.registeredAt ? `登记 ${formatLedgerTime(receipt.registeredAt)}` : '应缴未登记' }}
            </p>
            <div class="batch-card-actions">
              <button
                type="button"
                class="batch-detail-btn"
                @click="openReceiptDetail(receipt)"
              >
                详情
              </button>
            </div>
          </div>
        </article>
      </div>

      <!-- 净额对账：应收 / 应付 / 净额三行分列，不合并成单一总额；日期列各自独立 -->
      <div
        v-if="activeTab === 'ledger'"
        class="ledger-summary"
      >
        <div class="ledger-summary-row">
          <span class="ledger-summary-label">应收（经理→平台）</span>
          <div class="ledger-summary-values">
            <span>应缴 {{ formatCents(ledgerSummary.receivable.dueCents) }}</span>
            <span>已收 {{ formatCents(ledgerSummary.receivable.receivedCents) }}</span>
            <span>待收 {{ formatCents(ledgerSummary.receivable.pendingCents) }}</span>
          </div>
        </div>
        <div class="ledger-summary-row">
          <span class="ledger-summary-label">应付（平台→推广者）</span>
          <div class="ledger-summary-values">
            <span>预付 {{ formatCents(ledgerSummary.payable.prepayCents) }}</span>
            <span>尾款 {{ formatCents(ledgerSummary.payable.tailCents) }}</span>
            <span>合计 {{ formatCents(ledgerSummary.payable.amountCents) }}</span>
          </div>
        </div>
        <div class="ledger-summary-row ledger-summary-net">
          <span class="ledger-summary-label">净额（应收应缴 − 应付合计）</span>
          <strong class="amount">{{ formatCents(ledgerSummary.netCents) }}</strong>
        </div>
      </div>

      <el-table
        v-if="!isMobile && activeTab === 'ledger'"
        v-loading="loading"
        :data="ledgerEntries"
        border
        stripe
        empty-text="暂无对账数据"
        style="width: 100%;"
      >
        <el-table-column
          label="经理/团队"
          min-width="160"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            {{ row.managerNameSnapshot || '—' }} / {{ row.teamName || '—' }}
          </template>
        </el-table-column>
        <el-table-column
          label="应收审核期间"
          min-width="190"
          align="center"
        >
          <template #default="{ row }">
            <span v-if="row.receivable">
              {{ row.receivable.periodStart }} 至 {{ row.receivable.periodEnd }}
            </span>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column
          label="应缴"
          width="120"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">{{ row.receivable ? formatCents(row.receivable.dueCents) : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="已收"
          width="120"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">{{ row.receivable ? formatCents(row.receivable.receivedCents) : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="待收"
          width="120"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">{{ row.receivable ? formatCents(row.receivable.pendingCents) : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="应付打款日"
          min-width="190"
          align="center"
        >
          <template #default="{ row }">
            <span v-if="row.payable">
              {{ row.payable.firstPayDate }} 至 {{ row.payable.lastPayDate }}
            </span>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column
          label="预付"
          width="120"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">{{ row.payable ? formatCents(row.payable.prepayCents) : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="尾款"
          width="120"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">{{ row.payable ? formatCents(row.payable.tailCents) : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="应付合计"
          width="130"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">{{ row.payable ? formatCents(row.payable.amountCents) : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="净额"
          width="130"
          align="right"
        >
          <template #default="{ row }">
            <strong class="amount">{{ formatCents(row.netCents) }}</strong>
          </template>
        </el-table-column>
      </el-table>

      <!-- 移动端：净额对账卡片 -->
      <div
        v-if="isMobile && activeTab === 'ledger'"
        v-loading="loading"
        class="batch-card-list"
      >
        <el-empty
          v-if="!loading && ledgerEntries.length === 0"
          description="暂无对账数据"
        />
        <article
          v-for="entry in ledgerEntries"
          :key="entry.key"
          class="batch-card"
        >
          <header class="batch-card-head">
            <span class="batch-no">{{ entry.managerNameSnapshot || '—' }}</span>
            <span>{{ entry.teamName || '—' }}</span>
          </header>
          <div class="batch-stats batch-stats--two">
            <div class="batch-stat">
              <span>应收应缴</span>
              <strong class="amount">
                {{ entry.receivable ? formatCents(entry.receivable.dueCents) : '—' }}
              </strong>
            </div>
            <div class="batch-stat">
              <span>已收 / 待收</span>
              <strong class="amount">
                {{ entry.receivable ? formatCents(entry.receivable.receivedCents) : '—' }}
                /
                {{ entry.receivable ? formatCents(entry.receivable.pendingCents) : '—' }}
              </strong>
            </div>
            <div class="batch-stat">
              <span>应付合计</span>
              <strong class="amount">
                {{ entry.payable ? formatCents(entry.payable.amountCents) : '—' }}
              </strong>
            </div>
            <div class="batch-stat">
              <span>净额</span>
              <strong class="amount">{{ formatCents(entry.netCents) }}</strong>
            </div>
          </div>
          <div class="batch-card-foot">
            <span class="batch-time">
              应收审核 {{ entry.receivable ? `${entry.receivable.periodStart} 至 ${entry.receivable.periodEnd}` : '—' }}
            </span>
            <span class="batch-time">
              应付打款 {{ entry.payable ? `${entry.payable.firstPayDate} 至 ${entry.payable.lastPayDate}` : '—' }}
            </span>
          </div>
        </article>
      </div>

      <div
        v-if="activeTab !== 'ledger'"
        class="pagination-container"
      >
        <span
          v-if="isMobile"
          class="pagination-total"
        >共 {{ currentTotal }} 条</span>
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :page-sizes="[10, 20, 50]"
          :total="currentTotal"
          :layout="paginationLayout"
          :pager-count="isMobile ? 5 : 7"
          :size="isMobile ? 'small' : 'default'"
          background
          @size-change="handleFilterChange"
          @current-change="refreshCurrent"
        />
      </div>
    </template>

    <!-- 虚拟批次明细：只读，与导出内容一致 -->
    <el-dialog
      v-model="paidDetailVisible"
      :title="paidDetailTitle"
      width="920px"
      class="mobile-fullscreen-dialog"
      append-to-body
    >
      <el-table
        v-loading="paidDetailLoading"
        :data="paidDetailRows"
        border
        size="small"
        empty-text="暂无打款明细"
        max-height="520"
      >
        <el-table-column
          prop="orderId"
          label="订单号"
          min-width="180"
          show-overflow-tooltip
        />
        <el-table-column
          prop="settleStageText"
          label="类型"
          width="80"
          align="center"
        />
        <el-table-column
          prop="payeeNameSnapshot"
          label="用户姓名"
          min-width="100"
          show-overflow-tooltip
        />
        <el-table-column
          prop="payeePhoneSnapshot"
          label="手机号"
          width="130"
        />
        <el-table-column
          prop="productNameSnapshot"
          label="产品"
          min-width="140"
          show-overflow-tooltip
        />
        <el-table-column
          label="金额"
          width="110"
          align="right"
        >
          <template #default="{ row }">
            <span class="amount">{{ formatCents(row.amountCents) }}</span>
          </template>
        </el-table-column>
        <el-table-column
          prop="paidAt"
          label="打款时间"
          width="170"
        />
        <el-table-column
          prop="operatorName"
          label="操作人"
          width="100"
          show-overflow-tooltip
        />
        <el-table-column
          prop="remark"
          label="备注"
          min-width="120"
          show-overflow-tooltip
        />
      </el-table>
      <template #footer>
        <el-button @click="paidDetailVisible = false">
          关闭
        </el-button>
      </template>
    </el-dialog>

    <!-- 新建应收：金额默认由系统按审核通过订单计算 -->
    <el-dialog
      v-model="createReceiptVisible"
      title="新建应收收款单"
      width="520px"
      class="mobile-fullscreen-dialog"
      append-to-body
    >
      <el-form label-width="88px">
        <el-form-item
          label="经理"
          required
        >
          <el-select
            v-model="createReceiptForm.managerId"
            placeholder="请选择经理"
            filterable
            style="width: 100%;"
          >
            <el-option
              v-for="manager in managers"
              :key="manager.id"
              :label="manager.teamName || manager.name || manager.id"
              :value="manager.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item
          label="周期"
          required
        >
          <el-date-picker
            v-model="createReceiptForm.periodRange"
            type="daterange"
            value-format="YYYY-MM-DD"
            start-placeholder="周期开始"
            end-placeholder="周期结束"
            style="width: 100%;"
          />
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="createReceiptForm.remark"
            type="textarea"
            :rows="2"
            maxlength="200"
            show-word-limit
          />
        </el-form-item>
      </el-form>
      <p class="receipt-dialog-tip">
        应缴金额为「当前净应收」= 周期内合格订单渠道价合计 − 已发生的退款/冲正/抵扣冲减，
        未发生的冲减不预扣，周期后发生的冲减同样计入（不按周期截止时间冻结）；
        被驳回后不再合格的订单不计入应缴。创建后可人工调整并留痕。
        初始状态为「应缴未登记」，不会视为已到账。经理端登记付款须一次付清。
      </p>
      <template #footer>
        <el-button @click="createReceiptVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="createReceiptSubmitting"
          @click="handleCreateReceipt"
        >
          创建应收
        </el-button>
      </template>
    </el-dialog>

    <!-- 应收详情：金额调整 / 代登记付款 / 确认到账 / 凭证与留痕 -->
    <el-dialog
      v-model="receiptDetailVisible"
      title="应收收款单详情"
      width="880px"
      class="mobile-fullscreen-dialog"
      append-to-body
    >
      <div
        v-if="receiptDetail"
        v-loading="receiptDetailLoading"
        class="receipt-detail"
      >
        <el-descriptions
          :column="2"
          border
          size="small"
        >
          <el-descriptions-item label="收款单号">
            {{ receiptDetail.receipt.receiptNo }}
          </el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag
              size="small"
              :type="receiptStatusTag(receiptDetail.receipt.status)"
            >
              {{ receiptDetail.receipt.statusText }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="经理/团队">
            {{ receiptDetail.receipt.managerNameSnapshot || '—' }} /
            {{ receiptDetail.receipt.teamName || '—' }}
          </el-descriptions-item>
          <el-descriptions-item label="周期">
            {{ receiptDetail.receipt.periodStart }} 至 {{ receiptDetail.receipt.periodEnd }}
          </el-descriptions-item>
          <el-descriptions-item label="审核通过订单">
            {{ receiptDetail.receipt.orderCount }} 笔
          </el-descriptions-item>
          <el-descriptions-item label="推广费全额">
            {{ formatCents(receiptDetail.receipt.grossAmountCents) }}
          </el-descriptions-item>
          <el-descriptions-item label="退款冲减">
            {{ formatCents(receiptDetail.receipt.refundAmountCents) }}
          </el-descriptions-item>
          <el-descriptions-item label="冲正冲减">
            {{ formatCents(receiptDetail.receipt.reversalAmountCents) }}
          </el-descriptions-item>
          <el-descriptions-item label="抵扣冲减">
            {{ formatCents(receiptDetail.receipt.offsetAmountCents) }}
          </el-descriptions-item>
          <el-descriptions-item label="系统计算应缴">
            {{ formatCents(receiptDetail.receipt.systemDueAmountCents) }}
          </el-descriptions-item>
          <el-descriptions-item label="当前净应收">
            <strong class="amount">{{ formatCents(receiptDetail.receipt.dueAmountCents) }}</strong>
          </el-descriptions-item>
          <el-descriptions-item label="已收金额">
            <strong class="amount">
              {{
                receiptDetail.receipt.paidAmountCents === null
                  ? '—'
                  : formatCents(receiptDetail.receipt.paidAmountCents)
              }}
            </strong>
          </el-descriptions-item>
          <el-descriptions-item label="付款账户">
            {{ receiptDetail.receipt.paidAccount || '—' }}
          </el-descriptions-item>
          <el-descriptions-item label="付款凭证号">
            {{ receiptDetail.receipt.paidVoucherNo || '—' }}
          </el-descriptions-item>
          <el-descriptions-item label="登记时间">
            {{ formatLedgerTime(receiptDetail.receipt.registeredAt) || '—' }}
          </el-descriptions-item>
          <el-descriptions-item label="确认时间">
            {{ formatLedgerTime(receiptDetail.receipt.confirmedAt) || '—' }}
          </el-descriptions-item>
          <el-descriptions-item
            v-if="receiptDetail.receipt.reviewRemark"
            label="复核备注"
            :span="2"
          >
            {{ receiptDetail.receipt.reviewRemark }}
          </el-descriptions-item>
        </el-descriptions>

        <p class="receipt-amount-scope">
          金额口径：当前净应收——含周期后发生的退款、冲正与抵扣，永远反映最新净额，不按周期截止时间冻结；
          历史点位见下方调整留痕。「系统计算应缴」为生成时快照。
        </p>

        <div class="receipt-actions">
          <template v-if="receiptDetail.receipt.status === 'unregistered'">
            <el-button
              size="small"
              :loading="receiptActionLoading"
              @click="handleRecalculateReceipt"
            >
              按订单重算
            </el-button>
            <el-button
              size="small"
              @click="adjustFormVisible = !adjustFormVisible"
            >
              调整金额
            </el-button>
            <el-button
              size="small"
              type="primary"
              @click="payFormVisible = !payFormVisible"
            >
              代登记付款
            </el-button>
          </template>
          <template v-else-if="receiptDetail.receipt.status === 'registered'">
            <el-button
              size="small"
              type="success"
              :loading="receiptActionLoading"
              @click="handleConfirmReceipt"
            >
              确认到账
            </el-button>
            <el-button
              size="small"
              type="danger"
              plain
              @click="rejectFormVisible = !rejectFormVisible"
            >
              驳回
            </el-button>
          </template>
          <span
            v-else
            class="receipt-settled-tip"
          >已确认到账，金额与凭证已锁定</span>
        </div>

        <div
          v-if="adjustFormVisible"
          class="receipt-inline-form"
        >
          <el-input
            v-model="adjustForm.amount"
            placeholder="调整后应缴金额（元）"
            class="receipt-form-input"
          />
          <el-input
            v-model="adjustForm.remark"
            placeholder="调整原因（可选）"
            class="receipt-form-input"
          />
          <el-button
            type="primary"
            size="small"
            :loading="receiptActionLoading"
            @click="handleAdjustReceiptAmount"
          >
            保存调整
          </el-button>
        </div>

        <div
          v-if="payFormVisible"
          class="receipt-inline-form receipt-pay-form"
        >
          <el-input
            v-model="payForm.amount"
            placeholder="付款金额（元）"
            class="receipt-form-input"
          />
          <el-input
            v-model="payForm.paidAccount"
            placeholder="付款账户摘要"
            class="receipt-form-input"
          />
          <el-input
            v-model="payForm.paidVoucherNo"
            placeholder="付款凭证号（可选）"
            class="receipt-form-input"
          />
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            class="receipt-file-input"
            @change="handleReceiptFileChange"
          >
          <el-button
            type="primary"
            size="small"
            :loading="receiptActionLoading"
            @click="handleRegisterReceiptPayment"
          >
            登记付款
          </el-button>
        </div>

        <div
          v-if="rejectFormVisible"
          class="receipt-inline-form"
        >
          <el-input
            v-model="rejectForm.remark"
            placeholder="驳回原因（必填）"
            class="receipt-form-input"
          />
          <el-button
            type="danger"
            size="small"
            :loading="receiptActionLoading"
            @click="handleRejectReceipt"
          >
            确认驳回
          </el-button>
        </div>

        <h4 class="receipt-section-title">
          调整留痕
        </h4>
        <el-table
          :data="receiptDetail.adjustments"
          border
          size="small"
          empty-text="暂无金额调整"
        >
          <el-table-column
            prop="createdAt"
            label="时间"
            width="170"
          />
          <el-table-column
            label="来源"
            width="90"
            align="center"
          >
            <template #default="{ row }">
              {{ row.source === 'recalculate' ? '系统重算' : '人工调整' }}
            </template>
          </el-table-column>
          <el-table-column
            label="调整前"
            width="110"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.fromAmountCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="调整后"
            width="110"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.toAmountCents) }}
            </template>
          </el-table-column>
          <el-table-column
            prop="operatorName"
            label="操作人"
            width="110"
            show-overflow-tooltip
          />
          <el-table-column
            prop="remark"
            label="备注"
            min-width="140"
            show-overflow-tooltip
          />
        </el-table>

        <h4 class="receipt-section-title">
          收款凭证
        </h4>
        <div
          v-if="receiptDetail.vouchers.length === 0"
          class="receipt-empty-voucher"
        >
          暂无凭证
        </div>
        <div
          v-for="voucher in receiptDetail.vouchers"
          :key="voucher.id"
          class="receipt-voucher-row"
        >
          <button
            type="button"
            class="receipt-voucher-link"
            @click="downloadReceiptVoucher(voucher)"
          >
            {{ voucher.fileName }}
          </button>
          <span>{{ formatLedgerTime(voucher.uploadedAt) }}</span>
        </div>
      </div>
      <template #footer>
        <el-button @click="receiptDetailVisible = false">
          关闭
        </el-button>
      </template>
    </el-dialog>

    <!-- 对账汇总：经理维度 + 平台维度 -->
    <el-dialog
      v-model="reconciliationVisible"
      title="对账汇总"
      width="860px"
      class="mobile-fullscreen-dialog"
      append-to-body
    >
      <div class="recon-filter">
        <el-date-picker
          v-model="reconDateRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
        />
        <el-select
          v-model="reconManager"
          placeholder="全部经理"
          clearable
          filterable
          class="recon-manager"
        >
          <el-option
            v-for="manager in managers"
            :key="manager.id"
            :label="manager.teamName || manager.name || manager.id"
            :value="manager.id"
          />
        </el-select>
        <el-button
          type="primary"
          :loading="reconLoading"
          @click="loadReconciliation"
        >
          统计
        </el-button>
      </div>

      <div
        v-loading="reconLoading"
        class="recon-body"
      >
        <div class="recon-summary">
          <div class="recon-item">
            <span>批次数</span>
            <strong>{{ summary.batchCount }}</strong>
          </div>
          <div class="recon-item">
            <span>明细数</span>
            <strong>{{ summary.itemCount }}</strong>
          </div>
          <div class="recon-item">
            <span>应付总额</span>
            <strong>{{ formatCentsWithSymbol(summary.totalPayableCents) }}</strong>
          </div>
          <div class="recon-item">
            <span>已确认到账（经理）</span>
            <strong>{{ formatCentsWithSymbol(summary.fundingConfirmedCents) }}</strong>
          </div>
          <div class="recon-item">
            <span>已打款（推广者）</span>
            <strong>{{ formatCentsWithSymbol(summary.paidCents) }}</strong>
          </div>
          <div class="recon-item">
            <span>已确认到账（推广者）</span>
            <strong>{{ formatCentsWithSymbol(summary.confirmedCents) }}</strong>
          </div>
          <div class="recon-item">
            <span>打款失败 / 取消明细</span>
            <strong>{{ summary.failedCount }} / {{ summary.canceledCount }}</strong>
          </div>
        </div>

        <el-table
          :data="byManager"
          border
          size="small"
          empty-text="所选范围内暂无数据"
        >
          <el-table-column
            prop="managerNameSnapshot"
            label="经理/团队"
            min-width="140"
            show-overflow-tooltip
          />
          <el-table-column
            label="批次数"
            width="80"
            align="center"
          >
            <template #default="{ row }">
              {{ row.batchCount }}
            </template>
          </el-table-column>
          <el-table-column
            label="明细数"
            width="80"
            align="center"
          >
            <template #default="{ row }">
              {{ row.itemCount }}
            </template>
          </el-table-column>
          <el-table-column
            label="应付总额"
            min-width="120"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.totalPayableCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="经理已付到账"
            min-width="130"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.fundingConfirmedCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="平台已打款"
            min-width="120"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.paidCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="推广者已到账"
            min-width="130"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.confirmedCents) }}
            </template>
          </el-table-column>
        </el-table>
      </div>

      <template #footer>
        <el-button @click="reconciliationVisible = false">
          关闭
        </el-button>
        <el-button
          type="primary"
          :disabled="byManager.length === 0"
          @click="handleExportReconciliation"
        >
          导出对账汇总
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import MobileFilterDrawer from '../../components/MobileFilterDrawer.vue'
import MobileDateRangeField from '../../components/MobileDateRangeField.vue'
import { useSettlementAdminView } from './composables/useSettlementAdminView'

const {
  filterDrawer,
  ledgerTabsRef,
  paginationLayout,
  exporting,
  list,
  pagination,
  managers,
  filterManager,
  filterStatus,
  filterKeyword,
  filterDateRange,
  activeTab,
  loading,
  loadError,
  currentTotal,
  filterStage,
  filterReceiptStatus,
  commissionList,
  receiptList,
  ledgerExporting,
  ledgerEntries,
  ledgerSummary,
  RECEIPT_STATUS_OPTIONS,
  filterKeywordPlaceholder,
  currentList,
  receiptStatusTag,
  formatLedgerTime,
  paidDetailVisible,
  paidDetailLoading,
  paidDetailRows,
  paidDetailTitle,
  receiptExporting,
  createReceiptVisible,
  createReceiptSubmitting,
  createReceiptForm,
  receiptDetailVisible,
  receiptDetailLoading,
  receiptDetail,
  receiptActionLoading,
  adjustFormVisible,
  adjustForm,
  payFormVisible,
  payForm,
  rejectFormVisible,
  rejectForm,
  openCreateReceipt,
  handleCreateReceipt,
  openReceiptDetail,
  handleRecalculateReceipt,
  handleAdjustReceiptAmount,
  handleReceiptFileChange,
  handleRegisterReceiptPayment,
  handleConfirmReceipt,
  handleRejectReceipt,
  handleQuickConfirmReceipt,
  downloadReceiptVoucher,
  handleExportReceipts,
  reconciliationVisible,
  reconLoading,
  reconDateRange,
  reconManager,
  summary,
  byManager,
  handleExportLedger,
  refreshCurrent,
  pageRef,
  handleFilterChange,
  handleTabChange,
  handleReset,
  drawerStartDate,
  drawerEndDate,
  openFilterDrawer,
  handleDrawerConfirm,
  handleDrawerReset,
  openDetail,
  handleExportItems,
  openCommissionDetail,
  handleExportCommissionBatch,
  openReconciliation,
  loadReconciliation,
  handleExportReconciliation,
  isMobile,
  offset,
  hintText,
  formatCents,
  formatCentsWithSymbol,
  SETTLEMENT_BATCH_STATUS_OPTIONS,
  batchStatusTag,
  batchStatusText,
} = useSettlementAdminView()
</script>

<style lang="scss" scoped>
.settlement-admin {
  padding: 4px;
}

/* 移动端下拉刷新指示器（桌面端隐藏） */
.pull-refresh {
  display: none;
}

.page-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;

  h3 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
    color: #303133;
  }

  p {
    margin: 4px 0 0;
    font-size: 12px;
    color: #909399;
  }
}

.page-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.settlement-filter-bar {
  margin-bottom: 12px;
}

.filter-item {
  width: 150px;
}

.filter-search {
  width: 220px;
}

.amount {
  font-variant-numeric: tabular-nums;
}

.batch-card-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.batch-card {
  padding: 12px;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 10px;
}

.batch-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.batch-no {
  display: -webkit-box;
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  color: #303133;
  overflow-wrap: break-word;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.batch-manager {
  margin: 6px 0 0;
  font-size: 12px;
  color: #606266;
  overflow-wrap: anywhere;
}

.batch-meta {
  margin: 4px 0 0;
  font-size: 11px;
  color: #909399;
}

.batch-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 10px;
}

.batch-stats--two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.batch-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;

  span {
    font-size: 11px;
    color: #909399;
  }

  strong {
    overflow: hidden;
    font-size: 13px;
    color: #303133;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
}

.ledger-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;

  :deep(.el-radio-button__inner) {
    white-space: nowrap;
  }
}

.batch-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
}

.batch-note {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: #909399;
}

.batch-card-actions {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
}

.batch-time {
  min-width: 0;
  font-size: 11px;
  color: #909399;
  overflow-wrap: anywhere;
}

.batch-detail-btn {
  flex: 0 0 auto;
  height: 44px;
  padding: 0 16px;
  font: inherit;
  font-size: 13px;
  color: #409eff;
  cursor: pointer;
  background: #ecf5ff;
  border: 1px solid #b3d8ff;
  border-radius: 8px;
}

.pagination-container {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

@media (max-width: 768px) {
  .page-head {
    gap: 8px;

    p {
      display: -webkit-box;
      overflow: hidden;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
    }
  }

  .page-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    width: 100%;

    :deep(.el-button) {
      width: 100%;
      margin-left: 0;
    }
  }

  /* 移动端下拉刷新指示器（默认隐藏，媒体查询内显示） */
  .pull-refresh {
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    transition: height 0.2s ease;
  }

  /* 四个页签单行横向滚动，避免折成三行 */
  .ledger-tabs {
    flex-wrap: nowrap;
    padding-bottom: 2px;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;

    &::-webkit-scrollbar {
      display: none;
    }

    :deep(.el-radio-button) {
      flex: 0 0 auto;
    }

    :deep(.el-radio-button__inner) {
      display: flex;
      align-items: center;
      min-height: 44px;
      padding: 0 12px;
      font-size: 13px;
    }
  }

  .batch-card-foot {
    flex-direction: column;
    align-items: stretch;
  }

  .batch-card-actions {
    width: 100%;
  }

  .batch-detail-btn {
    flex: 1;
  }

  .ledger-summary {
    padding: 10px 12px;
  }

  .ledger-summary-row {
    flex-direction: column;
    gap: 6px;
  }

  .ledger-summary-label {
    min-width: 0;
  }

  .ledger-summary-values {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px 12px;
    width: 100%;
  }

  .pagination-container {
    flex-direction: column;
    align-items: center;
    gap: 6px;
    justify-content: center;
    overflow-x: auto;

    .pagination-total {
      font-size: 12px;
      color: #909399;
    }
  }
}

.recon-filter {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.recon-manager {
  width: 180px;
}

.recon-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  padding: 12px;
  margin-bottom: 12px;
  background: #fafafa;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}

.receipt-dialog-tip {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;
}

.ledger-summary {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
  padding: 12px 16px;
  border: 1px solid #ebeef5;
  border-radius: 6px;
  background: #fafafa;
}

.ledger-summary-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 20px;
  font-size: 13px;
  color: #606266;
}

.ledger-summary-values {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
}

.ledger-summary-label {
  min-width: 180px;
  font-weight: 600;
  color: #303133;
}

.ledger-summary-net {
  padding-top: 8px;
  border-top: 1px dashed #dcdfe6;
}

.receipt-detail {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.receipt-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.receipt-amount-scope {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;
}

.receipt-settled-tip {
  font-size: 12px;
  color: #67c23a;
}

.receipt-inline-form {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px;
  background: #fafafa;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}

.receipt-form-input {
  width: 190px;
}

.receipt-file-input {
  max-width: 240px;
  font-size: 12px;
}

.receipt-section-title {
  margin: 4px 0 0;
  font-size: 13px;
  color: #303133;
}

.receipt-empty-voucher {
  font-size: 12px;
  color: #909399;
}

.receipt-voucher-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 0;
  font-size: 12px;
  color: #909399;
  border-bottom: 1px dashed #ebeef5;
}

.receipt-voucher-link {
  padding: 0;
  font: inherit;
  color: #409eff;
  cursor: pointer;
  background: none;
  border: none;
}

@media (max-width: 768px) {
  .receipt-form-input {
    width: 100%;
  }
}
</style>
