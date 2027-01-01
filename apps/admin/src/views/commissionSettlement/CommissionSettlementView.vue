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
import MobileFilterDrawer from '../../components/MobileFilterDrawer.vue'
import MobileDateRangeField from '../../components/MobileDateRangeField.vue'
import { useCommissionSettlementView } from './composables/useCommissionSettlementView'

const {
  filters,
  dateRange,
  drawerStartDate,
  drawerEndDate,
  filterDrawer,
  statsExpanded,
  expandedStage,
  list,
  loading,
  pagination,
  report,
  reportLoading,
  currentRow,
  payVisible,
  paying,
  payForm,
  voucherName,
  uploading,
  fileInputRef,
  reverseVisible,
  reversing,
  reverseForm,
  isPendingTailRefund,
  offsetVisible,
  offsetting,
  offsetForm,
  detailVisible,
  detailLoading,
  detail,
  refunds,
  refundLoading,
  refundFilters,
  refundPagination,
  refundVisible,
  refunding,
  currentRefund,
  refundForm,
  formatTime,
  filterChips,
  activeFilterCount,
  openFilterDrawer,
  pageRef,
  toggleStage,
  hasRowActions,
  handleCardCommand,
  statusMeta,
  actionLabel,
  formatSize,
  fetchData,
  handleSearch,
  handleReset,
  handleSizeChange,
  fetchRefunds,
  handleRefundSearch,
  handleRefundSizeChange,
  openRefund,
  submitRefund,
  openPay,
  pickVoucher,
  handleVoucherChange,
  submitPay,
  openReverse,
  submitReverse,
  openOffset,
  submitOffset,
  handleCancelPrepay,
  handleRestorePrepay,
  openDetail,
  handleDownload,
  isMobile,
  offset,
  hintText,
  formatCentsAsYuan,
  VOUCHER_UPLOAD,
} = useCommissionSettlementView()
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
