<template>
  <div class="settlement-admin-detail">
    <div
      v-if="loading && !detail"
      v-loading="true"
      class="detail-loading"
    />

    <el-result
      v-else-if="loadError && !detail"
      icon="warning"
      :title="loadError"
    >
      <template #extra>
        <el-button
          type="primary"
          @click="fetchDetail"
        >
          重新加载
        </el-button>
      </template>
    </el-result>

    <template v-else-if="detail">
      <div class="detail-header">
        <div class="detail-title">
          <el-button
            text
            @click="goBack"
          >
            <el-icon><ArrowLeft /></el-icon>
            返回
          </el-button>
          <div>
            <h3>{{ batch.batchNo }}</h3>
            <p>{{ batch.managerNameSnapshot || '-' }} · 创建于 {{ formatLedgerTime(batch.createdAt) || '-' }}</p>
          </div>
          <el-tag :type="batchStatusTag(batch.status)">
            {{ batchStatusText(batch.status) }}
          </el-tag>
        </div>
        <div class="detail-actions">
          <el-button
            :loading="exporting"
            @click="handleExport"
          >
            导出对账单
          </el-button>
          <el-button
            v-if="canRegisterFunding(batch.status)"
            @click="fundingVisible = true"
          >
            代录付款
          </el-button>
          <template v-if="batch.status === 'funded_pending_review'">
            <el-button
              type="danger"
              plain
              @click="handleReview('reject')"
            >
              驳回付款
            </el-button>
            <el-button
              type="success"
              @click="handleReview('approve')"
            >
              复核通过
            </el-button>
          </template>
        </div>
      </div>

      <el-alert
        v-if="batch.status === 'funded_pending_review'"
        type="warning"
        :closable="false"
        show-icon
        title="经理已登记付款，请核对到账金额与凭证后复核；驳回需填写原因。"
      />
      <el-alert
        v-else-if="batch.status === 'pending_funding' && batch.fundingReviewRemark"
        type="warning"
        :closable="false"
        show-icon
        :title="`上次复核被驳回：${batch.fundingReviewRemark}`"
      />
      <el-alert
        v-else-if="batch.status === 'canceled'"
        type="info"
        :closable="false"
        show-icon
        :title="`批次已取消${batch.cancelReason ? `；原因：${batch.cancelReason}` : ''}`"
      />

      <section class="detail-card">
        <div class="summary-grid">
          <div class="summary-item">
            <span class="summary-label">应付总额</span>
            <strong class="summary-value">{{ formatCentsWithSymbol(batch.totalPayableCents) }}</strong>
          </div>
          <div class="summary-item">
            <span class="summary-label">到账金额</span>
            <strong class="summary-value">
              {{ batch.fundingAmountCents === null ? '—' : formatCentsWithSymbol(batch.fundingAmountCents) }}
            </strong>
          </div>
          <div class="summary-item">
            <span class="summary-label">明细数</span>
            <strong class="summary-value">{{ batch.itemCount }}</strong>
          </div>
          <div
            v-if="!isManagerOnly"
            class="summary-item"
          >
            <span class="summary-label">已打款 / 已到账</span>
            <strong class="summary-value">{{ batch.paidItemCount }} / {{ batch.confirmedItemCount }}</strong>
          </div>
        </div>

        <div class="summary-lines">
          <p>
            <span>付款账户</span><strong>{{ batch.fundingAccount || '—' }}</strong>
          </p>
          <p>
            <span>付款流水号</span><strong>{{ batch.fundingVoucherNo || '—' }}</strong>
          </p>
          <p>
            <span>付款登记时间</span><strong>{{ formatLedgerTime(batch.fundingRegisteredAt) || '—' }}</strong>
          </p>
          <p>
            <span>复核时间</span><strong>{{ formatLedgerTime(batch.fundingConfirmedAt) || '—' }}</strong>
          </p>
          <p>
            <span>复核备注</span><strong>{{ batch.fundingReviewRemark || '—' }}</strong>
          </p>
          <p>
            <span>完成时间</span><strong>{{ formatLedgerTime(batch.completedAt) || '—' }}</strong>
          </p>
        </div>
      </section>

      <section
        v-if="canPreviewTeamTail"
        class="detail-card"
      >
        <div class="section-head">
          <h4>团队尾款预览</h4>
          <div class="section-actions">
            <span class="section-tip">只读计算，不生成结算单；实时取自批次成员与佣金流水</span>
            <el-button
              size="small"
              type="primary"
              :loading="generatingSettlements"
              @click="handleGenerateSettlements"
            >
              生成结算快照
            </el-button>
            <el-button
              size="small"
              :loading="backfillLoading"
              @click="openBackfillPreview"
            >
              补生成预览
            </el-button>
            <el-button
              size="small"
              :loading="teamPreviewLoading"
              @click="loadTeamPreview"
            >
              刷新
            </el-button>
            <el-button
              size="small"
              :loading="exportingTeamPreview"
              :disabled="!teamPreview"
              @click="handleExportTeamPreview"
            >
              导出团队汇总
            </el-button>
          </div>
        </div>

        <el-alert
          v-if="teamPreviewError"
          type="warning"
          :closable="false"
          show-icon
          :title="teamPreviewError"
        />

        <template v-else-if="teamPreview">
          <div class="summary-grid preview-summary">
            <div class="summary-item">
              <span class="summary-label">团队数</span>
              <strong class="summary-value">{{ teamPreview.totals.teamCount }}</strong>
            </div>
            <div class="summary-item">
              <span class="summary-label">合格单尾款合计</span>
              <strong class="summary-value">{{ formatCents(teamPreview.totals.qualifiedTailCents) }}</strong>
            </div>
            <div class="summary-item">
              <span class="summary-label">未付预付并入尾款</span>
              <strong class="summary-value">{{ formatCents(teamPreview.totals.prepayRolledIntoTailCents) }}</strong>
            </div>
            <div class="summary-item">
              <span class="summary-label">驳回单扣减合计</span>
              <strong class="summary-value">{{ formatCents(teamPreview.totals.rejectedDeductionCents) }}</strong>
            </div>
            <div class="summary-item">
              <span class="summary-label">抵扣挂账合计</span>
              <strong class="summary-value">{{ formatCents(teamPreview.totals.carryInCents) }}</strong>
            </div>
            <div class="summary-item">
              <span class="summary-label">净额合计</span>
              <strong
                class="summary-value"
                :class="{ 'net-negative': teamPreview.totals.netAmountCents < 0 }"
              >
                {{ formatCents(teamPreview.totals.netAmountCents) }}
              </strong>
            </div>
          </div>

          <el-table
            :data="teamPreview.teams"
            border
            stripe
            style="width: 100%;"
          >
            <el-table-column type="expand">
              <template #default="{ row }">
                <div class="preview-expand">
                  <el-table
                    :data="ordersByTeam(row.teamKey)"
                    size="small"
                    border
                  >
                    <el-table-column
                      prop="orderId"
                      label="订单号"
                      min-width="150"
                      show-overflow-tooltip
                    />
                    <el-table-column
                      prop="productName"
                      label="商品"
                      min-width="140"
                      show-overflow-tooltip
                    />
                    <el-table-column
                      label="类型"
                      width="80"
                      align="center"
                    >
                      <template #default="{ row: order }">
                        <el-tag
                          size="small"
                          :type="orderKindTag(order.kind)"
                        >
                          {{ orderKindText(order.kind) }}
                        </el-tag>
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="快照尾款"
                      width="85"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.snapshotTailCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="未付预付入尾款"
                      width="120"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        <span v-if="order.prepayRolledIntoTailCents > 0">
                          {{ formatCents(order.prepayRolledIntoTailCents) }}
                          <el-tag
                            size="small"
                            type="warning"
                          >
                            0 预付
                          </el-tag>
                        </span>
                        <span v-else>—</span>
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="应结尾款"
                      width="90"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.qualifiedTailCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="已付尾款"
                      width="90"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.paidTailDeductionCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="已付预付"
                      width="90"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.paidPrepayCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="已退款"
                      width="90"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.refundedCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="抵扣回收"
                      width="95"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.offsetRecoveredCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="扣减"
                      width="90"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.deductionCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="净额"
                      width="95"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        <span :class="{ 'net-negative': order.netCents < 0 }">
                          {{ formatCents(order.netCents) }}
                        </span>
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="备注"
                      min-width="130"
                      show-overflow-tooltip
                    >
                      <template #default="{ row: order }">
                        {{ order.exceptionLabels.length ? order.exceptionLabels.join('、') : '—' }}
                      </template>
                    </el-table-column>
                  </el-table>
                </div>
              </template>
            </el-table-column>
            <el-table-column
              prop="teamName"
              label="团队"
              min-width="120"
              show-overflow-tooltip
            />
            <el-table-column
              prop="orderCount"
              label="订单"
              width="70"
              align="right"
            />
            <el-table-column
              label="合格单"
              width="80"
              align="right"
            >
              <template #default="{ row }">
                {{ row.qualifiedCount }} / {{ formatCents(row.qualifiedTailCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="已付尾款扣减"
              width="120"
              align="right"
            >
              <template #default="{ row }">
                {{ formatCents(row.paidTailDeductionCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="驳回单"
              width="80"
              align="right"
            >
              <template #default="{ row }">
                {{ row.rejectedCount }} / {{ formatCents(row.rejectedPaidPrepayCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="已退款"
              width="95"
              align="right"
            >
              <template #default="{ row }">
                {{ formatCents(row.refundedCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="抵扣回收"
              width="100"
              align="right"
            >
              <template #default="{ row }">
                {{ formatCents(row.offsetRecoveredCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="驳回扣减"
              width="100"
              align="right"
            >
              <template #default="{ row }">
                {{ formatCents(row.rejectedDeductionCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="未到期 / 异常"
              width="115"
              align="center"
            >
              <template #default="{ row }">
                {{ row.pendingCount }} / {{ row.exceptionCount }}
              </template>
            </el-table-column>
            <el-table-column
              label="抵扣挂账"
              width="135"
              align="right"
            >
              <template #default="{ row }">
                <el-tooltip
                  v-if="row.carryInCents"
                  :content="carryInSourceText(row)"
                  placement="top"
                >
                  <span>{{ formatCents(row.carryInCents) }}</span>
                </el-tooltip>
                <span v-else>—</span>
              </template>
            </el-table-column>
            <el-table-column
              label="净额"
              width="120"
              align="right"
              fixed="right"
            >
              <template #default="{ row }">
                <div class="net-cell">
                  <span :class="{ 'net-negative': row.netAmountCents < 0 }">
                    {{ formatCents(row.netAmountCents) }}
                  </span>
                  <el-tag
                    v-if="row.settlementDirection === 'carryover'"
                    size="small"
                    type="danger"
                  >
                    挂账结转
                  </el-tag>
                </div>
              </template>
            </el-table-column>
          </el-table>
          <p class="preview-note">
            净额为负时不截断，按「挂账结转」显示；未到期订单的尾款不计入净额，需订单完成后重新预览。
          </p>
        </template>
      </section>

      <section
        v-if="canPreviewTeamTail"
        class="detail-card"
      >
        <div class="section-head">
          <h4>团队尾款结算快照</h4>
          <div class="section-actions">
            <span class="section-tip">draft → confirmed → paid；净额 0 直接结案、净额负走挂账，确认后冻结快照</span>
            <el-button
              size="small"
              :loading="teamSettlementsLoading"
              @click="loadTeamTailSettlements"
            >
              刷新
            </el-button>
          </div>
        </div>

        <el-alert
          v-if="carryoverHealth && carryoverHealth.anomalyCount > 0"
          class="carryover-health-alert"
          type="warning"
          :closable="false"
          show-icon
        >
          <template #title>
            只读体检：{{ carryoverHealth.anomalyCount }} 张结算单疑似漏抵扣历史挂账（不会自动修改已确认/已打款单据）
          </template>
          <div
            v-for="item in carryoverHealth.anomalies"
            :key="item.settlementId"
            class="carryover-health-item"
          >
            <strong>{{ item.settlementNo }}</strong>
            （{{ item.teamName }}，{{ teamSettlementStatusText(item.status) }}）未抵扣更早挂账：
            {{ carryoverAnomalySourcesText(item) }}
            <span class="preview-note">（{{ carryoverHealthActionText(item.status) }}）</span>
          </div>
        </el-alert>

        <div class="batch-toolbar">
          <span class="batch-tip">已选 {{ selectedSettlements.length }} 张</span>
          <el-button
            size="small"
            type="primary"
            :disabled="selectedSettlements.length === 0"
            :loading="batchConfirming"
            @click="handleBatchConfirm"
          >
            批量确认
          </el-button>
          <el-button
            size="small"
            type="success"
            :disabled="payableSelectedSettlements.length === 0"
            @click="openBatchPay"
          >
            批量打款
          </el-button>
          <el-button
            size="small"
            :loading="exportingTeamSettlements"
            @click="handleExportTeamSettlements"
          >
            导出订单明细
          </el-button>
        </div>

        <el-table
          ref="teamSettlementTableRef"
          v-loading="teamSettlementsLoading"
          :data="teamSettlements"
          border
          stripe
          style="width: 100%;"
          @selection-change="handleSettlementSelectionChange"
        >
          <el-table-column
            type="selection"
            width="46"
          />
          <el-table-column
            prop="settlementNo"
            label="快照单号"
            min-width="170"
            show-overflow-tooltip
          />
          <el-table-column
            prop="teamNameSnapshot"
            label="团队"
            min-width="110"
            show-overflow-tooltip
          />
          <el-table-column
            label="状态"
            width="130"
            align="center"
          >
            <template #default="{ row }">
              <el-tag
                size="small"
                :type="teamSettlementStatusTag(row.status)"
              >
                {{ teamSettlementStatusText(row.status) }}
              </el-tag>
              <el-tag
                v-if="row.carryoverStatus === 'pending'"
                size="small"
                type="danger"
                class="carryover-tag"
              >
                挂账待结转
              </el-tag>
              <el-tag
                v-else-if="row.carryoverStatus === 'used'"
                size="small"
                type="info"
                class="carryover-tag"
              >
                已被下期抵扣
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column
            label="体检"
            width="120"
            align="center"
          >
            <template #default="{ row }">
              <el-tooltip
                v-if="carryoverAnomalyOf(row.id)"
                :content="carryoverAnomalyTooltip(row.id)"
                placement="top"
              >
                <el-tag
                  size="small"
                  type="warning"
                >
                  历史漏抵扣
                </el-tag>
              </el-tooltip>
              <span v-else>—</span>
            </template>
          </el-table-column>
          <el-table-column
            label="订单（合格/驳回/未到期/异常）"
            width="200"
            align="center"
          >
            <template #default="{ row }">
              {{ row.qualifiedCount }} / {{ row.rejectedCount }} /
              {{ row.pendingCount }} / {{ row.exceptionCount }}
            </template>
          </el-table-column>
          <el-table-column
            label="合格尾款"
            width="105"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.qualifiedTailCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="驳回扣减"
            width="105"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.rejectedDeductionCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="抵扣挂账"
            width="140"
            align="right"
          >
            <template #default="{ row }">
              <el-tooltip
                v-if="row.carryInCents"
                :content="row.carryInSourceSummary || '详见明细'"
                placement="top"
              >
                <span>{{ formatCents(row.carryInCents) }}</span>
              </el-tooltip>
              <span v-else>—</span>
            </template>
          </el-table-column>
          <el-table-column
            label="净额"
            width="125"
            align="right"
          >
            <template #default="{ row }">
              <div class="net-cell">
                <span :class="{ 'net-negative': row.netAmountCents < 0 }">
                  {{ formatCents(row.netAmountCents) }}
                </span>
                <el-tag
                  v-if="row.settlementDirection === 'carryover'"
                  size="small"
                  type="danger"
                >
                  挂账结转
                </el-tag>
              </div>
            </template>
          </el-table-column>
          <el-table-column
            label="生成人 / 时间"
            min-width="150"
          >
            <template #default="{ row }">
              {{ row.calculatedBy }}<br>
              <span class="preview-note">{{ formatLedgerTime(row.calculatedAt) }}</span>
            </template>
          </el-table-column>
          <el-table-column
            label="确认 / 打款"
            min-width="190"
          >
            <template #default="{ row }">
              <template v-if="row.confirmedBy">
                {{ row.confirmedBy }}<br>
                <span class="preview-note">{{ formatLedgerTime(row.confirmedAt) }}</span>
              </template>
              <template v-else>
                —
              </template>
              <template v-if="row.paidBy">
                <br>
                <span class="preview-note">
                  {{ row.paidBy }} {{ formatLedgerTime(row.paidAt) }} · {{ formatCents(row.paidAmountCents) }}
                </span>
              </template>
            </template>
          </el-table-column>
          <el-table-column
            prop="calcVersion"
            label="口径"
            width="70"
            align="center"
          />
          <el-table-column
            label="重算"
            width="150"
          >
            <template #default="{ row }">
              {{ row.recalcCount }} 次
              <template v-if="row.lastRecalculatedBy">
                <br>
                <span class="preview-note">
                  {{ row.lastRecalculatedBy }} {{ formatLedgerTime(row.lastRecalculatedAt) }}
                </span>
              </template>
            </template>
          </el-table-column>
          <el-table-column
            label="付款凭证"
            width="210"
          >
            <template #default="{ row }">
              <div class="team-voucher-cell">
                <el-button
                  v-if="currentTeamVoucher(row)"
                  link
                  type="primary"
                  size="small"
                  class="team-voucher-name"
                  :loading="teamVoucherDownloadingId === currentTeamVoucherId(row)"
                  @click="handleTeamVoucherDownload(currentTeamVoucher(row)!)"
                >
                  {{ currentTeamVoucher(row)?.fileName }}
                </el-button>
                <span
                  v-else
                  class="preview-note"
                >—</span>
                <label
                  v-if="canUploadTeamVoucher(row)"
                  class="team-voucher-upload"
                  :class="{ 'is-disabled': teamVoucherUploadingId === row.id }"
                >
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    :disabled="teamVoucherUploadingId === row.id"
                    @change="(event) => handleTeamVoucherUpload(row, event)"
                  >
                  {{ teamVoucherUploadingId === row.id ? '上传中…' : (currentTeamVoucher(row) ? '替换' : '上传') }}
                </label>
              </div>
            </template>
          </el-table-column>
          <el-table-column
            label="操作"
            width="380"
            fixed="right"
          >
            <template #default="{ row }">
              <el-button
                link
                type="primary"
                size="small"
                @click="handleViewSettlementDetail(row)"
              >
                明细
              </el-button>
              <el-button
                v-if="row.status === 'draft'"
                link
                type="primary"
                size="small"
                :loading="confirmingId === row.id"
                @click="handleConfirmSettlement(row)"
              >
                确认
              </el-button>
              <el-button
                v-if="canPayTeamSettlement(row)"
                link
                type="success"
                size="small"
                @click="openTeamTailPay(row)"
              >
                打款
              </el-button>
              <el-button
                v-if="canAdjustSettlement(row)"
                link
                type="warning"
                size="small"
                @click="openAdjustSettlement(row)"
              >
                调整
              </el-button>
              <el-button
                v-if="canReopenSettlement(row)"
                link
                type="danger"
                size="small"
                :loading="reopeningId === row.id"
                @click="handleReopenSettlement(row)"
              >
                退回 draft
              </el-button>
              <el-button
                link
                type="warning"
                size="small"
                :loading="recalculatingId === row.id"
                :disabled="row.status !== 'draft'"
                @click="handleRecalculateSettlement(row)"
              >
                重算
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <p
          v-if="!teamSettlementsLoading && teamSettlements.length === 0"
          class="preview-note"
        >
          尚未生成快照。点击上方「生成结算快照」，按当前预览结果固化；重复生成不会产生第二份。
        </p>
      </section>

      <el-dialog
        v-model="settlementDetailVisible"
        title="团队尾款快照详情"
        width="980px"
      >
        <div v-loading="settlementDetailLoading">
          <template v-if="settlementDetail">
            <div class="summary-grid preview-summary">
              <div class="summary-item">
                <span class="summary-label">快照单号</span>
                <strong class="summary-value">{{ settlementDetail.settlement.settlementNo }}</strong>
              </div>
              <div class="summary-item">
                <span class="summary-label">团队</span>
                <strong class="summary-value">{{ settlementDetail.settlement.teamNameSnapshot }}</strong>
              </div>
              <div class="summary-item">
                <span class="summary-label">净额</span>
                <strong
                  class="summary-value"
                  :class="{ 'net-negative': settlementDetail.settlement.netAmountCents < 0 }"
                >
                  {{ formatCents(settlementDetail.settlement.netAmountCents) }}
                </strong>
              </div>
              <div class="summary-item">
                <span class="summary-label">口径 / 重算</span>
                <strong class="summary-value">
                  {{ settlementDetail.settlement.calcVersion }} / {{ settlementDetail.settlement.recalcCount }} 次
                </strong>
              </div>
            </div>
            <div class="summary-grid preview-summary">
              <div class="summary-item">
                <span class="summary-label">状态</span>
                <strong class="summary-value">
                  {{ teamSettlementStatusText(settlementDetail.settlement.status) }}
                </strong>
              </div>
              <div class="summary-item">
                <span class="summary-label">确认人 / 时间</span>
                <strong class="summary-value">
                  {{ settlementDetail.settlement.confirmedBy || '—' }}
                  <span class="preview-note">{{ formatLedgerTime(settlementDetail.settlement.confirmedAt) }}</span>
                </strong>
              </div>
              <div class="summary-item">
                <span class="summary-label">打款人 / 时间</span>
                <strong class="summary-value">
                  {{ settlementDetail.settlement.paidBy || '—' }}
                  <span class="preview-note">{{ formatLedgerTime(settlementDetail.settlement.paidAt) }}</span>
                </strong>
              </div>
              <div class="summary-item">
                <span class="summary-label">打款金额 / 流水号</span>
                <strong class="summary-value">
                  {{ settlementDetail.settlement.paidAt ? formatCents(settlementDetail.settlement.paidAmountCents) : '—' }}
                  <span class="preview-note">{{ settlementDetail.settlement.voucherNo }}</span>
                </strong>
              </div>
            </div>
            <el-alert
              v-if="settlementDetail.settlement.carryoverStatus === 'pending'"
              type="warning"
              :closable="false"
              show-icon
              class="carryover-alert"
            >
              该结算单净额为负，已挂账结转：{{ settlementDetail.settlement.carryoverMemo || '结转至下一期团队尾款结算抵扣' }}
            </el-alert>
            <el-alert
              v-if="settlementDetail.settlement.status === 'no_payment'"
              type="success"
              :closable="false"
              show-icon
              class="carryover-alert"
            >
              该结算单净额为 0，确认后已直接结案，无需打款与凭证。
            </el-alert>
            <template v-if="settlementDetail.carryInLinks.length">
              <h5 class="preview-note">
                抵扣往期挂账（carryIn）
              </h5>
              <el-table
                :data="settlementDetail.carryInLinks"
                size="small"
                border
              >
                <el-table-column
                  prop="sourceSettlementNo"
                  label="来源单号"
                  min-width="160"
                  show-overflow-tooltip
                />
                <el-table-column
                  label="抵扣金额"
                  width="120"
                  align="right"
                >
                  <template #default="{ row }">
                    {{ formatCents(row.amountCents) }}
                  </template>
                </el-table-column>
                <el-table-column
                  prop="createdAt"
                  label="抵扣时间"
                  min-width="150"
                />
              </el-table>
            </template>
            <template v-if="settlementDetail.carryoverUsedLinks.length">
              <h5 class="preview-note">
                本单挂账已被下期抵扣
              </h5>
              <el-table
                :data="settlementDetail.carryoverUsedLinks"
                size="small"
                border
              >
                <el-table-column
                  prop="targetSettlementNo"
                  label="抵扣单号"
                  min-width="160"
                  show-overflow-tooltip
                />
                <el-table-column
                  label="抵扣金额"
                  width="120"
                  align="right"
                >
                  <template #default="{ row }">
                    {{ formatCents(row.amountCents) }}
                  </template>
                </el-table-column>
                <el-table-column
                  prop="createdAt"
                  label="抵扣时间"
                  min-width="150"
                />
              </el-table>
            </template>
            <div class="detail-section-header">
              <h5 class="preview-note">
                订单明细（{{ settlementDetail.items.length }} 笔）
              </h5>
              <el-button
                size="small"
                :loading="exportingSettlementDetail"
                @click="handleExportSettlementDetail"
              >
                导出表格
              </el-button>
            </div>
            <el-table
              :data="settlementDetail.items"
              size="small"
              border
            >
              <el-table-column
                prop="orderId"
                label="订单号"
                min-width="140"
                show-overflow-tooltip
              />
              <el-table-column
                prop="productNameSnapshot"
                label="商品"
                min-width="130"
                show-overflow-tooltip
              />
              <el-table-column
                label="类型"
                width="75"
                align="center"
              >
                <template #default="{ row }">
                  <el-tag
                    size="small"
                    :type="orderKindTag(row.kind)"
                  >
                    {{ orderKindText(row.kind) }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column
                label="尾款"
                width="85"
                align="right"
              >
                <template #default="{ row }">
                  {{ formatCents(row.snapshotTailCents) }}
                </template>
              </el-table-column>
              <el-table-column
                label="未付预付入尾款"
                width="120"
                align="right"
              >
                <template #default="{ row }">
                  <span v-if="row.prepayRolledIntoTailCents > 0">
                    {{ formatCents(row.prepayRolledIntoTailCents) }}
                    <el-tag
                      size="small"
                      type="warning"
                    >
                      0 预付
                    </el-tag>
                  </span>
                  <span v-else>—</span>
                </template>
              </el-table-column>
              <el-table-column
                label="已付尾款"
                width="85"
                align="right"
              >
                <template #default="{ row }">
                  {{ formatCents(row.paidTailDeductionCents) }}
                </template>
              </el-table-column>
              <el-table-column
                label="已付预付"
                width="85"
                align="right"
              >
                <template #default="{ row }">
                  {{ formatCents(row.paidPrepayCents) }}
                </template>
              </el-table-column>
              <el-table-column
                label="已退款"
                width="85"
                align="right"
              >
                <template #default="{ row }">
                  {{ formatCents(row.refundedCents) }}
                </template>
              </el-table-column>
              <el-table-column
                label="抵扣回收"
                width="90"
                align="right"
              >
                <template #default="{ row }">
                  {{ formatCents(row.offsetRecoveredCents) }}
                </template>
              </el-table-column>
              <el-table-column
                label="扣减"
                width="85"
                align="right"
              >
                <template #default="{ row }">
                  {{ formatCents(row.deductionCents) }}
                </template>
              </el-table-column>
              <el-table-column
                label="净额"
                width="90"
                align="right"
              >
                <template #default="{ row }">
                  <span :class="{ 'net-negative': row.netCents < 0 }">
                    {{ formatCents(row.netCents) }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column
                label="备注"
                min-width="120"
                show-overflow-tooltip
              >
                <template #default="{ row }">
                  {{ parseExceptionLabels(row.exceptionLabels) }}
                </template>
              </el-table-column>
              <!-- 券商备注：仅当本快照含复合码订单时展示该列（orders.remark 实时回查，历史快照同样可见） -->
              <el-table-column
                v-if="hasCompoundItems"
                label="券商备注"
                min-width="120"
                show-overflow-tooltip
              >
                <template #default="{ row }">
                  {{ compoundOrderRemark(row) }}
                </template>
              </el-table-column>
            </el-table>

            <template v-if="settlementDetail.recalcLogs.length">
              <h5 class="preview-note">
                重算记录
              </h5>
              <el-table
                :data="settlementDetail.recalcLogs"
                size="small"
                border
              >
                <el-table-column
                  prop="createdAt"
                  label="时间"
                  min-width="150"
                />
                <el-table-column
                  prop="operatorName"
                  label="操作人"
                  width="120"
                />
                <el-table-column
                  prop="reason"
                  label="原因"
                  min-width="200"
                  show-overflow-tooltip
                />
                <el-table-column
                  label="净额变化"
                  width="200"
                  align="right"
                >
                  <template #default="{ row }">
                    {{ formatCents(row.beforeNetAmountCents) }} →
                    {{ formatCents(row.afterNetAmountCents) }}
                  </template>
                </el-table-column>
              </el-table>
            </template>
            <template v-if="settlementDetail.deductionLogs.length">
              <h5 class="preview-note">
                驳回扣减结案记录
              </h5>
              <el-table
                :data="settlementDetail.deductionLogs"
                size="small"
                border
              >
                <el-table-column
                  prop="orderId"
                  label="订单号"
                  min-width="140"
                  show-overflow-tooltip
                />
                <el-table-column
                  label="扣减"
                  width="100"
                  align="right"
                >
                  <template #default="{ row }">
                    {{ formatCents(row.deductionCents) }}
                  </template>
                </el-table-column>
                <el-table-column
                  prop="taskStatus"
                  label="应退任务"
                  width="100"
                  align="center"
                />
                <el-table-column
                  prop="remark"
                  label="说明"
                  min-width="220"
                  show-overflow-tooltip
                />
                <el-table-column
                  prop="operatorName"
                  label="操作人"
                  width="100"
                />
                <el-table-column
                  prop="createdAt"
                  label="时间"
                  min-width="150"
                />
              </el-table>
            </template>

            <template v-if="settlementDetail.adjustments.length">
              <h5 class="preview-note">
                金额调整记录
              </h5>
              <el-table
                :data="settlementDetail.adjustments"
                size="small"
                border
              >
                <el-table-column
                  prop="createdAt"
                  label="时间"
                  min-width="150"
                />
                <el-table-column
                  prop="operatorName"
                  label="操作人"
                  width="100"
                />
                <el-table-column
                  prop="reason"
                  label="原因"
                  min-width="200"
                  show-overflow-tooltip
                />
                <el-table-column
                  label="净额变化"
                  width="200"
                  align="right"
                >
                  <template #default="{ row }">
                    {{ formatCents(row.beforeNetAmountCents) }} →
                    {{ formatCents(row.afterNetAmountCents) }}
                  </template>
                </el-table-column>
                <el-table-column
                  label="调整额"
                  width="110"
                  align="right"
                >
                  <template #default="{ row }">
                    {{ formatCents(row.adjustAmountCents) }}
                  </template>
                </el-table-column>
              </el-table>
            </template>

            <template v-if="settlementDetail.vouchers.length">
              <h5 class="preview-note">
                打款凭证
              </h5>
              <div class="voucher-list">
                <div
                  v-for="voucher in settlementDetail.vouchers"
                  :key="voucher.id"
                  class="voucher-item"
                >
                  <div class="voucher-meta">
                    <span class="voucher-name">{{ voucher.fileName }}</span>
                    <span class="voucher-time">{{ formatLedgerTime(voucher.uploadedAt) }}</span>
                  </div>
                  <el-button
                    text
                    type="primary"
                    :loading="teamVoucherDownloadingId === voucher.id"
                    @click="handleTeamVoucherDownload(voucher)"
                  >
                    下载
                  </el-button>
                </div>
              </div>
            </template>
          </template>
        </div>
      </el-dialog>

      <TeamTailPayDialog
        v-model="teamTailPayVisible"
        :settlement="teamTailPayTarget"
        @success="handleTeamTailPaySuccess"
      />

      <TeamTailBatchPayDialog
        v-model="batchPayVisible"
        :batch-id="batch.id"
        :settlements="batchPayTargets"
        @success="handleBatchPaySuccess"
      />

      <TeamTailAdjustDialog
        v-model="adjustVisible"
        :settlement="adjustTarget"
        @success="handleAdjustSuccess"
      />

      <el-dialog
        v-model="backfillVisible"
        title="补生成团队尾款结算单（dry-run 预览）"
        width="920px"
      >
        <p class="preview-note">
          只读预览，不写库。确认后按同一口径生成 draft；已存在的团队直接跳过并回报，异常订单逐团队标出、不阻断其他团队。
        </p>
        <div
          v-if="backfillPreview"
          class="batch-toolbar"
        >
          <span class="batch-tip">
            将新建 {{ backfillPreview.createCount }} 个团队，跳过已存在 {{ backfillPreview.skipCount }} 个，含异常提示 {{ backfillPreview.anomalyTeamCount }} 个
          </span>
        </div>
        <el-table
          v-loading="backfillLoading"
          :data="backfillPreview?.teams || []"
          size="small"
          border
          max-height="420"
        >
          <el-table-column
            prop="teamName"
            label="团队"
            min-width="130"
            show-overflow-tooltip
          />
          <el-table-column
            label="处理"
            width="100"
          >
            <template #default="{ row }">
              <el-tag
                :type="row.action === 'create' ? 'success' : 'info'"
                size="small"
              >
                {{ row.action === 'create' ? '将生成' : '跳过' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column
            label="订单(合格/异常)"
            width="125"
          >
            <template #default="{ row }">
              {{ row.qualifiedCount }} / {{ row.exceptionCount }}
            </template>
          </el-table-column>
          <el-table-column
            label="抵扣挂账"
            width="120"
            align="right"
          >
            <template #default="{ row }">
              {{ row.carryInCents ? formatCents(row.carryInCents) : '—' }}
            </template>
          </el-table-column>
          <el-table-column
            label="净额"
            width="120"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.netAmountCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="异常提示 / 已存在"
            min-width="210"
          >
            <template #default="{ row }">
              <el-tag
                v-for="label in row.anomalyLabels"
                :key="label"
                type="warning"
                size="small"
                class="carryover-tag"
              >
                {{ label }}
              </el-tag>
              <span v-if="row.existingSettlementNo">已有 {{ row.existingSettlementNo }}</span>
              <span v-if="!row.anomalyLabels.length && !row.existingSettlementNo">—</span>
            </template>
          </el-table-column>
        </el-table>
        <template #footer>
          <el-button @click="backfillVisible = false">
            取消
          </el-button>
          <el-button
            :loading="backfillLoading"
            @click="openBackfillPreview"
          >
            重新预览
          </el-button>
          <el-button
            type="primary"
            :loading="backfillGenerating"
            :disabled="!backfillPreview || backfillPreview.createCount === 0"
            @click="handleBackfillGenerate"
          >
            确认生成
          </el-button>
        </template>
      </el-dialog>

      <section class="detail-card">
        <div class="section-head">
          <h4>经理 → 平台 付款凭证</h4>
          <span class="section-tip">仅批次级交款凭证；团队打款凭证在团队尾款结算快照中按团队独立上传</span>
        </div>
        <VoucherList :vouchers="vouchers" />
        <div
          v-if="canUploadVoucher(batch.status)"
          class="voucher-upload"
        >
          <VoucherField
            v-model="uploadedVoucherId"
            :batch-id="batch.id"
            scope="batch_funding"
            upload-label="代传凭证"
            @update:model-value="handleVoucherUploaded"
          />
        </div>
      </section>

      <section class="detail-card">
        <div class="section-head">
          <h4>明细（{{ items.length }} 笔）</h4>
          <span class="section-tip">
            {{ isManagerOnly ? '经理 → 平台交款；驳回单按 0 元计入' : '打款 → 到账确认；支持部分打款' }}
          </span>
        </div>

        <el-table
          :data="items"
          border
          stripe
          style="width: 100%;"
        >
          <el-table-column
            prop="productNameSnapshot"
            label="产品"
            min-width="170"
            show-overflow-tooltip
          />
          <el-table-column
            prop="payeeNameSnapshot"
            label="用户姓名"
            width="105"
            show-overflow-tooltip
          />
          <el-table-column
            label="手机号"
            width="125"
          >
            <template #default="{ row }">
              {{ maskPhoneText(row.payeePhoneSnapshot) }}
            </template>
          </el-table-column>
          <el-table-column
            prop="payeeAccountSnapshot"
            label="收款账号"
            min-width="140"
            show-overflow-tooltip
          />
          <el-table-column
            label="应付 / 已付 / 剩余"
            width="190"
            align="right"
          >
            <template #default="{ row }">
              <span class="amount">
                {{ formatCents(row.payableAmountCents) }} / {{ formatCents(row.paidAmountCents) }} /
                {{ formatCents(remainingCents(row)) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column
            label="状态"
            width="95"
            align="center"
          >
            <template #default="{ row }">
              <el-tag
                size="small"
                :type="itemStatusTag(row.status)"
              >
                {{ itemStatusText(row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column
            label="打款 / 到账时间"
            width="180"
            align="center"
          >
            <template #default="{ row }">
              <div class="time-cell">
                <span>{{ formatLedgerTime(row.paidAt) || '—' }}</span>
                <span>{{ formatLedgerTime(row.confirmedAt) || '—' }}</span>
              </div>
            </template>
          </el-table-column>
          <el-table-column
            v-if="!isManagerOnly"
            label="操作"
            width="170"
            align="center"
            fixed="right"
          >
            <template #default="{ row }">
              <el-button
                v-if="canPay(row)"
                text
                type="primary"
                size="small"
                @click="openPayDialog(row)"
              >
                登记打款
              </el-button>
              <el-button
                v-if="row.status === 'paid'"
                text
                type="success"
                size="small"
                @click="handleConfirmItem(row)"
              >
                确认到账
              </el-button>
              <span
                v-if="!canPay(row) && row.status !== 'paid'"
                class="table-empty"
              >—</span>
            </template>
          </el-table-column>
        </el-table>
      </section>

      <FundingDialog
        v-model="fundingVisible"
        :batch="batch"
        @success="fetchDetail"
      />
      <PayItemDialog
        v-model="payVisible"
        :item="payingItem"
        :batch-id="batchId"
        @success="fetchDetail"
      />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowLeft } from '@element-plus/icons-vue'
import { formatCents, formatCentsWithSymbol, formatDate } from '@promo/shared/utils/helpers'
import type {
  SettlementBatch,
  SettlementBatchDetail,
  SettlementItem,
  TeamTailBackfillPreview,
  TeamTailCarryoverHealthAnomaly,
  TeamTailCarryoverHealthResult,
  TeamTailPreviewKind,
  TeamTailPreviewOrder,
  TeamTailPreviewResult,
  TeamTailSettlementDetail,
  TeamTailSettlementItemRecord,
  TeamTailSettlementRecord,
  TeamTailSettlementVoucherRecord,
} from '@promo/shared/types'
import VoucherField from '@promo/shared/components/settlement/VoucherField.vue'
import VoucherList from '@promo/shared/components/settlement/VoucherList.vue'
import FundingDialog from '@promo/shared/components/settlement/FundingDialog.vue'
import PayItemDialog from './components/PayItemDialog.vue'
import TeamTailPayDialog from './components/TeamTailPayDialog.vue'
import TeamTailBatchPayDialog from './components/TeamTailBatchPayDialog.vue'
import TeamTailAdjustDialog from './components/TeamTailAdjustDialog.vue'
import {
  batchConfirmTeamTailSettlements,
  confirmItem,
  confirmTeamTailSettlement,
  downloadVoucher,
  exportBatchCsv,
  exportTeamTailPreviewCsv,
  exportTeamTailSettlementsCsv,
  fetchBatchDetail,
  fetchTeamTailBackfillPreview,
  fetchTeamTailCarryoverHealth,
  fetchTeamTailPreview,
  fetchTeamTailSettlementDetail,
  fetchTeamTailSettlements,
  generateTeamTailSettlements,
  recalculateTeamTailSettlement,
  reopenTeamTailSettlement,
  reviewFunding,
  saveBlob,
  uploadTeamTailVoucher,
} from './api'
import {
  batchStatusTag,
  batchStatusText,
  canRegisterFunding,
  canRegisterPayout,
  canUploadVoucher,
  itemStatusTag,
  itemStatusText,
  maskPhoneText,
  remainingCents,
  resolveSettlementError,
  showSettlementError,
} from './utils'

const route = useRoute()
const router = useRouter()

/** 时间展示统一走共享格式化：接口返回 ISO 瞬时，固定按北京时间展示 */
const formatLedgerTime = (value: string | null | undefined): string =>
  value ? formatDate(value, 'YYYY-MM-DD HH:mm') : ''

const batchId = String(route.params.id || '')
const detail = ref<SettlementBatchDetail | null>(null)
const loading = ref(false)
const loadError = ref('')
const exporting = ref(false)
const uploadedVoucherId = ref('')
const fundingVisible = ref(false)
const payVisible = ref(false)
const payingItem = ref<SettlementItem | null>(null)

const teamPreview = ref<TeamTailPreviewResult | null>(null)
const teamPreviewLoading = ref(false)
const teamPreviewError = ref('')
const exportingTeamPreview = ref(false)

const teamSettlements = ref<TeamTailSettlementRecord[]>([])
const teamSettlementsLoading = ref(false)
const generatingSettlements = ref(false)
const recalculatingId = ref('')
const confirmingId = ref('')
const reopeningId = ref('')
const teamTailPayVisible = ref(false)
const teamTailPayTarget = ref<TeamTailSettlementRecord | null>(null)
const teamVoucherDownloadingId = ref('')
const teamVoucherUploadingId = ref('')
const teamSettlementTableRef = ref()
const selectedSettlements = ref<TeamTailSettlementRecord[]>([])
const batchConfirming = ref(false)
const exportingTeamSettlements = ref(false)
const batchPayVisible = ref(false)
const batchPayTargets = ref<TeamTailSettlementRecord[]>([])
const adjustVisible = ref(false)
const adjustTarget = ref<TeamTailSettlementRecord | null>(null)
const settlementDetailVisible = ref(false)
const settlementDetailLoading = ref(false)
const settlementDetail = ref<TeamTailSettlementDetail | null>(null)
const exportingSettlementDetail = ref(false)
const backfillVisible = ref(false)
const backfillLoading = ref(false)
const backfillGenerating = ref(false)
const backfillPreview = ref<TeamTailBackfillPreview | null>(null)
const carryoverHealth = ref<TeamTailCarryoverHealthResult | null>(null)
const carryoverHealthLoading = ref(false)

const batch = computed<SettlementBatch>(() => detail.value?.batch as SettlementBatch)
const items = computed<SettlementItem[]>(() => detail.value?.items || [])
const vouchers = computed(() => detail.value?.vouchers || [])
const isManagerOnly = computed(() => batch.value?.settleMode === 'manager_only')
/** 仅复核通过（completed）的经理结算批次可预览团队尾款 */
const canPreviewTeamTail = computed(
  () => batch.value?.status === 'completed' && batch.value?.settleMode === 'manager_only'
)

const fetchDetail = async () => {
  loading.value = true
  try {
    detail.value = await fetchBatchDetail(batchId)
    loadError.value = ''
    if (canPreviewTeamTail.value) {
      void loadTeamPreview()
      void loadTeamTailSettlements()
    }
  } catch (error) {
    loadError.value = showSettlementError(error, '获取批次详情失败')
  } finally {
    loading.value = false
  }
}

/** 只读预览：纯查询，不落库、不生成结算单 */
const loadTeamPreview = async () => {
  if (teamPreviewLoading.value || !canPreviewTeamTail.value) return
  teamPreviewLoading.value = true
  teamPreviewError.value = ''
  try {
    teamPreview.value = await fetchTeamTailPreview(batchId)
  } catch (error) {
    teamPreview.value = null
    teamPreviewError.value = resolveSettlementError(error, '获取团队尾款预览失败')
  } finally {
    teamPreviewLoading.value = false
  }
}

const ordersByTeam = (teamKey: string): TeamTailPreviewOrder[] =>
  (teamPreview.value?.orders || []).filter((order) => order.teamKey === teamKey)

const ORDER_KIND_TEXT: Record<TeamTailPreviewKind, string> = {
  qualified: '合格',
  rejected: '驳回',
  pending: '未到期',
  exception: '异常',
}
const ORDER_KIND_TAG: Record<TeamTailPreviewKind, 'success' | 'danger' | 'warning' | 'info'> = {
  qualified: 'success',
  rejected: 'danger',
  pending: 'warning',
  exception: 'info',
}
const orderKindText = (kind: TeamTailPreviewKind): string => ORDER_KIND_TEXT[kind] || kind
const orderKindTag = (kind: TeamTailPreviewKind) => ORDER_KIND_TAG[kind] || 'info'

const TEAM_SETTLEMENT_STATUS_TEXT: Record<string, string> = {
  draft: '待确认',
  confirmed: '已确认',
  paid: '已打款',
  no_payment: '无需打款',
}
const teamSettlementStatusText = (status: string): string =>
  TEAM_SETTLEMENT_STATUS_TEXT[status] || status
const teamSettlementStatusTag = (
  status: string
): 'info' | 'warning' | 'success' | 'danger' => {
  if (status === 'confirmed') return 'warning'
  if (status === 'paid') return 'success'
  if (status === 'no_payment') return 'success'
  return 'info'
}

/** 只读体检结果索引：用于在快照列表中定位具体单 */
const carryoverAnomalyMap = computed(() => {
  const map = new Map<string, TeamTailCarryoverHealthAnomaly>()
  for (const item of carryoverHealth.value?.anomalies || []) {
    map.set(item.settlementId, item)
  }
  return map
})
const carryoverAnomalyOf = (id: string): TeamTailCarryoverHealthAnomaly | undefined =>
  carryoverAnomalyMap.value.get(id)
const carryoverAnomalySourcesText = (item: TeamTailCarryoverHealthAnomaly): string =>
  item.sources
    .map((source) => `${source.settlementNo} ${formatCents(source.amountCents)}`)
    .join('、')
const carryoverAnomalyTooltip = (id: string): string => {
  const item = carryoverAnomalyMap.value.get(id)
  return item ? `更早挂账未抵扣：${carryoverAnomalySourcesText(item)}` : ''
}
/** 文案区分草稿与已确认/已打款，强调只提示不自动回填 */
const carryoverHealthActionText = (status: string): string =>
  status === 'draft'
    ? '草稿可重算自动抵扣'
    : '已确认/已打款不会自动修改，请人工判断是否用调整单处理'

const parseExceptionLabels = (value: string): string => {
  if (!value) return '—'
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) && parsed.length > 0 ? parsed.join('、') : '—'
  } catch {
    return value
  }
}

/** 本快照是否含复合码订单：仅此时展示「券商备注」列，非复合码团队不出现空列 */
const hasCompoundItems = computed(
  () => settlementDetail.value?.items.some((item) => item.isCompoundCode) ?? false
)

/** 券商备注：仅复合码订单展示（后端按 orderId 回查 orders.remark），非复合码订单不占位 */
const compoundOrderRemark = (item: TeamTailSettlementItemRecord): string =>
  item.isCompoundCode ? String(item.orderRemark || '').trim() || '—' : ''

const handleExportTeamPreview = async () => {
  if (exportingTeamPreview.value) return
  exportingTeamPreview.value = true
  try {
    const blob = await exportTeamTailPreviewCsv(batchId)
    saveBlob(blob, `${batch.value.batchNo || '结算批次'}_团队尾款预览.csv`)
  } catch (error) {
    showSettlementError(error, '导出团队尾款预览失败')
  } finally {
    exportingTeamPreview.value = false
  }
}

/** 只读体检：刷新历史漏抵扣告警（失败不打断主流程） */
const loadCarryoverHealth = async () => {
  if (!canPreviewTeamTail.value || carryoverHealthLoading.value) return
  carryoverHealthLoading.value = true
  try {
    carryoverHealth.value = await fetchTeamTailCarryoverHealth(batchId)
  } catch {
    carryoverHealth.value = null
  } finally {
    carryoverHealthLoading.value = false
  }
}

/** 已生成的 draft 快照列表 */
const loadTeamTailSettlements = async () => {
  if (teamSettlementsLoading.value) return
  teamSettlementsLoading.value = true
  try {
    teamSettlements.value = await fetchTeamTailSettlements(batchId)
    void loadCarryoverHealth()
  } catch (error) {
    teamSettlements.value = []
    showSettlementError(error, '获取团队尾款快照失败')
  } finally {
    teamSettlementsLoading.value = false
  }
}

/** 把当前预览固化为 draft 快照；重复生成只返回已有快照 */
const handleGenerateSettlements = async () => {
  if (generatingSettlements.value) return
  try {
    await ElMessageBox.confirm(
      '将按当前预览结果生成 draft 快照。生成后订单/退款/冲正变化不会自动重算，需在快照上手动重算并留痕。是否继续？',
      '生成团队尾款快照',
      { type: 'warning', confirmButtonText: '生成快照', cancelButtonText: '取消' }
    )
    generatingSettlements.value = true
    const result = await generateTeamTailSettlements(batchId)
    ElMessage.success(
      `生成完成：新建 ${result.createdCount} 张，已存在 ${result.existingCount} 张`
    )
    await loadTeamTailSettlements()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      showSettlementError(error, '生成团队尾款快照失败')
    }
  } finally {
    generatingSettlements.value = false
  }
}

/** 历史批次补生成：先 dry-run 预览，确认后再生成；已存在团队跳过 */
const openBackfillPreview = async () => {
  if (!canPreviewTeamTail.value || backfillLoading.value) return
  backfillVisible.value = true
  backfillLoading.value = true
  try {
    backfillPreview.value = await fetchTeamTailBackfillPreview(batchId)
  } catch (error) {
    backfillPreview.value = null
    showSettlementError(error, '获取补生成预览失败')
  } finally {
    backfillLoading.value = false
  }
}

const handleBackfillGenerate = async () => {
  if (backfillGenerating.value || !backfillPreview.value) return
  backfillGenerating.value = true
  try {
    const result = await generateTeamTailSettlements(batchId)
    ElMessage.success(
      `补生成完成：新建 ${result.createdCount} 张，跳过已存在 ${result.existingCount} 张`
    )
    backfillVisible.value = false
    await Promise.all([loadTeamTailSettlements(), loadTeamPreview()])
  } catch (error) {
    showSettlementError(error, '补生成团队尾款快照失败')
  } finally {
    backfillGenerating.value = false
  }
}

/** 预览行挂账来源文案：单号（金额） */
const carryInSourceText = (row: TeamTailPreviewResult['teams'][number]) =>
  row.carryInSources?.length
    ? row.carryInSources
        .map((source) => `${source.settlementNo}（${formatCents(source.amountCents)}）`)
        .join('；')
    : '无'

/** 重算 draft 快照，必须填写原因并写重算日志 */
const handleRecalculateSettlement = async (row: TeamTailSettlementRecord) => {
  if (recalculatingId.value) return
  try {
    const { value } = await ElMessageBox.prompt(
      '重算会覆盖该 draft 快照的金额与明细，并记录重算人与原因。请填写重算原因：',
      '重算团队尾款快照',
      {
        confirmButtonText: '确认重算',
        cancelButtonText: '取消',
        inputPlaceholder: '例如：订单完成/退款登记后需要同步',
        inputValidator: (input: string) =>
          Boolean(input && input.trim()) || '请填写重算原因',
      }
    )
    recalculatingId.value = row.id
    await recalculateTeamTailSettlement(row.id, String(value || '').trim())
    ElMessage.success('重算完成')
    await loadTeamTailSettlements()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      showSettlementError(error, '重算团队尾款快照失败', 'recompute')
    }
  } finally {
    recalculatingId.value = ''
  }
}

/** 确认快照：普通单冻结金额；净额 0 直接结案；负净额单填写挂账结转方式 */
const handleConfirmSettlement = async (row: TeamTailSettlementRecord) => {
  if (confirmingId.value) return
  const carryover = row.settlementDirection === 'carryover' || row.netAmountCents < 0
  const noPayment = !carryover && row.netAmountCents === 0
  try {
    let carryoverMemo = ''
    if (carryover) {
      const { value } = await ElMessageBox.prompt(
        `净额为 ${formatCentsWithSymbol(row.netAmountCents)}，确认后走挂账、不产生打款。请填写结转方式：`,
        '确认挂账',
        {
          type: 'warning',
          confirmButtonText: '确认挂账',
          cancelButtonText: '取消',
          inputValue: '结转至下一期团队尾款结算抵扣',
          inputValidator: (input: string) =>
            Boolean(input && input.trim()) || '请填写结转方式',
        }
      )
      carryoverMemo = String(value || '').trim()
    } else if (noPayment) {
      await ElMessageBox.confirm(
        '该结算单净额为 0，确认后直接结案、无需打款、无需凭证。是否确认？',
        '确认结案',
        { type: 'warning', confirmButtonText: '确认结案', cancelButtonText: '取消' }
      )
    } else {
      await ElMessageBox.confirm(
        `确认后快照冻结、禁止重算；驳回扣减将统一在确认时结案。应打款净额 ${formatCentsWithSymbol(row.netAmountCents)}，是否确认？`,
        '确认团队尾款快照',
        { type: 'warning', confirmButtonText: '确认', cancelButtonText: '取消' }
      )
    }

    confirmingId.value = row.id
    const result = await confirmTeamTailSettlement(row.id, { carryoverMemo })
    ElMessage.success(
      result.idempotent
        ? '结算单已确认'
        : result.closedAsNoPayment
          ? '净额为 0，已直接结案，无需打款'
          : `确认完成${result.closedDeductionCount ? `，结案 ${result.closedDeductionCount} 个退款任务` : ''}`
    )
    await loadTeamTailSettlements()
    if (settlementDetailVisible.value && settlementDetail.value?.settlement.id === row.id) {
      settlementDetail.value = await fetchTeamTailSettlementDetail(row.id)
    }
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      showSettlementError(error, '确认团队尾款结算单失败', 'confirm')
    }
  } finally {
    confirmingId.value = ''
  }
}

/** 已确认/无需打款的结算单可退回 draft，重新生成或重算 */
const canReopenSettlement = (row: TeamTailSettlementRecord): boolean =>
  row.status === 'confirmed' || row.status === 'no_payment'

const handleReopenSettlement = async (row: TeamTailSettlementRecord) => {
  if (reopeningId.value) return
  try {
    const { value } = await ElMessageBox.prompt(
      '退回 draft 会解除快照冻结，可重新生成或重算，并记录操作人与原因。请填写退回原因：',
      '退回 draft',
      {
        type: 'warning',
        confirmButtonText: '确认退回',
        cancelButtonText: '取消',
        inputPlaceholder: '例如：发现订单完成/退款事实变化，需要重算',
        inputValidator: (input: string) =>
          Boolean(input && input.trim()) || '请填写退回原因',
      }
    )
    reopeningId.value = row.id
    await reopenTeamTailSettlement(row.id, String(value || '').trim())
    ElMessage.success('已退回 draft，可重新生成或重算')
    await loadTeamTailSettlements()
    if (settlementDetailVisible.value && settlementDetail.value?.settlement.id === row.id) {
      settlementDetail.value = await fetchTeamTailSettlementDetail(row.id)
    }
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      showSettlementError(error, '退回团队尾款结算单失败')
    }
  } finally {
    reopeningId.value = ''
  }
}

/** 仅已确认且有正净额的结算单可打款 */
const canPayTeamSettlement = (row: TeamTailSettlementRecord): boolean =>
  row.status === 'confirmed' &&
  row.settlementDirection !== 'carryover' &&
  row.netAmountCents > 0

const openTeamTailPay = (row: TeamTailSettlementRecord) => {
  teamTailPayTarget.value = row
  teamTailPayVisible.value = true
}

const handleTeamTailPaySuccess = async () => {
  await loadTeamTailSettlements()
  if (settlementDetailVisible.value && teamTailPayTarget.value) {
    settlementDetail.value = await fetchTeamTailSettlementDetail(teamTailPayTarget.value.id)
  }
}

/** 选中项中可打款的部分（已确认、正净额、非挂账） */
const payableSelectedSettlements = computed<TeamTailSettlementRecord[]>(() =>
  selectedSettlements.value.filter((row) => canPayTeamSettlement(row))
)

const handleSettlementSelectionChange = (rows: TeamTailSettlementRecord[]) => {
  selectedSettlements.value = rows
}

/** 批量确认：已确认/已结案/已打款由后端跳过并回报原因；逐单失败不影响其他单 */
const handleBatchConfirm = async () => {
  if (batchConfirming.value) return
  const targets = selectedSettlements.value
  if (targets.length === 0) {
    ElMessage.warning('请先选择需要确认的结算单')
    return
  }
  try {
    await ElMessageBox.confirm(
      `将批量确认 ${targets.length} 张结算单：普通单冻结快照，净额 0 直接结案，净额负走挂账。已确认/已结案/已打款的会自动跳过。是否继续？`,
      '批量确认',
      { type: 'warning', confirmButtonText: '批量确认', cancelButtonText: '取消' }
    )
    batchConfirming.value = true
    const result = await batchConfirmTeamTailSettlements(batchId, {
      ids: targets.map((row) => row.id),
    })
    const { summary, results } = result
    const failedItems = results.filter((row) => row.outcome === 'failed')
    if (failedItems.length > 0) {
      ElMessage.warning(
        `批量确认完成：成功 ${summary.confirmed + summary.closed}，跳过 ${summary.skipped}，失败 ${summary.failed}（${failedItems
          .map((item) => `${item.settlementNo || item.id}：${item.message || item.reason || '未知原因'}`)
          .join('；')}）`
      )
    } else {
      ElMessage.success(
        `批量确认完成：成功 ${summary.confirmed + summary.closed}，跳过 ${summary.skipped}`
      )
    }
    await loadTeamTailSettlements()
    if (settlementDetailVisible.value && settlementDetail.value) {
      settlementDetail.value = await fetchTeamTailSettlementDetail(
        settlementDetail.value.settlement.id
      )
    }
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      showSettlementError(error, '批量确认团队尾款结算单失败', 'confirm')
    }
  } finally {
    batchConfirming.value = false
  }
}

const openBatchPay = () => {
  const targets = payableSelectedSettlements.value
  if (targets.length === 0) {
    ElMessage.warning('请选择已确认且净额为正的结算单')
    return
  }
  batchPayTargets.value = targets
  batchPayVisible.value = true
}

const handleBatchPaySuccess = async () => {
  await loadTeamTailSettlements()
  if (settlementDetailVisible.value && settlementDetail.value) {
    settlementDetail.value = await fetchTeamTailSettlementDetail(
      settlementDetail.value.settlement.id
    )
  }
}

/** 导出订单明细：整批逐单 + 团队小计 + 全批合计 */
const handleExportTeamSettlements = async () => {
  if (exportingTeamSettlements.value) return
  exportingTeamSettlements.value = true
  try {
    const blob = await exportTeamTailSettlementsCsv(batchId)
    saveBlob(blob, `${batch.value.batchNo || '结算批次'}_团队尾款结算明细.csv`)
  } catch (error) {
    showSettlementError(error, '导出团队尾款结算明细失败')
  } finally {
    exportingTeamSettlements.value = false
  }
}

/** 仅 draft/confirmed 可调整金额；已打款/已结案禁止 */
const canAdjustSettlement = (row: TeamTailSettlementRecord): boolean =>
  row.status === 'draft' || row.status === 'confirmed'

const openAdjustSettlement = (row: TeamTailSettlementRecord) => {
  adjustTarget.value = row
  adjustVisible.value = true
}

const handleAdjustSuccess = async () => {
  await loadTeamTailSettlements()
  if (settlementDetailVisible.value && settlementDetail.value) {
    settlementDetail.value = await fetchTeamTailSettlementDetail(
      settlementDetail.value.settlement.id
    )
  }
}

/** 当前生效凭证；兼容历史数据：voucherId 为空时退回最后一张 */
const currentTeamVoucher = (
  row: TeamTailSettlementRecord
): TeamTailSettlementVoucherRecord | undefined =>
  row.vouchers?.find((voucher) => voucher.id === row.voucherId) ||
  row.vouchers?.[row.vouchers.length - 1]

const currentTeamVoucherId = (row: TeamTailSettlementRecord): string =>
  currentTeamVoucher(row)?.id || ''

/** 已打款/无需打款后不允许再上传；其余状态可上传或替换 */
const canUploadTeamVoucher = (row: TeamTailSettlementRecord): boolean =>
  row.status !== 'paid' && row.status !== 'no_payment'

const handleTeamVoucherUpload = async (row: TeamTailSettlementRecord, event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || teamVoucherUploadingId.value) return
  if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.type)) {
    ElMessage.warning('仅支持 JPG / PNG / WEBP / PDF 格式')
    return
  }
  if (file.size > 10 * 1024 * 1024) {
    ElMessage.warning('凭证文件不能超过 10MB')
    return
  }
  teamVoucherUploadingId.value = row.id
  try {
    await uploadTeamTailVoucher(row.id, file)
    ElMessage.success(`${row.settlementNo} 凭证已${currentTeamVoucher(row) ? '替换' : '上传'}`)
    await loadTeamTailSettlements()
    if (settlementDetailVisible.value && settlementDetail.value?.settlement.id === row.id) {
      settlementDetail.value = await fetchTeamTailSettlementDetail(row.id)
    }
  } catch (error) {
    showSettlementError(error, '凭证上传失败', 'voucher')
  } finally {
    teamVoucherUploadingId.value = ''
  }
}

const handleTeamVoucherDownload = async (voucher: TeamTailSettlementVoucherRecord) => {
  if (teamVoucherDownloadingId.value) return
  teamVoucherDownloadingId.value = voucher.id
  try {
    const blob = await downloadVoucher(voucher.id)
    saveBlob(blob, voucher.fileName || '凭证')
  } catch (error) {
    showSettlementError(error, '凭证下载失败')
  } finally {
    teamVoucherDownloadingId.value = ''
  }
}

const handleViewSettlementDetail = async (row: TeamTailSettlementRecord) => {
  settlementDetailVisible.value = true
  settlementDetailLoading.value = true
  settlementDetail.value = null
  try {
    settlementDetail.value = await fetchTeamTailSettlementDetail(row.id)
  } catch (error) {
    showSettlementError(error, '获取快照明细失败')
  } finally {
    settlementDetailLoading.value = false
  }
}

/** 详情弹窗导出：复用批次订单级明细接口，按当前团队过滤（含团队小计、不含全批合计） */
const handleExportSettlementDetail = async () => {
  if (exportingSettlementDetail.value || !settlementDetail.value) return
  exportingSettlementDetail.value = true
  try {
    const { id, settlementNo, teamNameSnapshot } = settlementDetail.value.settlement
    const blob = await exportTeamTailSettlementsCsv(batchId, id)
    const safeTeam = (teamNameSnapshot || '团队').replace(/[\\/:*?"<>|]/g, '_')
    saveBlob(blob, `${settlementNo || '团队尾款'}_${safeTeam}_明细.csv`)
  } catch (error) {
    showSettlementError(error, '导出团队尾款明细失败')
  } finally {
    exportingSettlementDetail.value = false
  }
}

const goBack = () => {
  router.push('/settlements')
}

const canPay = (item: SettlementItem): boolean =>
  !isManagerOnly.value &&
  ['pending', 'failed'].includes(item.status) &&
  canRegisterPayout(batch.value?.status || '') &&
  remainingCents(item) > 0

const openPayDialog = (item: SettlementItem) => {
  payingItem.value = item
  payVisible.value = true
}

const handleVoucherUploaded = (voucherId: string) => {
  if (!voucherId) return
  fetchDetail()
}

const handleExport = async () => {
  if (exporting.value) return
  exporting.value = true
  try {
    const blob = await exportBatchCsv(batchId)
    saveBlob(blob, `${batch.value.batchNo || '结算批次'}_对账单.csv`)
  } catch (error) {
    showSettlementError(error, '导出对账单失败')
  } finally {
    exporting.value = false
  }
}

/** 复核收款：二次确认；驳回需填写原因 */
const handleReview = async (action: 'approve' | 'reject') => {
  try {
    if (action === 'approve') {
      await ElMessageBox.confirm(
        isManagerOnly.value
          ? `确认已收到 ${batch.value.managerNameSnapshot || '该经理'} 的款项 ${formatCentsWithSymbol(batch.value.totalPayableCents)}？确认后批次完成。`
          : `确认已收到 ${batch.value.managerNameSnapshot || '该经理'} 的款项 ${formatCentsWithSymbol(batch.value.totalPayableCents)}？确认后批次进入「已收款」，可登记打款。`,
        '复核通过',
        { type: 'warning', confirmButtonText: '确认收款', cancelButtonText: '取消' }
      )
      await reviewFunding(batchId, 'approve', '')
      ElMessage.success('已确认收款')
    } else {
      const { value } = await ElMessageBox.prompt('请填写驳回原因（经理可在批次详情看到）', '驳回付款', {
        type: 'warning',
        confirmButtonText: '确认驳回',
        cancelButtonText: '取消',
        inputValidator: (input: string) => (input && input.trim().length >= 2 ? true : '请填写至少 2 个字的驳回原因'),
      })
      await reviewFunding(batchId, 'reject', String(value || '').trim())
      ElMessage.success('已驳回，批次退回待付款')
    }
    fetchDetail()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    showSettlementError(error, '复核操作失败')
  }
}

/** 确认到账：二次确认后订单转 settled */
const handleConfirmItem = async (item: SettlementItem) => {
  try {
    await ElMessageBox.confirm(
      `确认 ${item.payeeNameSnapshot || '该推广者'} 已收到 ${formatCentsWithSymbol(item.paidAmountCents)}？确认后该笔订单转为「已结算」，不可撤销。`,
      '确认到账',
      { type: 'warning', confirmButtonText: '确认到账', cancelButtonText: '取消' }
    )
    await confirmItem(item.id)
    ElMessage.success('到账确认成功')
    fetchDetail()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    showSettlementError(error, '确认到账失败', 'confirm')
  }
}

onMounted(() => {
  if (!batchId) {
    ElMessage.error('缺少批次 ID')
    router.replace('/settlements')
    return
  }
  fetchDetail()
})
</script>

<style lang="scss" scoped>
.settlement-admin-detail {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px;
}

.detail-loading {
  min-height: 240px;
}

.detail-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.detail-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;

  h3 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
    color: #303133;
  }

  p {
    margin: 2px 0 0;
    font-size: 12px;
    color: #909399;
  }
}

.detail-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.detail-card {
  padding: 14px;
  background: #ffffff;
  border: 1px solid #ebeef5;
  border-radius: 12px;
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.summary-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.summary-label {
  font-size: 12px;
  color: #909399;
}

.summary-value {
  font-size: 17px;
  color: #303133;
  font-variant-numeric: tabular-nums;
}

.summary-lines {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 16px;
  padding-top: 12px;
  margin-top: 12px;
  border-top: 1px dashed #ebeef5;

  p {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    margin: 0;
    font-size: 13px;
    color: #909399;
  }

  strong {
    max-width: 65%;
    overflow: hidden;
    font-weight: 500;
    color: #303133;
    text-align: right;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 10px;

  h4 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    color: #303133;
  }
}

.section-tip {
  font-size: 12px;
  color: #909399;
}

.voucher-upload {
  padding-top: 10px;
  margin-top: 10px;
  border-top: 1px dashed #ebeef5;
}

.team-voucher-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  align-items: flex-start;
  min-width: 0;
}

.team-voucher-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.team-voucher-upload {
  display: inline-flex;
  padding: 1px 6px;
  font-size: 12px;
  color: #409eff;
  cursor: pointer;
  border: 1px dashed #c0c4cc;
  border-radius: 4px;

  input {
    display: none;
  }

  &:hover {
    border-color: #409eff;
  }

  &.is-disabled {
    color: #909399;
    cursor: not-allowed;
  }
}

.amount {
  font-variant-numeric: tabular-nums;
}

.time-cell {
  display: flex;
  flex-direction: column;
  font-size: 12px;
  line-height: 1.5;
  color: #606266;
}

.table-empty {
  color: #c0c4cc;
}

.section-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.batch-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  margin-bottom: 10px;
  background: #f5f7fa;
  border-radius: 8px;
}

.batch-tip {
  margin-right: 4px;
  font-size: 12px;
  color: #606266;
}

.preview-summary {
  margin-bottom: 12px;
}

.net-negative {
  color: #f56c6c;
}

.net-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  font-variant-numeric: tabular-nums;
}

.preview-expand {
  padding: 8px 12px;
  background: #fafafa;
}

.preview-note {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;
}

.detail-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 12px 0 8px;

  .preview-note {
    margin: 0;
  }
}

.carryover-tag {
  margin-top: 4px;
}

.carryover-alert {
  margin-bottom: 12px;
}

.carryover-health-alert {
  margin-bottom: 12px;
}

.carryover-health-item {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.6;
}

.voucher-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.voucher-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  background: #fafafa;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}

.voucher-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 4px;
}

.voucher-name {
  overflow: hidden;
  font-size: 13px;
  color: #303133;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.voucher-time {
  font-size: 12px;
  color: #909399;
}
</style>
