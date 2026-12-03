<template>
  <div
    ref="pageRef"
    class="commission-settlement"
  >
    <!-- 移动端下拉刷新指示器（桌面端隐藏） -->
    <div
      class="pull-refresh"
      :style="{ height: `${offset}px` }"
    >
      <span v-if="offset > 0">{{ hintText }}</span>
    </div>

    <!-- 筛选栏：桌面常驻，移动端收进抽屉 -->
    <el-card
      v-if="!isMobile"
      class="filter-card"
      shadow="never"
    >
      <div class="filters">
        <el-select
          v-model="filters.stage"
          placeholder="全部阶段"
          clearable
          class="filter-stage"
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
          v-model="filters.status"
          placeholder="全部状态"
          clearable
          class="filter-status"
        >
          <el-option
            label="待打款"
            value="pending"
          />
          <el-option
            label="已打款"
            value="paid"
          />
          <el-option
            label="已作废"
            value="canceled"
          />
          <el-option
            label="已冲正"
            value="reversed"
          />
          <el-option
            label="已抵扣"
            value="offset"
          />
        </el-select>
        <el-input
          v-model="filters.keyword"
          placeholder="订单号 / 用户姓名 / 手机号 / 产品"
          clearable
          class="filter-keyword"
          @keyup.enter="handleSearch"
        />
        <el-date-picker
          v-model="dateRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          start-placeholder="生成开始"
          end-placeholder="生成结束"
          unlink-panels
          class="date-range-picker"
        />
        <el-button
          type="primary"
          @click="handleSearch"
        >
          查询
        </el-button>
        <el-button @click="handleReset">
          重置
        </el-button>
      </div>
    </el-card>
    <template v-else>
      <div class="mobile-toolbar">
        <el-button
          icon="Filter"
          class="mobile-filter-btn"
          @click="openFilterDrawer"
        >
          筛选{{ activeFilterCount ? `（${activeFilterCount}）` : '' }}
        </el-button>
      </div>
      <div
        v-if="filterChips.length"
        class="filter-chips"
      >
        <el-tag
          v-for="chip in filterChips"
          :key="chip"
          size="small"
          type="info"
          effect="plain"
        >
          {{ chip }}
        </el-tag>
      </div>
    </template>

    <MobileFilterDrawer
      ref="filterDrawer"
      title="筛选核销流水"
      @confirm="handleSearch"
      @reset="handleReset"
    >
      <el-select
        v-model="filters.stage"
        placeholder="全部阶段"
        clearable
        class="mobile-filter-field"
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
        v-model="filters.status"
        placeholder="全部状态"
        clearable
        class="mobile-filter-field"
      >
        <el-option
          label="待打款"
          value="pending"
        />
        <el-option
          label="已打款"
          value="paid"
        />
        <el-option
          label="已作废"
          value="canceled"
        />
        <el-option
          label="已冲正"
          value="reversed"
        />
        <el-option
          label="已抵扣"
          value="offset"
        />
      </el-select>
      <el-input
        v-model="filters.keyword"
        placeholder="订单号 / 用户姓名 / 手机号 / 产品"
        clearable
        class="mobile-filter-field"
      />
      <MobileDateRangeField
        v-model:start="drawerStartDate"
        v-model:end="drawerEndDate"
        start-placeholder="生成开始"
        end-placeholder="生成结束"
      />
    </MobileFilterDrawer>

    <!-- 净额报表 -->
    <el-card
      v-loading="reportLoading"
      shadow="never"
      class="report-card"
    >
      <template #header>
        <div class="report-head">
          <span class="report-title">结算净额报表</span>
          <span class="sub">按阶段 / 关键词 / 日期统计，不受状态筛选影响</span>
        </div>
      </template>
      <template v-if="report">
        <div class="report-stats">
          <div class="stat-item">
            <div class="stat-label">
              应结总额
            </div>
            <div class="stat-value">
              {{ formatCentsAsYuan(report.summary.totalAmountCents) }}
            </div>
            <div class="sub">
              {{ report.summary.settlementCount }} 笔流水
            </div>
          </div>
          <div class="stat-item">
            <div class="stat-label">
              已打款
            </div>
            <div class="stat-value success">
              {{ formatCentsAsYuan(report.summary.paidAmountCents) }}
            </div>
          </div>
          <div class="stat-item">
            <div class="stat-label">
              待打款
            </div>
            <div class="stat-value warning">
              {{ formatCentsAsYuan(report.summary.pendingAmountCents) }}
            </div>
          </div>
          <div class="stat-item">
            <div class="stat-label">
              净支付
            </div>
            <div class="stat-value">
              {{ formatCentsAsYuan(report.summary.netPaidAmountCents) }}
            </div>
            <div class="sub">
              已打款 - 已冲正 - 已抵扣
            </div>
          </div>
          <template v-if="!isMobile || statsExpanded">
            <div class="stat-item">
              <div class="stat-label">
                已作废
              </div>
              <div class="stat-value muted">
                {{ formatCentsAsYuan(report.summary.canceledAmountCents) }}
              </div>
            </div>
            <div class="stat-item">
              <div class="stat-label">
                已冲正
              </div>
              <div class="stat-value danger">
                {{ formatCentsAsYuan(report.summary.reversedAmountCents) }}
              </div>
            </div>
            <div class="stat-item">
              <div class="stat-label">
                已抵扣
              </div>
              <div class="stat-value muted">
                {{ formatCentsAsYuan(report.summary.offsetAmountCents) }}
              </div>
            </div>
            <div class="stat-item">
              <div class="stat-label">
                退款登记
              </div>
              <div class="stat-value">
                {{ formatCentsAsYuan(report.refunds.amountCents) }}
              </div>
              <div class="sub">
                {{ report.refunds.count }} 笔（客户实际退款）
              </div>
            </div>
          </template>
        </div>
        <button
          v-if="isMobile"
          type="button"
          class="stats-toggle"
          @click="statsExpanded = !statsExpanded"
        >
          {{ statsExpanded ? '收起指标' : '展开全部指标' }}
        </button>

        <el-table
          v-if="!isMobile"
          :data="report.byStage"
          size="small"
          class="report-table"
        >
          <el-table-column
            label="阶段"
            width="80"
          >
            <template #default="{ row }">
              {{ row.stage === 'prepay' ? '预付' : '尾款' }}
            </template>
          </el-table-column>
          <el-table-column
            prop="settlementCount"
            label="笔数"
            width="70"
            align="right"
          />
          <el-table-column
            label="应结"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCentsAsYuan(row.totalAmountCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="已打款"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCentsAsYuan(row.paidAmountCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="待打款"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCentsAsYuan(row.pendingAmountCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="已作废"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCentsAsYuan(row.canceledAmountCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="已冲正"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCentsAsYuan(row.reversedAmountCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="已抵扣"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCentsAsYuan(row.offsetAmountCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="净支付"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCentsAsYuan(row.netPaidAmountCents) }}
            </template>
          </el-table-column>
        </el-table>
        <div
          v-else
          class="stage-cards"
        >
          <article
            v-for="row in report.byStage"
            :key="row.stage"
            class="stage-card"
          >
            <div class="stage-card-head">
              <span class="stage-name">
                <el-tag
                  :type="row.stage === 'prepay' ? 'warning' : 'success'"
                  effect="plain"
                  size="small"
                >
                  {{ row.stage === 'prepay' ? '预付' : '尾款' }}
                </el-tag>
              </span>
              <span class="sub">{{ row.settlementCount }} 笔</span>
            </div>
            <div class="stage-grid">
              <div>
                <span>应结</span>
                <strong>{{ formatCentsAsYuan(row.totalAmountCents) }}</strong>
              </div>
              <div>
                <span>已打款</span>
                <strong>{{ formatCentsAsYuan(row.paidAmountCents) }}</strong>
              </div>
              <div>
                <span>待打款</span>
                <strong>{{ formatCentsAsYuan(row.pendingAmountCents) }}</strong>
              </div>
              <div>
                <span>净支付</span>
                <strong>{{ formatCentsAsYuan(row.netPaidAmountCents) }}</strong>
              </div>
            </div>
            <button
              type="button"
              class="stage-toggle"
              @click="toggleStage(row.stage)"
            >
              {{ expandedStage === row.stage ? '收起' : '更多指标' }}
            </button>
            <div
              v-if="expandedStage === row.stage"
              class="stage-extra"
            >
              <span>已作废 {{ formatCentsAsYuan(row.canceledAmountCents) }}</span>
              <span>已冲正 {{ formatCentsAsYuan(row.reversedAmountCents) }}</span>
              <span>已抵扣 {{ formatCentsAsYuan(row.offsetAmountCents) }}</span>
            </div>
          </article>
        </div>
      </template>
      <div
        v-else-if="!reportLoading"
        class="sub"
      >
        暂无数据
      </div>
    </el-card>

    <!-- 核销流水 -->
    <el-card shadow="never">
      <el-table
        v-if="!isMobile"
        v-loading="loading"
        :data="list"
        stripe
        row-key="settlementId"
        class="settlement-table"
      >
        <el-table-column
          prop="orderId"
          label="订单号"
          min-width="150"
          show-overflow-tooltip
        />
        <el-table-column
          label="阶段"
          width="80"
        >
          <template #default="{ row }">
            <el-tag
              :type="row.settleStage === 'prepay' ? 'warning' : 'success'"
              effect="plain"
            >
              {{ row.settleStage === 'prepay' ? '预付' : '尾款' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          label="金额"
          width="110"
          align="right"
        >
          <template #default="{ row }">
            {{ formatCentsAsYuan(row.amountCents) }}
          </template>
        </el-table-column>
        <el-table-column
          label="用户姓名"
          min-width="180"
        >
          <template #default="{ row }">
            <div>{{ row.payeeNameSnapshot || '-' }}</div>
            <div class="sub">
              {{ [row.payeePhoneSnapshot, row.payeeAccountSnapshot].filter(Boolean).join(' / ') || '-' }}
            </div>
          </template>
        </el-table-column>
        <el-table-column
          prop="productNameSnapshot"
          label="产品"
          min-width="160"
          show-overflow-tooltip
        />
        <el-table-column
          label="状态"
          width="90"
        >
          <template #default="{ row }">
            <el-tag
              :type="statusMeta(row.status).type"
              effect="light"
            >
              {{ statusMeta(row.status).label }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          prop="createdAt"
          label="生成时间"
          width="160"
        />
        <el-table-column
          label="打款信息"
          width="180"
        >
          <template #default="{ row }">
            <template v-if="row.paidAt">
              <div>{{ formatTime(row.paidAt) }}</div>
              <div class="sub">
                {{ row.paidByName || '-' }}
              </div>
            </template>
            <span
              v-else
              class="sub"
            >-</span>
          </template>
        </el-table-column>
        <el-table-column
          label="凭证"
          width="70"
          align="center"
        >
          <template #default="{ row }">
            <span v-if="row.voucherCount">{{ row.voucherCount }}</span>
            <span
              v-else
              class="sub"
            >-</span>
          </template>
        </el-table-column>
        <el-table-column
          label="操作"
          width="320"
          fixed="right"
        >
          <template #default="{ row }">
            <el-button
              link
              type="primary"
              @click="openDetail(row)"
            >
              详情
            </el-button>
            <el-button
              v-if="row.status === 'pending'"
              link
              type="success"
              @click="openPay(row)"
            >
              标记已打款
            </el-button>
            <el-button
              v-if="row.status === 'pending'"
              link
              type="warning"
              @click="openOffset(row)"
            >
              人工抵扣
            </el-button>
            <el-button
              v-if="row.status === 'paid' || (row.settleStage === 'tail' && row.status === 'pending')"
              link
              type="danger"
              @click="openReverse(row)"
            >
              {{ row.status === 'pending' ? '退款作废' : '退款冲正' }}
            </el-button>
            <el-button
              v-if="row.settleStage === 'prepay' && row.status === 'pending'"
              link
              type="danger"
              @click="handleCancelPrepay(row)"
            >
              作废
            </el-button>
            <el-button
              v-if="row.settleStage === 'prepay' && row.status === 'canceled'"
              link
              type="warning"
              @click="handleRestorePrepay(row)"
            >
              恢复
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <div
        v-else
        v-loading="loading"
        class="mobile-card-list"
      >
        <article
          v-for="row in list"
          :key="row.settlementId"
          class="settlement-card"
        >
          <div class="card-top">
            <span class="card-order">{{ row.orderId }}</span>
            <el-tag
              :type="statusMeta(row.status).type"
              effect="light"
              size="small"
            >
              {{ statusMeta(row.status).label }}
            </el-tag>
          </div>
          <div class="card-amount-row">
            <span class="card-amount">{{ formatCentsAsYuan(row.amountCents) }}</span>
            <el-tag
              :type="row.settleStage === 'prepay' ? 'warning' : 'success'"
              effect="plain"
              size="small"
            >
              {{ row.settleStage === 'prepay' ? '预付' : '尾款' }}
            </el-tag>
          </div>
          <div class="card-field">
            <span class="card-label">用户姓名</span>
            <span class="card-value">{{ row.payeeNameSnapshot || '-' }}</span>
          </div>
          <div class="card-field">
            <span class="card-label">联系方式</span>
            <span class="card-value">
              {{ [row.payeePhoneSnapshot, row.payeeAccountSnapshot].filter(Boolean).join(' / ') || '-' }}
            </span>
          </div>
          <div class="card-field">
            <span class="card-label">产品</span>
            <span class="card-value clamp-2">{{ row.productNameSnapshot || '-' }}</span>
          </div>
          <div class="card-meta">
            <span>生成 {{ formatTime(row.createdAt) }}</span>
            <span v-if="row.paidAt">
              打款 {{ formatTime(row.paidAt) }} · {{ row.paidByName || '-' }}
            </span>
            <span v-if="row.voucherCount">凭证 {{ row.voucherCount }} 张</span>
          </div>
          <div class="card-actions">
            <el-button @click="openDetail(row)">
              详情
            </el-button>
            <el-dropdown
              v-if="hasRowActions(row)"
              trigger="click"
              @command="(command) => handleCardCommand(command, row)"
            >
              <el-button>更多</el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item
                    v-if="row.status === 'pending'"
                    command="pay"
                  >
                    标记已打款
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="row.status === 'pending'"
                    command="offset"
                  >
                    人工抵扣
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="row.status === 'paid' || (row.settleStage === 'tail' && row.status === 'pending')"
                    command="reverse"
                  >
                    {{ row.status === 'pending' ? '退款作废' : '退款冲正' }}
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="row.settleStage === 'prepay' && row.status === 'pending'"
                    command="cancel"
                  >
                    作废
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="row.settleStage === 'prepay' && row.status === 'canceled'"
                    command="restore"
                  >
                    恢复
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </article>
        <el-empty
          v-if="!loading && !list.length"
          description="暂无核销流水"
        />
      </div>

      <div class="pagination-row">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :page-sizes="[20, 50, 100]"
          :total="pagination.total"
          :layout="isMobile ? 'total, prev, pager, next' : 'total, sizes, prev, pager, next'"
          @current-change="fetchData"
          @size-change="handleSizeChange"
        />
      </div>
    </el-card>

    <!-- 预付款应退款：审核驳回自动生成，登记退款后核销 -->
    <el-card
      shadow="never"
      class="refund-card"
    >
      <template #header>
        <div class="refund-header">
          <span>预付款应退款</span>
          <span class="sub">审核驳回时自动生成；登记退款单号后完成核销</span>
        </div>
      </template>
      <div class="refund-filters">
        <el-select
          v-model="refundFilters.status"
          placeholder="全部状态"
          clearable
          style="width: 140px"
        >
          <el-option
            label="待退款"
            value="pending"
          />
          <el-option
            label="已退款"
            value="refunded"
          />
        </el-select>
        <el-input
          v-model="refundFilters.keyword"
          placeholder="订单号 / 用户姓名 / 手机号 / 产品"
          clearable
          style="width: 260px"
          @keyup.enter="handleRefundSearch"
        />
        <el-button
          type="primary"
          @click="handleRefundSearch"
        >
          查询
        </el-button>
      </div>

      <el-table
        v-if="!isMobile"
        v-loading="refundLoading"
        :data="refunds"
        stripe
        row-key="id"
      >
        <el-table-column
          prop="orderId"
          label="订单号"
          min-width="150"
          show-overflow-tooltip
        />
        <el-table-column
          label="用户姓名"
          min-width="170"
        >
          <template #default="{ row }">
            <div>{{ row.payeeName || '-' }}</div>
            <div class="sub">
              {{ [row.payeePhone, row.payeeAccount].filter(Boolean).join(' / ') || '-' }}
            </div>
          </template>
        </el-table-column>
        <el-table-column
          prop="productName"
          label="产品"
          min-width="150"
          show-overflow-tooltip
        />
        <el-table-column
          label="应退金额"
          width="110"
          align="right"
        >
          <template #default="{ row }">
            {{ formatCentsAsYuan(row.amountCents) }}
          </template>
        </el-table-column>
        <el-table-column
          prop="reason"
          label="驳回原因"
          min-width="180"
          show-overflow-tooltip
        />
        <el-table-column
          label="状态"
          width="90"
        >
          <template #default="{ row }">
            <el-tag
              :type="row.status === 'refunded' ? 'success' : 'warning'"
              effect="light"
            >
              {{ row.status === 'refunded' ? '已退款' : '待退款' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          prop="createdAt"
          label="生成时间"
          width="160"
        />
        <el-table-column
          label="退款信息"
          width="180"
        >
          <template #default="{ row }">
            <template v-if="row.refundNo">
              <div>{{ row.refundNo }}</div>
              <div class="sub">
                {{ formatTime(row.handledAt) }} {{ row.handledBy || '' }}
              </div>
            </template>
            <span
              v-else
              class="sub"
            >-</span>
          </template>
        </el-table-column>
        <el-table-column
          label="操作"
          width="110"
          fixed="right"
        >
          <template #default="{ row }">
            <el-button
              v-if="row.status === 'pending'"
              link
              type="primary"
              @click="openRefund(row)"
            >
              登记退款
            </el-button>
            <span
              v-else
              class="sub"
            >已核销</span>
          </template>
        </el-table-column>
      </el-table>

      <div
        v-else
        v-loading="refundLoading"
        class="mobile-card-list"
      >
        <article
          v-for="row in refunds"
          :key="row.id"
          class="settlement-card"
        >
          <div class="card-top">
            <span class="card-order">{{ row.orderId }}</span>
            <el-tag
              :type="row.status === 'refunded' ? 'success' : 'warning'"
              effect="light"
              size="small"
            >
              {{ row.status === 'refunded' ? '已退款' : '待退款' }}
            </el-tag>
          </div>
          <div class="card-amount-row">
            <span class="card-amount">{{ formatCentsAsYuan(row.amountCents) }}</span>
            <span class="sub">应退</span>
          </div>
          <div class="card-field">
            <span class="card-label">用户姓名</span>
            <span class="card-value">{{ row.payeeName || '-' }}</span>
          </div>
          <div class="card-field">
            <span class="card-label">联系方式</span>
            <span class="card-value">
              {{ [row.payeePhone, row.payeeAccount].filter(Boolean).join(' / ') || '-' }}
            </span>
          </div>
          <div class="card-field">
            <span class="card-label">产品</span>
            <span class="card-value clamp-2">{{ row.productName || '-' }}</span>
          </div>
          <div class="card-field">
            <span class="card-label">驳回原因</span>
            <span class="card-value clamp-2">{{ row.reason || '-' }}</span>
          </div>
          <div class="card-meta">
            <span>生成 {{ formatTime(row.createdAt) }}</span>
            <span v-if="row.refundNo">
              退款 {{ row.refundNo }} · {{ formatTime(row.handledAt) }} {{ row.handledBy || '' }}
            </span>
          </div>
          <div class="card-actions">
            <el-button
              v-if="row.status === 'pending'"
              type="primary"
              @click="openRefund(row)"
            >
              登记退款
            </el-button>
            <span
              v-else
              class="sub"
            >已核销</span>
          </div>
        </article>
        <el-empty
          v-if="!refundLoading && !refunds.length"
          description="暂无待退款任务"
        />
      </div>

      <div class="pagination-row">
        <el-pagination
          v-model:current-page="refundPagination.page"
          v-model:page-size="refundPagination.pageSize"
          :page-sizes="[20, 50, 100]"
          :total="refundPagination.total"
          :layout="isMobile ? 'total, prev, pager, next' : 'total, sizes, prev, pager, next'"
          @current-change="fetchRefunds"
          @size-change="handleRefundSizeChange"
        />
      </div>
    </el-card>

    <!-- 登记预付款退款 -->
    <el-dialog
      v-model="refundVisible"
      title="登记预付款退款"
      width="480px"
      class="mobile-fullscreen-dialog"
    >
      <el-descriptions
        v-if="currentRefund"
        :column="1"
        border
        size="small"
      >
        <el-descriptions-item label="订单号">
          {{ currentRefund.orderId }}
        </el-descriptions-item>
        <el-descriptions-item label="用户姓名">
          {{ currentRefund.payeeName || '-' }}
          {{ currentRefund.payeePhone || '' }}
        </el-descriptions-item>
        <el-descriptions-item label="应退金额">
          {{ formatCentsAsYuan(currentRefund.amountCents) }}
        </el-descriptions-item>
        <el-descriptions-item label="驳回原因">
          {{ currentRefund.reason || '-' }}
        </el-descriptions-item>
      </el-descriptions>
      <el-form
        label-width="90px"
        class="refund-form"
      >
        <el-form-item
          label="退款单号"
          required
        >
          <el-input
            v-model="refundForm.refundNo"
            placeholder="外部退款流水号"
          />
        </el-form-item>
        <el-form-item
          label="退款时间"
          required
        >
          <el-date-picker
            v-model="refundForm.refundedAt"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="选择日期"
            style="width: 100%"
          />
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="refundForm.remark"
            type="textarea"
            :rows="2"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="refundVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="refunding"
          @click="submitRefund"
        >
          确认登记
        </el-button>
      </template>
    </el-dialog>

    <!-- 标记已打款 -->
    <el-dialog
      v-model="payVisible"
      title="标记已打款"
      width="480px"
      class="mobile-fullscreen-dialog"
    >
      <el-descriptions
        v-if="currentRow"
        :column="1"
        border
        size="small"
      >
        <el-descriptions-item label="订单号">
          {{ currentRow.orderId }}
        </el-descriptions-item>
        <el-descriptions-item label="阶段">
          {{ currentRow.settleStage === 'prepay' ? '预付' : '尾款' }}
        </el-descriptions-item>
        <el-descriptions-item label="金额">
          {{ formatCentsAsYuan(currentRow.amountCents) }}
        </el-descriptions-item>
        <el-descriptions-item label="用户姓名">
          {{ currentRow.payeeNameSnapshot || '-' }}
          {{ currentRow.payeePhoneSnapshot }}
        </el-descriptions-item>
        <el-descriptions-item label="收款账号">
          {{ currentRow.payeeAccountSnapshot || '-' }}
        </el-descriptions-item>
      </el-descriptions>

      <el-form
        label-width="72px"
        class="pay-form"
      >
        <el-form-item label="备注">
          <el-input
            v-model="payForm.remark"
            type="textarea"
            :rows="2"
            maxlength="200"
            show-word-limit
            placeholder="可选，如打款流水号、打款渠道"
          />
        </el-form-item>
        <el-form-item label="凭证">
          <div class="voucher-row">
            <el-button
              :loading="uploading"
              @click="pickVoucher"
            >
              {{ payForm.voucherId ? '重新上传' : '上传凭证' }}
            </el-button>
            <span class="sub">
              {{ voucherName || '可选，支持 JPG / PNG / WEBP / PDF，10MB 以内' }}
            </span>
            <input
              ref="fileInputRef"
              type="file"
              :accept="VOUCHER_UPLOAD.accept"
              class="hidden-input"
              @change="handleVoucherChange"
            >
          </div>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="payVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="paying"
          @click="submitPay"
        >
          确认已打款
        </el-button>
      </template>
    </el-dialog>

    <!-- 人工退款：已打款整额冲正，待打款尾款直接作废 -->
    <el-dialog
      v-model="reverseVisible"
      :title="isPendingTailRefund ? '人工退款并作废尾款' : '人工退款冲正'"
      width="520px"
      class="mobile-fullscreen-dialog"
    >
      <el-descriptions
        v-if="currentRow"
        :column="1"
        border
        size="small"
      >
        <el-descriptions-item label="订单号">
          {{ currentRow.orderId }}
        </el-descriptions-item>
        <el-descriptions-item label="佣金流水">
          {{ currentRow.settlementId }}
        </el-descriptions-item>
        <el-descriptions-item :label="isPendingTailRefund ? '作废尾款' : '整额冲正'">
          {{ formatCentsAsYuan(currentRow.amountCents) }}
        </el-descriptions-item>
      </el-descriptions>
      <el-alert
        :title="isPendingTailRefund
          ? '退款金额填写实际退给客户的金额；待打款尾款将整笔作废，不生成冲正流水，订单状态不回滚。'
          : '退款金额填写实际退给客户的金额；佣金按上述流水金额整额冲正，订单状态不回滚。'"
        type="warning"
        :closable="false"
        class="action-tip"
      />
      <el-form label-width="90px">
        <el-form-item
          label="退款单号"
          required
        >
          <el-input
            v-model="reverseForm.refundNo"
            maxlength="100"
            placeholder="外部退款单号，不可重复"
          />
        </el-form-item>
        <el-form-item
          label="退款金额"
          required
        >
          <el-input
            v-model="reverseForm.amount"
            placeholder="单位：元，最多两位小数"
          >
            <template #prepend>
              ¥
            </template>
          </el-input>
        </el-form-item>
        <el-form-item
          label="退款时间"
          required
        >
          <el-date-picker
            v-model="reverseForm.refundedAt"
            type="datetime"
            value-format="YYYY-MM-DD HH:mm:ss"
            placeholder="选择实际退款时间"
            class="full-width"
          />
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="reverseForm.remark"
            type="textarea"
            :rows="2"
            maxlength="200"
            show-word-limit
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="reverseVisible = false">
          取消
        </el-button>
        <el-button
          type="danger"
          :loading="reversing"
          @click="submitReverse"
        >
          {{ isPendingTailRefund ? '确认退款并作废' : '确认退款冲正' }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 人工抵扣 -->
    <el-dialog
      v-model="offsetVisible"
      title="人工抵扣"
      width="520px"
      class="mobile-fullscreen-dialog"
    >
      <el-descriptions
        v-if="currentRow"
        :column="1"
        border
        size="small"
      >
        <el-descriptions-item label="当前订单">
          {{ currentRow.orderId }}
        </el-descriptions-item>
        <el-descriptions-item label="整额抵扣">
          {{ formatCentsAsYuan(currentRow.amountCents) }}
        </el-descriptions-item>
        <el-descriptions-item label="用户姓名">
          {{ currentRow.payeeNameSnapshot || '-' }} {{ currentRow.payeePhoneSnapshot }}
        </el-descriptions-item>
      </el-descriptions>
      <el-alert
        title="欠款订单必须与当前用户姓名对应的手机号一致，且已登记退款；抵扣后当前流水不能再打款。"
        type="warning"
        :closable="false"
        class="action-tip"
      />
      <el-form label-width="90px">
        <el-form-item
          label="欠款订单号"
          required
        >
          <el-input
            v-model="offsetForm.offsetOrderId"
            maxlength="100"
            placeholder="产生退款欠款的历史订单"
          />
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="offsetForm.remark"
            type="textarea"
            :rows="2"
            maxlength="200"
            show-word-limit
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="offsetVisible = false">
          取消
        </el-button>
        <el-button
          type="warning"
          :loading="offsetting"
          @click="submitOffset"
        >
          确认人工抵扣
        </el-button>
      </template>
    </el-dialog>

    <!-- 核销详情 -->
    <el-drawer
      v-model="detailVisible"
      title="核销详情"
      :size="isMobile ? '100%' : '520px'"
    >
      <div
        v-loading="detailLoading"
        class="detail-body"
      >
        <template v-if="detail">
          <el-descriptions
            title="结算单"
            :column="1"
            border
            size="small"
          >
            <el-descriptions-item label="结算单号">
              {{ detail.settlementId }}
            </el-descriptions-item>
            <el-descriptions-item label="订单号">
              {{ detail.orderId }}
            </el-descriptions-item>
            <el-descriptions-item label="阶段">
              {{ detail.settleStage === 'prepay' ? '预付' : '尾款' }}
            </el-descriptions-item>
            <el-descriptions-item label="金额">
              {{ formatCentsAsYuan(detail.amountCents) }}
            </el-descriptions-item>
            <el-descriptions-item label="状态">
              <el-tag
                :type="statusMeta(detail.status).type"
                effect="light"
              >
                {{ statusMeta(detail.status).label }}
              </el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="生成时间">
              {{ formatTime(detail.createdAt) }}
            </el-descriptions-item>
            <el-descriptions-item label="打款时间">
              {{ formatTime(detail.paidAt) || '-' }}
              <span
                v-if="detail.paidByName"
                class="sub"
              >（{{ detail.paidByName }}）</span>
            </el-descriptions-item>
            <el-descriptions-item label="幂等键">
              {{ detail.idempotencyKey }}
            </el-descriptions-item>
          </el-descriptions>

          <el-descriptions
            title="订单"
            :column="1"
            border
            size="small"
            class="detail-section"
          >
            <el-descriptions-item label="订单状态">
              {{ detail.order?.status || '-' }}
            </el-descriptions-item>
            <el-descriptions-item label="确认完成">
              {{ detail.order?.completedAt || '未确认' }}
            </el-descriptions-item>
            <el-descriptions-item label="产品">
              {{ [detail.order?.productName, detail.order?.optionLabel].filter(Boolean).join(' / ') || '-' }}
            </el-descriptions-item>
            <el-descriptions-item label="团队">
              {{ detail.order?.teamName || '-' }}
            </el-descriptions-item>
            <el-descriptions-item label="下单人">
              {{ detail.order?.userName || '-' }} {{ detail.order?.userPhone || '' }}
            </el-descriptions-item>
          </el-descriptions>

          <el-descriptions
            v-if="detail.snapshot"
            title="佣金快照"
            :column="1"
            border
            size="small"
            class="detail-section"
          >
            <el-descriptions-item label="产品价格">
              {{ formatCentsAsYuan(detail.snapshot.productPriceCents) }}
            </el-descriptions-item>
            <el-descriptions-item label="预付比例">
              {{ detail.snapshot.prepayRatio === null ? '未配置' : `${detail.snapshot.prepayRatio}%` }}
            </el-descriptions-item>
            <el-descriptions-item label="预付金额">
              {{ formatCentsAsYuan(detail.snapshot.prepayAmountCents) }}
            </el-descriptions-item>
            <el-descriptions-item label="尾款金额">
              {{ formatCentsAsYuan(detail.snapshot.tailAmountCents) }}
            </el-descriptions-item>
          </el-descriptions>

          <div class="section-title">
            冲正 / 抵扣流水
          </div>
          <div
            v-if="detail.reversals.length"
            class="record-list"
          >
            <div
              v-for="reversal in detail.reversals"
              :key="reversal.settlementId"
              class="record-item"
            >
              <div>{{ formatCentsAsYuan(reversal.amountCents) }}</div>
              <div class="sub">
                {{ formatTime(reversal.createdAt) }} · {{ reversal.settlementId }}
              </div>
              <div
                v-if="reversal.offsetOrderId"
                class="sub"
              >
                欠款订单：{{ reversal.offsetOrderId }}
              </div>
              <div class="sub">
                幂等键：{{ reversal.idempotencyKey }}
              </div>
            </div>
          </div>
          <div
            v-else
            class="sub"
          >
            暂无冲正或抵扣流水
          </div>

          <div class="section-title">
            退款记录
          </div>
          <div
            v-if="detail.refunds.length"
            class="record-list"
          >
            <div
              v-for="refund in detail.refunds"
              :key="refund.id"
              class="record-item"
            >
              <div>{{ refund.refundNo }} · {{ formatCentsAsYuan(refund.amountCents) }}</div>
              <div class="sub">
                退款时间：{{ formatTime(refund.refundedAt) }}
              </div>
              <div
                v-if="refund.remark"
                class="sub"
              >
                {{ refund.remark }}
              </div>
            </div>
          </div>
          <div
            v-else
            class="sub"
          >
            暂无退款记录
          </div>

          <div class="section-title">
            动作轨迹
          </div>
          <el-timeline v-if="detail.operations.length">
            <el-timeline-item
              v-for="operation in detail.operations"
              :key="operation.id"
              :timestamp="formatTime(operation.createdAt)"
              placement="top"
            >
              <div class="operation-head">
                <el-tag
                  size="small"
                  effect="plain"
                >
                  {{ actionLabel(operation.action, detail.settleStage) }}
                </el-tag>
                <span class="sub">
                  {{ operation.operatorName || '-' }}
                  <template v-if="operation.operatorRole">（{{ operation.operatorRole }}）</template>
                </span>
              </div>
              <div
                v-if="operation.remark"
                class="sub"
              >
                {{ operation.remark }}
              </div>
              <div
                v-if="operation.ip"
                class="sub"
              >
                IP：{{ operation.ip }}
              </div>
            </el-timeline-item>
          </el-timeline>
          <div
            v-else
            class="sub"
          >
            暂无动作
          </div>

          <div class="section-title">
            凭证
          </div>
          <div
            v-if="detail.vouchers.length"
            class="voucher-list"
          >
            <div
              v-for="voucher in detail.vouchers"
              :key="voucher.id"
              class="voucher-item"
            >
              <div>
                <div>{{ voucher.fileName || '凭证' }}</div>
                <div class="sub">
                  {{ formatTime(voucher.uploadedAt) }} · {{ formatSize(voucher.size) }}
                </div>
              </div>
              <el-button
                link
                type="primary"
                @click="handleDownload(voucher)"
              >
                下载
              </el-button>
            </div>
          </div>
          <div
            v-else
            class="sub"
          >
            暂无凭证
          </div>
        </template>
      </div>
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import MobileFilterDrawer from '../../components/MobileFilterDrawer.vue'
import MobileDateRangeField from '../../components/MobileDateRangeField.vue'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import type {
  CommissionSettlementDetail,
  CommissionSettlementListItem,
  CommissionSettlementReport,
  CommissionSettlementVoucherView,
  PrepayRefundTask,
} from '@promo/shared/types'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatCentsAsYuan } from '@promo/shared/utils/money'
import { formatTime as formatBeijingTime } from '@promo/shared/utils/helpers'
import { VOUCHER_UPLOAD } from '@promo/shared/utils/constants'
import {
  cancelPrepay,
  downloadCommissionVoucher,
  fetchPrepayRefunds,
  fetchSettlementDetail,
  fetchSettlementReport,
  fetchSettlements,
  markSettlementPaid,
  offsetSettlement,
  registerPrepayRefund,
  reverseSettlement,
  restorePrepay,
  saveBlob,
  uploadSettlementVoucher,
} from './api'

const ACCEPTED_VOUCHER_TYPES: readonly string[] = VOUCHER_UPLOAD.mimeTypes
const MAX_VOUCHER_SIZE = VOUCHER_UPLOAD.maxSize

const STATUS_MAP: Record<string, { label: string; type: 'warning' | 'success' | 'info' | 'danger' }> = {
  pending: { label: '待打款', type: 'warning' },
  paid: { label: '已打款', type: 'success' },
  canceled: { label: '已作废', type: 'info' },
  reversed: { label: '已冲正', type: 'danger' },
  offset: { label: '已抵扣', type: 'info' },
}

const ACTION_MAP: Record<string, string> = {
  mark_paid: '标记已打款',
  cancel: '作废预付',
  restore: '恢复预付',
  reverse: '退款冲正',
  offset: '人工抵扣',
}

const filters = reactive({ stage: '', status: '', keyword: '' })
const dateRange = ref<[string, string] | null>(null)
// 移动端抽屉两个单日选择器与 dateRange 元组的双向映射；两端都清空时回到 null
const updateRangePart = (index: 0 | 1, value: string): void => {
  const start = index === 0 ? value : dateRange.value?.[0] || ''
  const end = index === 1 ? value : dateRange.value?.[1] || ''
  dateRange.value = start || end ? [start, end] : null
}
const drawerStartDate = computed<string>({
  get: () => dateRange.value?.[0] || '',
  set: (value) => updateRangePart(0, value),
})
const drawerEndDate = computed<string>({
  get: () => dateRange.value?.[1] || '',
  set: (value) => updateRangePart(1, value),
})
const { isMobile } = useIsMobile()
const filterDrawer = ref<InstanceType<typeof MobileFilterDrawer> | null>(null)
const statsExpanded = ref(false)
const expandedStage = ref('')
const list = ref<CommissionSettlementListItem[]>([])
const loading = ref(false)
const pagination = reactive({ page: 1, pageSize: 20, total: 0 })
const report = ref<CommissionSettlementReport | null>(null)
const reportLoading = ref(false)

const currentRow = ref<CommissionSettlementListItem | null>(null)
const payVisible = ref(false)
const paying = ref(false)
const payForm = reactive({ remark: '', voucherId: '' })
const voucherName = ref('')
const uploading = ref(false)
const fileInputRef = ref<HTMLInputElement | null>(null)

const reverseVisible = ref(false)
const reversing = ref(false)
const reverseForm = reactive({ refundNo: '', amount: '', refundedAt: '', remark: '' })
const isPendingTailRefund = computed(
  () => currentRow.value?.settleStage === 'tail' && currentRow.value?.status === 'pending'
)
const offsetVisible = ref(false)
const offsetting = ref(false)
const offsetForm = reactive({ offsetOrderId: '', remark: '' })

const detailVisible = ref(false)
const detailLoading = ref(false)
const detail = ref<CommissionSettlementDetail | null>(null)

// 预付款应退款（审核驳回自动生成）
const refunds = ref<PrepayRefundTask[]>([])
const refundLoading = ref(false)
const refundFilters = reactive({ status: '', keyword: '' })
const refundPagination = reactive({ page: 1, pageSize: 20, total: 0 })
const refundVisible = ref(false)
const refunding = ref(false)
const currentRefund = ref<PrepayRefundTask | null>(null)
const refundForm = reactive({ refundNo: '', refundedAt: '', remark: '' })

/** 时间展示统一走共享格式化：接口已返回 ISO 瞬时，固定按北京时间展示 */
const formatTime = (value?: string): string => formatBeijingTime(value, '—')

const filterChips = computed(() => {
  const chips: string[] = []
  if (filters.stage) chips.push(filters.stage === 'prepay' ? '阶段：预付' : '阶段：尾款')
  if (filters.status) chips.push(`状态：${statusMeta(filters.status).label}`)
  if (filters.keyword.trim()) chips.push(`关键词：${filters.keyword.trim()}`)
  if (dateRange.value) chips.push(`${dateRange.value[0]} 至 ${dateRange.value[1]}`)
  return chips
})
const activeFilterCount = computed(() => filterChips.value.length)

function openFilterDrawer(): void {
  filterDrawer.value?.open()
}

async function refreshAll(): Promise<void> {
  await Promise.all([fetchData(), fetchRefunds()])
}

// 移动端下拉刷新：与移动端「筛选」抽屉互补，回调复用 refreshAll（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(refreshAll, pageRef)

function toggleStage(stage: string): void {
  expandedStage.value = expandedStage.value === stage ? '' : stage
}

/** 卡片「更多」菜单：按状态给出可执行动作，避免 5 个按钮挤在一行 */
function hasRowActions(row: CommissionSettlementListItem): boolean {
  return (
    row.status === 'pending' ||
    row.status === 'paid' ||
    (row.settleStage === 'prepay' && row.status === 'canceled')
  )
}

function handleCardCommand(command: string, row: CommissionSettlementListItem): void {
  if (command === 'pay') openPay(row)
  else if (command === 'offset') openOffset(row)
  else if (command === 'reverse') openReverse(row)
  else if (command === 'cancel') handleCancelPrepay(row)
  else if (command === 'restore') handleRestorePrepay(row)
}

function currentDateTime(): string {
  const date = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function parseAmountToCents(value: string): number | null {
  const text = value.trim()
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null
  const cents = Math.round(Number(text) * 100)
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null
}

function statusMeta(status: string): { label: string; type: 'warning' | 'success' | 'info' | 'danger' } {
  return STATUS_MAP[status] || { label: status || '-', type: 'info' }
}

function actionLabel(action: string, stage?: string): string {
  if (action === 'cancel' && stage === 'tail') return '退款作废尾款'
  return ACTION_MAP[action] || action
}

function formatSize(size: number): string {
  if (!size) return '0 B'
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

async function fetchList(): Promise<void> {
  loading.value = true
  try {
    const result = await fetchSettlements({
      stage: filters.stage || undefined,
      status: filters.status || undefined,
      keyword: filters.keyword.trim() || undefined,
      startDate: dateRange.value?.[0],
      endDate: dateRange.value?.[1],
      page: pagination.page,
      pageSize: pagination.pageSize,
    })
    list.value = result.list || []
    pagination.total = result.total || 0
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '获取核销列表失败'))
  } finally {
    loading.value = false
  }
}

/** 报表与列表共用阶段/关键词/日期条件，状态筛选不参与报表口径 */
async function fetchReport(): Promise<void> {
  reportLoading.value = true
  try {
    report.value = await fetchSettlementReport({
      stage: filters.stage || undefined,
      keyword: filters.keyword.trim() || undefined,
      startDate: dateRange.value?.[0],
      endDate: dateRange.value?.[1],
    })
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '获取结算报表失败'))
  } finally {
    reportLoading.value = false
  }
}

async function fetchData(): Promise<void> {
  await Promise.all([fetchList(), fetchReport()])
}

function handleSearch(): void {
  pagination.page = 1
  fetchData()
}

function handleReset(): void {
  filters.stage = ''
  filters.status = ''
  filters.keyword = ''
  dateRange.value = null
  pagination.page = 1
  fetchData()
}

function handleSizeChange(): void {
  pagination.page = 1
  fetchData()
}

async function fetchRefunds(): Promise<void> {
  refundLoading.value = true
  try {
    const result = await fetchPrepayRefunds({
      status: refundFilters.status || undefined,
      keyword: refundFilters.keyword.trim() || undefined,
      page: refundPagination.page,
      pageSize: refundPagination.pageSize,
    })
    refunds.value = result.list || []
    refundPagination.total = result.total || 0
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '获取预付款退款列表失败'))
  } finally {
    refundLoading.value = false
  }
}

function handleRefundSearch(): void {
  refundPagination.page = 1
  fetchRefunds()
}

function handleRefundSizeChange(): void {
  refundPagination.page = 1
  fetchRefunds()
}

function openRefund(row: PrepayRefundTask): void {
  currentRefund.value = row
  refundForm.refundNo = ''
  refundForm.refundedAt = ''
  refundForm.remark = ''
  refundVisible.value = true
}

async function submitRefund(): Promise<void> {
  if (!currentRefund.value || refunding.value) return
  if (!refundForm.refundNo.trim()) {
    ElMessage.warning('请填写退款单号')
    return
  }
  if (!refundForm.refundedAt) {
    ElMessage.warning('请选择退款时间')
    return
  }
  refunding.value = true
  try {
    await registerPrepayRefund(currentRefund.value.id, {
      refundNo: refundForm.refundNo.trim(),
      refundedAt: refundForm.refundedAt,
      remark: refundForm.remark.trim() || undefined,
    })
    ElMessage.success('退款已登记')
    refundVisible.value = false
    await fetchRefunds()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '登记退款失败'))
  } finally {
    refunding.value = false
  }
}

function openPay(row: CommissionSettlementListItem): void {
  currentRow.value = row
  payForm.remark = ''
  payForm.voucherId = ''
  voucherName.value = ''
  payVisible.value = true
}

function pickVoucher(): void {
  if (uploading.value) return
  fileInputRef.value?.click()
}

async function handleVoucherChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !currentRow.value) return
  if (!ACCEPTED_VOUCHER_TYPES.includes(file.type)) {
    ElMessage.warning('仅支持 JPG / PNG / WEBP / PDF 格式')
    return
  }
  if (file.size > MAX_VOUCHER_SIZE) {
    ElMessage.warning(`凭证文件不能超过 ${MAX_VOUCHER_SIZE / 1024 / 1024}MB`)
    return
  }

  uploading.value = true
  try {
    const voucher = await uploadSettlementVoucher(currentRow.value.settlementId, file)
    payForm.voucherId = voucher.id
    voucherName.value = voucher.fileName
    ElMessage.success('凭证上传成功')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '凭证上传失败'))
  } finally {
    uploading.value = false
  }
}

async function submitPay(): Promise<void> {
  if (!currentRow.value || paying.value) return
  paying.value = true
  try {
    const result = await markSettlementPaid(currentRow.value.settlementId, {
      remark: payForm.remark.trim() || undefined,
      voucherId: payForm.voucherId || undefined,
    })
    ElMessage.success(result.settled ? '已标记打款，订单已结算' : '已标记为已打款')
    payVisible.value = false
    await fetchData()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '标记打款失败'))
  } finally {
    paying.value = false
  }
}

function openReverse(row: CommissionSettlementListItem): void {
  currentRow.value = row
  reverseForm.refundNo = ''
  reverseForm.amount = ''
  reverseForm.refundedAt = currentDateTime()
  reverseForm.remark = ''
  reverseVisible.value = true
}

async function submitReverse(): Promise<void> {
  if (!currentRow.value || reversing.value) return
  const refundNo = reverseForm.refundNo.trim()
  const amountCents = parseAmountToCents(reverseForm.amount)
  if (!refundNo) {
    ElMessage.warning('请输入退款单号')
    return
  }
  if (!amountCents) {
    ElMessage.warning('请输入正确的退款金额，最多保留两位小数')
    return
  }
  if (!reverseForm.refundedAt) {
    ElMessage.warning('请选择退款时间')
    return
  }

  reversing.value = true
  try {
    const result = await reverseSettlement(currentRow.value.settlementId, {
      refundNo,
      amountCents,
      refundedAt: reverseForm.refundedAt,
      remark: reverseForm.remark.trim() || undefined,
    })
    ElMessage.success(
      result.status === 'canceled' ? '退款已登记，待打款尾款已作废' : '退款已登记，佣金已冲正'
    )
    reverseVisible.value = false
    await fetchData()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '人工退款失败'))
  } finally {
    reversing.value = false
  }
}

function openOffset(row: CommissionSettlementListItem): void {
  currentRow.value = row
  offsetForm.offsetOrderId = ''
  offsetForm.remark = ''
  offsetVisible.value = true
}

async function submitOffset(): Promise<void> {
  if (!currentRow.value || offsetting.value) return
  const offsetOrderId = offsetForm.offsetOrderId.trim()
  if (!offsetOrderId) {
    ElMessage.warning('请输入欠款订单号')
    return
  }

  offsetting.value = true
  try {
    await offsetSettlement(currentRow.value.settlementId, {
      offsetOrderId,
      remark: offsetForm.remark.trim() || undefined,
    })
    ElMessage.success('佣金已完成人工抵扣')
    offsetVisible.value = false
    await fetchData()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '人工抵扣失败'))
  } finally {
    offsetting.value = false
  }
}

async function handleCancelPrepay(row: CommissionSettlementListItem): Promise<void> {
  try {
    const { value } = await ElMessageBox.prompt(
      '作废后该笔预付不再参与结算，订单确认完成前可恢复。',
      '作废预付',
      {
        confirmButtonText: '确认作废',
        cancelButtonText: '取消',
        inputPlaceholder: '作废原因（可选）',
        inputValidator: (input) => (input && input.length > 200 ? '最多 200 个字符' : true),
      }
    )
    const result = await cancelPrepay(row.settlementId, value || '')
    ElMessage.success(result.changed ? '预付已作废' : '预付已处于作废状态')
    await fetchData()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getErrorMessage(error, '作废预付失败'))
  }
}

async function handleRestorePrepay(row: CommissionSettlementListItem): Promise<void> {
  try {
    const { value } = await ElMessageBox.prompt(
      '恢复后该笔预付重新进入待打款状态。',
      '恢复预付',
      {
        confirmButtonText: '确认恢复',
        cancelButtonText: '取消',
        inputPlaceholder: '恢复原因（可选）',
        inputValidator: (input) => (input && input.length > 200 ? '最多 200 个字符' : true),
      }
    )
    const result = await restorePrepay(row.settlementId, value || '')
    ElMessage.success(result.changed ? '预付已恢复' : '预付已处于待打款状态')
    await fetchData()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getErrorMessage(error, '恢复预付失败'))
  }
}

async function openDetail(row: CommissionSettlementListItem): Promise<void> {
  detailVisible.value = true
  detailLoading.value = true
  detail.value = null
  try {
    detail.value = await fetchSettlementDetail(row.settlementId)
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '获取核销详情失败'))
  } finally {
    detailLoading.value = false
  }
}

async function handleDownload(voucher: CommissionSettlementVoucherView): Promise<void> {
  try {
    const blob = await downloadCommissionVoucher(voucher.id)
    saveBlob(blob, voucher.fileName || '凭证')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '下载凭证失败'))
  }
}

onMounted(() => {
  fetchData()
  fetchRefunds()
})
</script>

<style lang="scss" scoped>
.commission-settlement {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.filter-card {
  :deep(.el-card__body) {
    padding: 14px 16px;
  }
}

.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.filter-stage,
.filter-status {
  width: 120px;
}

.filter-keyword {
  width: 240px;
}

.sub {
  font-size: 12px;
  color: #909399;
}

.pagination-row {
  display: flex;
  justify-content: flex-end;
  margin-top: 14px;
}

.pay-form {
  margin-top: 16px;
}

.refund-header {
  display: flex;
  align-items: baseline;
  gap: 12px;
}

.refund-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 12px;
}

.refund-form {
  margin-top: 16px;
}

.action-tip {
  margin: 16px 0;
}

.full-width {
  width: 100%;
}

.voucher-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.hidden-input {
  display: none;
}

.detail-body {
  padding-bottom: 24px;
}

.detail-section {
  margin-top: 18px;
}

.section-title {
  margin: 20px 0 12px;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}

.operation-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.voucher-list,
.record-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.record-item {
  padding: 8px 10px;
  border: 1px solid #ebeef5;
  border-radius: 6px;
}

.voucher-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border: 1px solid #ebeef5;
  border-radius: 6px;
}

.report-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 10px;
}

.report-title {
  font-size: 15px;
  font-weight: 600;
  color: #303133;
}

.report-stats {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
  margin-bottom: 16px;
}

.stat-item {
  padding: 12px 14px;
  border: 1px solid #ebeef5;
  border-radius: 8px;
  background: #fafafa;
}

.stat-label {
  font-size: 12px;
  color: #909399;
}

.stat-value {
  margin-top: 6px;
  font-size: 18px;
  font-weight: 600;
  color: #303133;

  &.success {
    color: #67c23a;
  }

  &.warning {
    color: #e6a23c;
  }

  &.danger {
    color: #f56c6c;
  }

  &.muted {
    color: #909399;
  }
}

/* ---------- 移动端 ---------- */
.mobile-toolbar {
  display: flex;
  gap: 10px;
}

.mobile-filter-btn {
  flex: 1;
  min-height: 44px;
  margin-left: 0;
}

/* 移动端下拉刷新指示器（桌面端隐藏） */
.pull-refresh {
  display: none;
}

.filter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.mobile-filter-field {
  width: 100%;
}

.stats-toggle,
.stage-toggle {
  padding: 0;
  margin: -4px 0 14px;
  font-size: 12px;
  color: #409eff;
  background: none;
  border: none;
}

.stage-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.stage-card {
  padding: 12px;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}

.stage-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.stage-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
  margin-top: 10px;

  span {
    display: block;
    font-size: 11px;
    color: #909399;
  }

  strong {
    display: block;
    margin-top: 2px;
    overflow: hidden;
    font-size: 14px;
    color: #303133;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
}

.stage-extra {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  padding-top: 8px;
  margin-top: 8px;
  font-size: 12px;
  color: #606266;
  border-top: 1px dashed #ebeef5;
}

.mobile-card-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.settlement-card {
  padding: 12px;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}

.card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.card-order {
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  color: #303133;
  word-break: break-all;
}

.card-amount-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
}

.card-amount {
  font-size: 20px;
  font-weight: 600;
  color: #303133;
  font-variant-numeric: tabular-nums;
}

.card-field {
  display: flex;
  gap: 8px;
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.5;
}

.card-label {
  flex: 0 0 56px;
  color: #909399;
}

.card-value {
  flex: 1;
  min-width: 0;
  color: #606266;
  word-break: break-all;
}

.clamp-2 {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.card-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 8px;
  font-size: 11px;
  color: #909399;
}

.card-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;

  :deep(.el-button) {
    flex: 1;
    min-height: 44px;
    margin-left: 0;
  }

  :deep(.el-dropdown) {
    flex: 1;
  }
}

.card-actions .sub {
  align-self: center;
  flex: 1;
  text-align: center;
}

@media (max-width: 768px) {
  .pull-refresh {
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    transition: height 0.2s ease;
  }

  .filter-keyword,
  .filter-stage,
  .filter-status {
    width: 100%;
  }

  .report-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .stat-item {
    padding: 10px 12px;
  }

  .stat-value {
    font-size: 16px;
  }

  .refund-header {
    flex-direction: column;
    gap: 4px;
  }

  .refund-filters {
    :deep(.el-select),
    :deep(.el-input) {
      width: 100% !important;
    }
  }

  .pagination-row {
    justify-content: center;
    overflow-x: auto;
  }

  .voucher-item {
    flex-direction: column;
    align-items: flex-start;
  }
}
</style>
