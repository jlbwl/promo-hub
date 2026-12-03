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
        class="filter-date"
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
      <el-date-picker
        v-model="drawerStartDate"
        type="date"
        value-format="YYYY-MM-DD"
        placeholder="开始日期"
        :editable="false"
        :disabled-date="disableStartDate"
        popper-class="admin-date-popper"
        clearable
      />
      <el-date-picker
        v-model="drawerEndDate"
        type="date"
        value-format="YYYY-MM-DD"
        placeholder="结束日期"
        :editable="false"
        :disabled-date="disableEndDate"
        popper-class="admin-date-popper"
        clearable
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
        应缴金额 = 周期内合格订单推广费全额 − 已发生的退款/冲正/抵扣冲减，未发生的冲减不预扣；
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
          <el-descriptions-item label="当前应缴">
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
import { computed, nextTick, onMounted, reactive, ref, type ComponentPublicInstance } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { get } from '@promo/shared/utils/request'
import { formatCents, formatCentsWithSymbol, formatDate, yuanToCents } from '@promo/shared/utils/helpers'
import { SETTLEMENT_BATCH_STATUS_OPTIONS } from '@promo/shared/utils/constants'
import type {
  CommissionPaidBatch,
  CommissionPaidBatchItem,
  Manager,
  PlatformLedgerOverview,
  PlatformReceipt,
  PlatformReceiptDetail,
  PlatformReceiptVoucher,
  SettlementBatch,
  SettlementReconciliation,
} from '@promo/shared/types'
import {
  adjustPlatformReceiptAmount,
  createPlatformReceipt,
  downloadPlatformReceiptVoucher,
  exportCommissionPaidBatchCsv,
  exportItemsCsv,
  exportPlatformLedgerCsv,
  exportPlatformReceiptsCsv,
  fetchBatches,
  fetchCommissionPaidBatchItems,
  fetchCommissionPaidBatches,
  fetchPlatformLedger,
  fetchPlatformReceiptDetail,
  fetchPlatformReceipts,
  fetchReconciliation,
  recalculatePlatformReceipt,
  registerPlatformReceiptPayment,
  reviewPlatformReceipt,
  saveBlob,
  uploadPlatformReceiptVoucher,
} from './api'
import {
  batchStatusTag,
  batchStatusText,
  dateRangeQuery,
  formatDateValue,
  isDateRangeReversed,
  showSettlementError,
  toDateRange,
} from './utils'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import MobileFilterDrawer from '../../components/MobileFilterDrawer.vue'

const router = useRouter()
const { isMobile } = useIsMobile()
const filterDrawer = ref<InstanceType<typeof MobileFilterDrawer> | null>(null)
const ledgerTabsRef = ref<ComponentPublicInstance | null>(null)
// 移动端隐藏每页条数，避免分页器超出视口
const paginationLayout = computed(() =>
  isMobile.value ? 'prev, pager, next' : 'total, sizes, prev, pager, next',
)

const exporting = ref(false)
const list = ref<SettlementBatch[]>([])
const pagination = reactive({ page: 1, pageSize: 20 })
const managers = ref<Manager[]>([])

const filterManager = ref('')
const filterStatus = ref('')
const filterKeyword = ref('')
const filterDateRange = ref<string[] | null>(null)

// 平台资金台账：经理结算 / 团队结算 / 应收收款单 / 净额对账
const activeTab = ref<'batch' | 'commission' | 'receipt' | 'ledger'>('batch')
// 2.9：4 个 Tab 独立维护 loading/error/total，避免切换页签时串用彼此的加载态与总数
const tabLoading = reactive({ batch: false, commission: false, receipt: false, ledger: false })
const tabError = reactive({ batch: false, commission: false, receipt: false, ledger: false })
const tabTotal = reactive({ batch: 0, commission: 0, receipt: 0, ledger: 0 })
const loading = computed(() => tabLoading[activeTab.value])
// 当前页签是否加载失败：失败时展示失败态与重试入口
const loadError = computed(() => tabError[activeTab.value])
const currentTotal = computed(() => tabTotal[activeTab.value])
// 请求序号：只接受各 Tab 最后一次请求的响应，防止慢响应覆盖新页签/新筛选的数据
const fetchSeq: Record<'batch' | 'commission' | 'receipt' | 'ledger', number> = {
  batch: 0,
  commission: 0,
  receipt: 0,
  ledger: 0,
}
const filterStage = ref('')
const filterReceiptStatus = ref('')
const commissionList = ref<CommissionPaidBatch[]>([])
const receiptList = ref<PlatformReceipt[]>([])
const ledgerOverview = ref<PlatformLedgerOverview | null>(null)
const ledgerExporting = ref<'receivable' | 'payable' | ''>('')
const ledgerEntries = computed(() => ledgerOverview.value?.entries || [])
const ledgerSummary = computed(
  () =>
    ledgerOverview.value?.summary || {
      receivable: { receiptCount: 0, dueCents: 0, receivedCents: 0, pendingCents: 0 },
      payable: { itemCount: 0, amountCents: 0, prepayCents: 0, tailCents: 0 },
      netCents: 0,
    }
)
const RECEIPT_STATUS_OPTIONS = [
  { value: 'unregistered', label: '应缴未登记' },
  { value: 'registered', label: '已登记待确认' },
  { value: 'confirmed', label: '已确认到账' },
]
const filterKeywordPlaceholder = computed(() => {
  if (activeTab.value === 'batch') return '批次号 / 经理'
  if (activeTab.value === 'commission') return '批次号 / 经理 / 团队'
  if (activeTab.value === 'ledger') return '经理 / 团队'
  return '收款单号 / 经理 / 团队'
})
const currentList = computed(() => {
  if (activeTab.value === 'batch') return list.value
  if (activeTab.value === 'commission') return commissionList.value
  if (activeTab.value === 'ledger') return ledgerEntries.value
  return receiptList.value
})

const receiptStatusTag = (status: string) => {
  if (status === 'confirmed') return 'success'
  if (status === 'registered') return 'warning'
  return 'info'
}

/** 时间统一格式化：接口返回 ISO，卡片与表格展示到分钟 */
const formatLedgerTime = (value: string | null | undefined) =>
  value ? formatDate(value, 'YYYY-MM-DD HH:mm') : '—'

const paidDetailVisible = ref(false)
const paidDetailLoading = ref(false)
const paidDetailRows = ref<CommissionPaidBatchItem[]>([])
const paidDetailTitle = ref('打款明细')
const paidExporting = ref(false)

// ============ 平台应收（经理 → 平台） ============
const receiptExporting = ref(false)
const createReceiptVisible = ref(false)
const createReceiptSubmitting = ref(false)
const createReceiptForm = reactive({
  managerId: '',
  periodRange: null as string[] | null,
  remark: '',
})
const receiptDetailVisible = ref(false)
const receiptDetailLoading = ref(false)
const receiptDetail = ref<PlatformReceiptDetail | null>(null)
const receiptActionLoading = ref(false)
const adjustFormVisible = ref(false)
const adjustForm = reactive({ amount: '', remark: '' })
const payFormVisible = ref(false)
const payForm = reactive({ amount: '', paidAccount: '', paidVoucherNo: '' })
const receiptVoucherFile = ref<File | null>(null)
const rejectFormVisible = ref(false)
const rejectForm = reactive({ remark: '' })

// 元 → 整数分统一使用 shared 实现

const resetReceiptForms = () => {
  adjustFormVisible.value = false
  payFormVisible.value = false
  rejectFormVisible.value = false
  adjustForm.amount = ''
  adjustForm.remark = ''
  payForm.amount = ''
  payForm.paidAccount = ''
  payForm.paidVoucherNo = ''
  receiptVoucherFile.value = null
  rejectForm.remark = ''
}

const applyReceiptDetail = (detail: PlatformReceiptDetail) => {
  receiptDetail.value = detail
  const index = receiptList.value.findIndex((item) => item.id === detail.receipt.id)
  if (index >= 0) {
    receiptList.value[index] = detail.receipt
  }
}

const openCreateReceipt = () => {
  createReceiptForm.managerId = ''
  createReceiptForm.periodRange = null
  createReceiptForm.remark = ''
  createReceiptVisible.value = true
}

const handleCreateReceipt = async () => {
  if (createReceiptSubmitting.value) return
  if (!createReceiptForm.managerId) {
    ElMessage.warning('请选择经理')
    return
  }
  if (!createReceiptForm.periodRange || createReceiptForm.periodRange.length !== 2) {
    ElMessage.warning('请选择应收周期')
    return
  }
  createReceiptSubmitting.value = true
  try {
    const result = await createPlatformReceipt({
      managerId: createReceiptForm.managerId,
      periodStart: createReceiptForm.periodRange[0],
      periodEnd: createReceiptForm.periodRange[1],
      remark: createReceiptForm.remark.trim() || undefined,
    })
    ElMessage.success(result.replayed ? '该周期应收单已存在' : '应收单已创建')
    createReceiptVisible.value = false
    await fetchReceiptData()
    applyReceiptDetail(result)
  } catch (error) {
    showSettlementError(error, '创建应收单失败')
  } finally {
    createReceiptSubmitting.value = false
  }
}

const openReceiptDetail = async (row: PlatformReceipt, mode?: 'adjust') => {
  receiptDetailVisible.value = true
  receiptDetailLoading.value = true
  receiptDetail.value = null
  resetReceiptForms()
  try {
    const detail = await fetchPlatformReceiptDetail(row.id)
    applyReceiptDetail(detail)
    if (mode === 'adjust') {
      adjustFormVisible.value = true
      adjustForm.amount = (detail.receipt.dueAmountCents / 100).toFixed(2)
    }
  } catch (error) {
    showSettlementError(error, '加载应收详情失败')
  } finally {
    receiptDetailLoading.value = false
  }
}

const handleRecalculateReceipt = async () => {
  if (!receiptDetail.value || receiptActionLoading.value) return
  receiptActionLoading.value = true
  try {
    const detail = await recalculatePlatformReceipt(receiptDetail.value.receipt.id)
    applyReceiptDetail(detail)
    ElMessage.success(detail.changed ? '应缴金额已重算' : '应缴金额无变化')
  } catch (error) {
    showSettlementError(error, '重算应缴金额失败', 'recompute')
  } finally {
    receiptActionLoading.value = false
  }
}

const handleAdjustReceiptAmount = async () => {
  if (!receiptDetail.value || receiptActionLoading.value) return
  const amountCents = yuanToCents(adjustForm.amount)
  if (amountCents === null) {
    ElMessage.warning('请输入正确的应缴金额')
    return
  }
  receiptActionLoading.value = true
  try {
    const detail = await adjustPlatformReceiptAmount(receiptDetail.value.receipt.id, {
      amountCents,
      remark: adjustForm.remark.trim() || undefined,
    })
    applyReceiptDetail(detail)
    adjustFormVisible.value = false
    ElMessage.success(detail.changed === false ? '金额未变化' : '应缴金额已调整')
  } catch (error) {
    showSettlementError(error, '调整应缴金额失败', 'adjust')
  } finally {
    receiptActionLoading.value = false
  }
}

const handleReceiptFileChange = (event: Event) => {
  const input = event.target as HTMLInputElement
  receiptVoucherFile.value = input.files?.[0] || null
}

const handleRegisterReceiptPayment = async () => {
  if (!receiptDetail.value || receiptActionLoading.value) return
  const receipt = receiptDetail.value.receipt
  const amountCents = payForm.amount.trim()
    ? yuanToCents(payForm.amount)
    : receipt.dueAmountCents
  if (amountCents === null || amountCents <= 0) {
    ElMessage.warning('请输入正确的付款金额')
    return
  }
  if (!payForm.paidAccount.trim()) {
    ElMessage.warning('请填写付款账户摘要')
    return
  }
  receiptActionLoading.value = true
  try {
    let voucherId = ''
    if (receiptVoucherFile.value) {
      try {
        const voucher = await uploadPlatformReceiptVoucher(receipt.id, receiptVoucherFile.value)
        voucherId = voucher.id
      } catch (error) {
        showSettlementError(error, '凭证上传失败', 'voucher')
        return
      }
    }
    const detail = await registerPlatformReceiptPayment(receipt.id, {
      amountCents,
      paidAccount: payForm.paidAccount.trim(),
      paidVoucherNo: payForm.paidVoucherNo.trim() || undefined,
      voucherId: voucherId || undefined,
    })
    applyReceiptDetail(detail)
    payFormVisible.value = false
    await fetchReceiptData()
    ElMessage.success('付款登记成功，等待平台确认')
  } catch (error) {
    showSettlementError(error, '登记付款失败', 'register')
  } finally {
    receiptActionLoading.value = false
  }
}

const handleConfirmReceipt = async () => {
  if (!receiptDetail.value || receiptActionLoading.value) return
  receiptActionLoading.value = true
  try {
    const detail = await reviewPlatformReceipt(receiptDetail.value.receipt.id, 'approve', '')
    applyReceiptDetail(detail)
    await fetchReceiptData()
    ElMessage.success('已确认到账')
  } catch (error) {
    showSettlementError(error, '确认到账失败', 'review')
  } finally {
    receiptActionLoading.value = false
  }
}

const handleRejectReceipt = async () => {
  if (!receiptDetail.value || receiptActionLoading.value) return
  const remark = rejectForm.remark.trim()
  if (!remark) {
    ElMessage.warning('驳回时必须填写原因')
    return
  }
  receiptActionLoading.value = true
  try {
    const detail = await reviewPlatformReceipt(receiptDetail.value.receipt.id, 'reject', remark)
    applyReceiptDetail(detail)
    rejectFormVisible.value = false
    rejectForm.remark = ''
    await fetchReceiptData()
    ElMessage.success('已驳回，应收单退回「应缴未登记」')
  } catch (error) {
    showSettlementError(error, '驳回失败')
  } finally {
    receiptActionLoading.value = false
  }
}

const handleQuickConfirmReceipt = async (row: PlatformReceipt) => {
  if (receiptActionLoading.value) return
  receiptActionLoading.value = true
  try {
    await reviewPlatformReceipt(row.id, 'approve', '')
    await fetchReceiptData()
    ElMessage.success('已确认到账')
  } catch (error) {
    showSettlementError(error, '确认到账失败', 'review')
  } finally {
    receiptActionLoading.value = false
  }
}

const downloadReceiptVoucher = async (voucher: PlatformReceiptVoucher) => {
  try {
    const blob = await downloadPlatformReceiptVoucher(voucher.id)
    saveBlob(blob, voucher.fileName || `收款凭证_${voucher.id}`)
  } catch (error) {
    showSettlementError(error, '下载凭证失败')
  }
}

const handleExportReceipts = async () => {
  if (receiptExporting.value) return
  receiptExporting.value = true
  try {
    const blob = await exportPlatformReceiptsCsv({
      managerId: filterManager.value || undefined,
      status: filterReceiptStatus.value || undefined,
      keyword: filterKeyword.value.trim() || undefined,
      periodStart: filterDateRange.value?.[0] || undefined,
      periodEnd: filterDateRange.value?.[1] || undefined,
    })
    saveBlob(blob, `平台应收_${formatDate(new Date(), 'YYYY-MM-DD')}.csv`)
  } catch (error) {
    showSettlementError(error, '导出应收列表失败')
  } finally {
    receiptExporting.value = false
  }
}

const reconciliationVisible = ref(false)
const reconLoading = ref(false)
const reconDateRange = ref<string[] | null>(null)
const reconManager = ref('')
const summary = reactive({
  batchCount: 0,
  itemCount: 0,
  totalPayableCents: 0,
  fundingConfirmedCents: 0,
  paidCents: 0,
  confirmedCents: 0,
  failedCount: 0,
  canceledCount: 0,
})
const byManager = ref<SettlementReconciliation['byManager']>([])

const fetchManagers = async () => {
  try {
    const res = await get<Manager[]>('/managers')
    managers.value = res.data || []
  } catch {
    managers.value = []
  }
}

const fetchBatchesData = async () => {
  const seq = ++fetchSeq.batch
  tabLoading.batch = true
  tabError.batch = false
  try {
    const result = await fetchBatches({
      managerId: filterManager.value || undefined,
      status: filterStatus.value || undefined,
      keyword: filterKeyword.value.trim() || undefined,
      ...dateRangeQuery(filterDateRange.value),
      page: pagination.page,
      pageSize: pagination.pageSize,
    })
    if (seq !== fetchSeq.batch) return
    list.value = result.list || []
    tabTotal.batch = result.total || 0
  } catch (error) {
    if (seq !== fetchSeq.batch) return
    tabError.batch = true
    showSettlementError(error, '获取结算批次失败')
  } finally {
    if (seq === fetchSeq.batch) tabLoading.batch = false
  }
}

const fetchCommissionPaidData = async () => {
  const seq = ++fetchSeq.commission
  tabLoading.commission = true
  tabError.commission = false
  try {
    const result = await fetchCommissionPaidBatches({
      managerId: filterManager.value || undefined,
      stage: filterStage.value || undefined,
      keyword: filterKeyword.value.trim() || undefined,
      ...dateRangeQuery(filterDateRange.value),
      page: pagination.page,
      pageSize: pagination.pageSize,
    })
    if (seq !== fetchSeq.commission) return
    commissionList.value = result.list || []
    tabTotal.commission = result.total || 0
  } catch (error) {
    if (seq !== fetchSeq.commission) return
    tabError.commission = true
    showSettlementError(error, '获取团队结算数据失败')
  } finally {
    if (seq === fetchSeq.commission) tabLoading.commission = false
  }
}

const fetchReceiptData = async () => {
  const seq = ++fetchSeq.receipt
  tabLoading.receipt = true
  tabError.receipt = false
  try {
    const result = await fetchPlatformReceipts({
      managerId: filterManager.value || undefined,
      status: filterReceiptStatus.value || undefined,
      keyword: filterKeyword.value.trim() || undefined,
      periodStart: filterDateRange.value?.[0] || undefined,
      periodEnd: filterDateRange.value?.[1] || undefined,
      page: pagination.page,
      pageSize: pagination.pageSize,
    })
    if (seq !== fetchSeq.receipt) return
    receiptList.value = result.list || []
    tabTotal.receipt = result.total || 0
  } catch (error) {
    if (seq !== fetchSeq.receipt) return
    tabError.receipt = true
    showSettlementError(error, '获取应收收款单失败')
  } finally {
    if (seq === fetchSeq.receipt) tabLoading.receipt = false
  }
}

const fetchLedgerData = async () => {
  const seq = ++fetchSeq.ledger
  tabLoading.ledger = true
  tabError.ledger = false
  try {
    const overview = await fetchPlatformLedger({
      managerId: filterManager.value || undefined,
      keyword: filterKeyword.value.trim() || undefined,
      startDate: filterDateRange.value?.[0] || undefined,
      endDate: filterDateRange.value?.[1] || undefined,
    })
    if (seq !== fetchSeq.ledger) return
    ledgerOverview.value = overview
  } catch (error) {
    if (seq !== fetchSeq.ledger) return
    tabError.ledger = true
    showSettlementError(error, '获取净额对账失败')
  } finally {
    if (seq === fetchSeq.ledger) tabLoading.ledger = false
  }
}

const handleExportLedger = async (source: 'receivable' | 'payable') => {
  if (ledgerExporting.value) return
  ledgerExporting.value = source
  try {
    const blob = await exportPlatformLedgerCsv({
      source,
      managerId: filterManager.value || undefined,
      keyword: filterKeyword.value.trim() || undefined,
      startDate: filterDateRange.value?.[0] || undefined,
      endDate: filterDateRange.value?.[1] || undefined,
    })
    saveBlob(blob, `净额对账_${source === 'receivable' ? '应收' : '应付'}.csv`)
  } catch (error) {
    showSettlementError(error, '导出净额对账失败')
  } finally {
    ledgerExporting.value = ''
  }
}

const refreshCurrent = () => {
  if (activeTab.value === 'batch') {
    fetchBatchesData()
    return
  }
  if (activeTab.value === 'commission') {
    fetchCommissionPaidData()
    return
  }
  if (activeTab.value === 'ledger') {
    fetchLedgerData()
    return
  }
  fetchReceiptData()
}

// 移动端下拉刷新：复用 refreshCurrent，保持与按钮刷新同一口径（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(() => refreshCurrent(), pageRef)

const handleFilterChange = () => {
  pagination.page = 1
  refreshCurrent()
}

const handleTabChange = () => {
  pagination.page = 1
  refreshCurrent()
  // 移动端页签单行滚动：切换后把当前项滚到可视区
  if (!isMobile.value) return
  nextTick(() => {
    const root = ledgerTabsRef.value?.$el as HTMLElement | undefined
    const active = root?.querySelector('.el-radio-button.is-active')
    active?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })
  })
}

const handleReset = () => {
  filterManager.value = ''
  filterStatus.value = ''
  filterStage.value = ''
  filterReceiptStatus.value = ''
  filterKeyword.value = ''
  filterDateRange.value = null
  handleFilterChange()
}

// 移动端筛选抽屉：日期拆成起止两个单日选择，避免范围面板在窄屏被裁切
const drawerStartDate = ref('')
const drawerEndDate = ref('')

const openFilterDrawer = () => {
  drawerStartDate.value = filterDateRange.value?.[0] || ''
  drawerEndDate.value = filterDateRange.value?.[1] || ''
  filterDrawer.value?.open()
}

const handleDrawerConfirm = () => {
  if (isDateRangeReversed(drawerStartDate.value, drawerEndDate.value)) {
    ElMessage.warning('开始日期不能晚于结束日期')
    return
  }
  // 只选一端时保留其位置：开始日期仍是下界、结束日期仍是上界，
  // 不能压缩数组，否则只选结束日期会被当成开始日期造成区间反转
  filterDateRange.value = toDateRange(drawerStartDate.value, drawerEndDate.value)
  handleFilterChange()
}

// 移动端两个单日选择器互相限制，避免选出倒置区间
const disableStartDate = (date: Date) =>
  Boolean(drawerEndDate.value) && formatDateValue(date) > drawerEndDate.value
const disableEndDate = (date: Date) =>
  Boolean(drawerStartDate.value) && formatDateValue(date) < drawerStartDate.value

// 移动端筛选抽屉重置：清空条件后刷新并收起抽屉
const handleDrawerReset = () => {
  drawerStartDate.value = ''
  drawerEndDate.value = ''
  handleReset()
  filterDrawer.value?.close()
}

const openDetail = (row: SettlementBatch) => {
  router.push(`/settlements/${row.id}`)
}

const handleExportItems = async () => {
  if (exporting.value) return
  exporting.value = true
  try {
    const blob = await exportItemsCsv({
      managerId: filterManager.value || undefined,
      status: filterStatus.value || undefined,
      keyword: filterKeyword.value.trim() || undefined,
      ...dateRangeQuery(filterDateRange.value),
    })
    saveBlob(blob, `结算明细_${formatDate(new Date(), 'YYYY-MM-DD')}.csv`)
  } catch (error) {
    showSettlementError(error, '导出明细失败')
  } finally {
    exporting.value = false
  }
}

const openCommissionDetail = async (row: CommissionPaidBatch) => {
  paidDetailVisible.value = true
  paidDetailLoading.value = true
  paidDetailRows.value = []
  paidDetailTitle.value = `${row.batchNo} · 打款明细`
  try {
    const result = await fetchCommissionPaidBatchItems({
      payDate: row.payDate,
      settleStage: row.settleStage,
      managerId: row.managerId,
      teamName: row.teamName,
    })
    paidDetailRows.value = result.list || []
  } catch (error) {
    showSettlementError(error, '获取打款明细失败')
  } finally {
    paidDetailLoading.value = false
  }
}

const handleExportCommissionBatch = async (row: CommissionPaidBatch) => {
  if (paidExporting.value) return
  paidExporting.value = true
  try {
    const blob = await exportCommissionPaidBatchCsv({
      payDate: row.payDate,
      settleStage: row.settleStage,
      managerId: row.managerId,
      teamName: row.teamName,
    })
    const typeText = row.settleStage === 'tail' ? '尾款' : '预付'
    saveBlob(blob, `${typeText}打款_${row.payDate}_${row.teamName || row.managerNameSnapshot}.csv`)
  } catch (error) {
    showSettlementError(error, '导出打款明细失败')
  } finally {
    paidExporting.value = false
  }
}

const openReconciliation = () => {
  reconciliationVisible.value = true
  if (!reconDateRange.value) {
    const now = new Date()
    const first = new Date(now.getFullYear(), now.getMonth(), 1)
    const fmt = (date: Date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    reconDateRange.value = [fmt(first), fmt(now)]
  }
  loadReconciliation()
}

const loadReconciliation = async () => {
  reconLoading.value = true
  try {
    const result = await fetchReconciliation({
      managerId: reconManager.value || undefined,
      startDate: reconDateRange.value?.[0],
      endDate: reconDateRange.value?.[1],
    })
    Object.assign(summary, result.summary || {})
    byManager.value = result.byManager || []
  } catch (error) {
    showSettlementError(error, '获取对账汇总失败')
  } finally {
    reconLoading.value = false
  }
}

/** 对账汇总导出（前端按当前汇总结果生成 CSV，金额用元且保留两位小数） */
const handleExportReconciliation = () => {
  const header = ['经理/团队', '批次数', '明细数', '应付总额(元)', '经理已付到账(元)', '平台已打款(元)', '推广者已到账(元)']
  const escape = (value: unknown) => {
    let text = String(value ?? '')
    // 防 CSV 公式注入：Excel/Sheets 会执行以这些字符开头的单元格
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
    return `"${text.replace(/"/g, '""')}"`
  }
  const rows = byManager.value.map((row) => [
    row.managerNameSnapshot || row.managerId,
    row.batchCount,
    row.itemCount,
    formatCents(row.totalPayableCents),
    formatCents(row.fundingConfirmedCents),
    formatCents(row.paidCents),
    formatCents(row.confirmedCents),
  ])
  rows.push([
    '合计',
    summary.batchCount,
    summary.itemCount,
    formatCents(summary.totalPayableCents),
    formatCents(summary.fundingConfirmedCents),
    formatCents(summary.paidCents),
    formatCents(summary.confirmedCents),
  ])
  const csv = [header, ...rows].map((line) => line.map(escape).join(',')).join('\r\n')
  const range = reconDateRange.value?.length === 2 ? `${reconDateRange.value[0]}_${reconDateRange.value[1]}` : '全部'
  saveBlob(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' }), `结算对账汇总_${range}.csv`)
}

onMounted(() => {
  fetchManagers()
  fetchBatchesData()
})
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

.filter-date {
  max-width: 280px;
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
