import type {
  AdjustTeamTailSettlementResult,
  ConfirmTeamTailSettlementResult,
  GenerateTeamTailSettlementsResult,
  PayTeamTailSettlementResult,
  ReopenTeamTailSettlementResult,
  SettlementReconciliationParams,
  SettlementVoucherRow,
  TeamTailBackfillPreview,
  TeamTailCarryoverHealthResult,
  TeamTailPreviewResult,
  TeamTailSettlementDetail,
  TeamTailSettlementRecord,
} from '../data/index.js'
import { SettlementBatchWriter } from './settlement/SettlementBatchWriter.js'
import { SettlementPayout } from './settlement/SettlementPayout.js'
import { TeamTailSettlement } from './settlement/TeamTailSettlement.js'
import type {
  BatchListQuery,
  CandidateQuery,
  CommissionPaidBatchItemQuery,
  CommissionPaidBatchQuery,
  CreateBatchInput,
  FundingInput,
  ItemListQuery,
  PayItemInput,
  SettlementOperator,
  UploadVoucherInput,
} from './settlement/shared.js'

export {
  BATCH_STATUS,
  ITEM_STATUS,
  MAX_BATCH_ITEMS,
  MAX_TEAM_TAIL_BATCH,
  MAX_TEAM_TAIL_EXPORT_ROWS,
  buildProductOptionText,
  computeCreateRequestHash,
} from './settlement/shared.js'
export type {
  BatchListQuery,
  CandidateQuery,
  CommissionPaidBatchItemQuery,
  CommissionPaidBatchQuery,
  CreateBatchInput,
  FundingInput,
  ItemListQuery,
  PayItemInput,
  SettlementOperator,
  UploadVoucherInput,
} from './settlement/shared.js'

/**
 * 结算服务门面：对外方法与签名保持不变，内部按侧拆到三个模块
 * - SettlementBatchWriter：建批、登记付款、平台复核、经理撤销（写侧）
 * - SettlementPayout：批次/明细读取、明细打款与确认、凭证、导出、平台应付聚合（读侧 + 明细资金动作）
 * - TeamTailSettlement：团队尾款预览/生成/确认/打款/退回/调整/批量/导出/凭证（尾款侧）
 */
export class SettlementService {
  private readonly payout: SettlementPayout
  private readonly batchWriter: SettlementBatchWriter
  private readonly teamTail: TeamTailSettlement

  constructor() {
    this.payout = new SettlementPayout()
    this.batchWriter = new SettlementBatchWriter(this.payout)
    this.teamTail = new TeamTailSettlement()
  }

  async getCandidates(
    query: CandidateQuery,
    operator: SettlementOperator
  ): Promise<{ list: Record<string, unknown>[]; total: number }> {
    return this.batchWriter.getCandidates(query, operator)
  }

  async createBatch(
    input: CreateBatchInput,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.batchWriter.createBatch(input, operator)
  }

  async listBatches(
    query: BatchListQuery,
    operator: SettlementOperator
  ): Promise<{ list: Record<string, unknown>[]; total: number; page: number; pageSize: number }> {
    return this.payout.listBatches(query, operator)
  }

  async getBatchDetail(
    batchId: string,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.payout.getBatchDetail(batchId, operator)
  }

  async registerFunding(
    batchId: string,
    input: FundingInput,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.batchWriter.registerFunding(batchId, input, operator)
  }

  async reviewFunding(
    batchId: string,
    action: 'approve' | 'reject',
    remark: string,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.batchWriter.reviewFunding(batchId, action, remark, operator)
  }

  async cancelBatch(
    batchId: string,
    reason: string,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.batchWriter.cancelBatch(batchId, reason, operator)
  }

  async payItem(
    itemId: string,
    input: PayItemInput,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.payout.payItem(itemId, input, operator)
  }

  async confirmItem(
    itemId: string,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.payout.confirmItem(itemId, operator)
  }

  async listItems(
    query: ItemListQuery,
    operator: SettlementOperator
  ): Promise<{ list: Record<string, unknown>[]; total: number; page: number; pageSize: number }> {
    return this.payout.listItems(query, operator)
  }

  async uploadVoucher(
    batchId: string,
    input: UploadVoucherInput,
    operator: SettlementOperator
  ): Promise<{ voucher: Record<string, unknown>; reused: boolean }> {
    return this.payout.uploadVoucher(batchId, input, operator)
  }

  async getVoucherForDownload(
    voucherId: string,
    operator: SettlementOperator
  ): Promise<SettlementVoucherRow> {
    return this.payout.getVoucherForDownload(voucherId, operator)
  }

  async exportBatchCsv(batchId: string, operator: SettlementOperator): Promise<string> {
    return this.payout.exportBatchCsv(batchId, operator)
  }

  async exportItemsCsv(
    query: ItemListQuery,
    operator: SettlementOperator
  ): Promise<AsyncIterable<string>> {
    return this.payout.exportItemsCsv(query, operator)
  }

  async getTeamTailPreview(
    batchId: string,
    operator: SettlementOperator
  ): Promise<TeamTailPreviewResult> {
    return this.teamTail.getTeamTailPreview(batchId, operator)
  }

  async getTeamTailBackfillPreview(
    batchId: string,
    operator: SettlementOperator
  ): Promise<TeamTailBackfillPreview> {
    return this.teamTail.getTeamTailBackfillPreview(batchId, operator)
  }

  async getTeamTailCarryoverHealth(
    batchId: string,
    operator: SettlementOperator
  ): Promise<TeamTailCarryoverHealthResult> {
    return this.teamTail.getTeamTailCarryoverHealth(batchId, operator)
  }

  async exportTeamTailPreviewCsv(
    batchId: string,
    operator: SettlementOperator
  ): Promise<string> {
    return this.teamTail.exportTeamTailPreviewCsv(batchId, operator)
  }

  async generateTeamTailSettlements(
    batchId: string,
    operator: SettlementOperator
  ): Promise<GenerateTeamTailSettlementsResult> {
    return this.teamTail.generateTeamTailSettlements(batchId, operator)
  }

  async listTeamTailSettlements(
    batchId: string,
    operator: SettlementOperator
  ): Promise<TeamTailSettlementRecord[]> {
    return this.teamTail.listTeamTailSettlements(batchId, operator)
  }

  async getTeamTailSettlementDetail(
    id: string,
    operator: SettlementOperator
  ): Promise<TeamTailSettlementDetail> {
    return this.teamTail.getTeamTailSettlementDetail(id, operator)
  }

  async recalculateTeamTailSettlement(
    id: string,
    reason: string,
    operator: SettlementOperator
  ): Promise<TeamTailSettlementRecord> {
    return this.teamTail.recalculateTeamTailSettlement(id, reason, operator)
  }

  async confirmTeamTailSettlement(
    id: string,
    input: { remark?: string; carryoverMemo?: string },
    operator: SettlementOperator
  ): Promise<Extract<ConfirmTeamTailSettlementResult, { ok: true }>> {
    return this.teamTail.confirmTeamTailSettlement(id, input, operator)
  }

  async payTeamTailSettlement(
    id: string,
    input: { amountCents: number; voucherId?: string; voucherNo?: string; remark?: string },
    operator: SettlementOperator
  ): Promise<Extract<PayTeamTailSettlementResult, { ok: true }>> {
    return this.teamTail.payTeamTailSettlement(id, input, operator)
  }

  async reopenTeamTailSettlement(
    id: string,
    input: { reason: string },
    operator: SettlementOperator
  ): Promise<Extract<ReopenTeamTailSettlementResult, { ok: true }>> {
    return this.teamTail.reopenTeamTailSettlement(id, input, operator)
  }

  async adjustTeamTailSettlement(
    id: string,
    input: { netAmountCents: number; reason: string },
    operator: SettlementOperator
  ): Promise<Extract<AdjustTeamTailSettlementResult, { ok: true }>> {
    return this.teamTail.adjustTeamTailSettlement(id, input, operator)
  }

  async batchConfirmTeamTailSettlements(
    batchId: string,
    input: { ids: string[]; remark?: string; carryoverMemo?: string },
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.teamTail.batchConfirmTeamTailSettlements(batchId, input, operator)
  }

  async batchPayTeamTailSettlements(
    batchId: string,
    input: {
      items: Array<{
        id: string
        amountCents: number
        voucherId?: string
        voucherNo?: string
        remark?: string
      }>
      remark?: string
    },
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.teamTail.batchPayTeamTailSettlements(batchId, input, operator)
  }

  async exportTeamTailSettlementsCsv(
    batchId: string,
    operator: SettlementOperator,
    options: { settlementId?: string } = {}
  ): Promise<string> {
    return this.teamTail.exportTeamTailSettlementsCsv(batchId, operator, options)
  }

  async uploadTeamTailSettlementVoucher(
    id: string,
    input: Omit<UploadVoucherInput, 'scope' | 'itemId'>,
    operator: SettlementOperator
  ): Promise<{ voucher: Record<string, unknown>; reused: boolean }> {
    return this.teamTail.uploadTeamTailSettlementVoucher(id, input, operator)
  }

  async listCommissionPaidBatches(
    query: CommissionPaidBatchQuery,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.payout.listCommissionPaidBatches(query, operator)
  }

  async listCommissionPaidBatchItems(
    query: CommissionPaidBatchItemQuery,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.payout.listCommissionPaidBatchItems(query, operator)
  }

  async exportCommissionPaidBatchCsv(
    query: CommissionPaidBatchItemQuery,
    operator: SettlementOperator
  ): Promise<string> {
    return this.payout.exportCommissionPaidBatchCsv(query, operator)
  }

  async getReconciliation(
    params: SettlementReconciliationParams,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    return this.payout.getReconciliation(params, operator)
  }
}

export const settlementService = new SettlementService()
