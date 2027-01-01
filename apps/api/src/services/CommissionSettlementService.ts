import { AppError, ErrorCode, HttpStatus, throwBadRequest, throwConflict, throwNotFound } from '@promo/shared'
import type {
  CommissionSettlementDetail,
  CommissionSettlementListResult,
  CommissionSettlementReport,
  CommissionSettlementReportFilters,
  CommissionSettlementVoucherView,
  OffsetSettlementResult,
  PrepayRefundTask,
  PrepayRefundTaskListResult,
  ReverseSettlementResult,
} from '@promo/shared'
import {
  batchMarkPrepayPaidTx,
  cancelPrepaySettlementTx,
  insertCommissionVoucher,
  listCommissionSettlements,
  markOrderReceivedTx,
  markSettlementPaidTx,
  offsetSettlementTx,
  readPrepayRefundTasks,
  registerPrepayRefundTx,
  reverseSettlementTx,
  readCommissionOperationsBySettlementIds,
  readCommissionSettlementDetailData,
  readCommissionSettlementReport,
  readCommissionSettlementsByOrderId,
  readCommissionSnapshotByOrderId,
  readCommissionSummariesByOrderIds,
  readCommissionVoucherById,
  restorePrepaySettlementTx,
  readOrder,
  countOrdersInCompoundWindow,
  derivePrepayState,
  type CommissionOperationRow,
  type CommissionSettlementDetailData,
  type CommissionSettlementListFilters,
  type CommissionSettlementRow,
  type CommissionVoucherRow,
  type BatchPrepayPaidResult,
  type MarkOrderReceivedResult,
  type MarkSettlementPaidResult,
  type OffsetSettlementTxResult,
  type PrepayRefundTaskFilters,
  type PrepayRefundTaskRow,
  type ReverseSettlementTxResult,
  type PrepayView,
  type SettlementStageActionResult,
} from '../data/index.js'
import { formatMySQLDateTime } from '../data/utils.js'
import { BATCH_PAYOUT_GATE_MESSAGES } from '../data/settlementPayoutGate.js'
import { maskPhone } from '../utils/phone.js'
import logger from '../utils/logger.js'
import { COMPOUND_DEDUPE_WINDOW_SECONDS } from '../utils/orderDedupe.js'
import { queueSettlementPaidNotifications } from './NotificationService.js'
import { buildPrepayBatchNo } from './paymentBatchNo.js'

/**
 * 佣金分阶段结算业务层（M2：快照 + 预付；M3：尾款 + settled 语义）。
 * 结算单状态由操作流水推导，本服务负责把数据层结果翻译成对外结构。
 */

export interface CommissionActor {
  id: string
  name: string
  role: string
  ip: string
  userAgent: string
}

export interface MarkReceivedResponse {
  orderId: string
  received: boolean
  receivedAt: string | null
  receivedByName: string
  prepay: PrepayView | null
  prepaySkipReason?: string
}

export interface CommissionSettlementView {
  settlementId: string
  settleStage: string
  amountCents: number
  status: string
  idempotencyKey: string
  productNameSnapshot: string
  createAt: string
  operations: Array<{
    action: string
    amountCents: number
    operatorId: string
    operatorName: string
    operatorRole: string
    ip: string
    createdAt: string
    remark: string
  }>
}

export interface OrderCommissionState {
  orderId: string
  snapshot: {
    productPriceCents: number
    prepayRatio: number | null
    prepayAmountCents: number
    tailAmountCents: number
  } | null
  prepayStatus: PrepayView['status'] | null
  settlements: CommissionSettlementView[]
}

function toDateTime(value: unknown): string {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? '' : formatMySQLDateTime(date) || ''
}

function deriveStatus(row: CommissionSettlementRow, actions: string[]): string {
  if (row.settleStage === 'reversal') return row.offsetOrderId ? 'offset' : 'reversed'
  return derivePrepayState(actions)
}

function toPrepayRefundTaskView(
  row: PrepayRefundTaskRow & {
    payeeName?: string
    payeePhone?: string
    payeeAccount?: string
    productName?: string
  }
): PrepayRefundTask {
  return {
    id: row.id,
    orderId: row.orderId,
    settlementId: row.settlementId || '',
    amountCents: Number(row.amountCents) || 0,
    status: row.status === 'refunded' ? 'refunded' : row.status === 'offset' ? 'offset' : 'pending',
    reason: row.reason || '',
    source: row.source || '',
    refundId: row.refundId || '',
    refundNo: row.refundNo || '',
    handledBy: row.handledBy || '',
    handledAt: toDateTime(row.handledAt),
    handledRemark: row.handledRemark || '',
    teamSettlementId: row.teamSettlementId || '',
    createdBy: row.createdBy || '',
    createdAt: toDateTime(row.createdAt),
    payeeName: row.payeeName || '',
    payeePhone: maskPhone(row.payeePhone),
    payeeAccount: row.payeeAccount || '',
    productName: row.productName || '',
  }
}

export class CommissionSettlementService {
  /**
   * 标记/取消已收单，并按快照生成或作废预付流水。
   * 已打款后取消会被拒绝（409），其余情况重复调用保持幂等。
   * remark：标记已收单时同事务写入订单备注；不传表示不改备注。
   */
  async markOrderReceived(
    orderId: string,
    received: boolean,
    actor: CommissionActor,
    remark?: string
  ): Promise<MarkReceivedResponse> {
    const result: MarkOrderReceivedResult = await markOrderReceivedTx({
      orderId,
      received,
      remark,
      adminId: actor.id,
      adminName: actor.name,
      operatorRole: actor.role,
      ip: actor.ip,
      userAgent: actor.userAgent,
    })

    if (!result.ok) {
      if (result.reason === 'PREPAY_ALREADY_PAID') {
        throwConflict('预付佣金已打款或已冲正/抵扣，无法取消收单')
      }
      throwNotFound('订单不存在或不可标记')
    }

    // 2.2：复合码订单在结算侧做重复单告警（不阻断业务）
    if (result.received) {
      await this.warnIfDuplicateCompoundOrder(orderId)
    }

    return {
      orderId,
      received: result.received,
      receivedAt: result.receivedAt,
      receivedByName: result.receivedByName,
      prepay: result.prepay,
      ...(result.skipReason ? { prepaySkipReason: result.skipReason } : {}),
    }
  }

  /**
   * 复合码订单重复单告警：同账号 + 同产品 + 同选项 + 同客户（姓名 + 手机号）
   * 在 180 秒窗口内还有其它待审核订单时记警告。
   * 只告警不阻断；不同客户在窗口内连下多单属正常场景，不告警。
   */
  private async warnIfDuplicateCompoundOrder(orderId: string): Promise<void> {
    try {
      const order = await readOrder(orderId)
      if (!order?.isCompoundCode) return
      const duplicates = await countOrdersInCompoundWindow({
        userId: order.userId,
        productId: order.productId,
        optionLabel: order.optionLabel || '',
        userName: order.userName || '',
        userPhone: order.userPhone || '',
        withinSeconds: COMPOUND_DEDUPE_WINDOW_SECONDS,
        excludeOrderId: order.id,
      })
      if (duplicates > 0) {
        logger.warn('[结算告警] 复合码订单疑似重复，请核对', {
          orderId: order.id,
          userId: order.userId,
          productId: order.productId,
          optionLabel: order.optionLabel,
          duplicates,
        })
      }
    } catch (error) {
      logger.warn('[结算告警] 复合码重复单检查失败', {
        orderId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  /**
   * 管理端预付款退款任务列表：审核驳回时自动生成，待退款任务在此核销。
   */
  async listPrepayRefunds(filters: PrepayRefundTaskFilters): Promise<PrepayRefundTaskListResult> {
    const result = await readPrepayRefundTasks(filters)
    return {
      ...result,
      list: result.list.map((row) => toPrepayRefundTaskView(row)),
    }
  }

  /**
   * 登记预付款退款：写退款事实并把任务置为已退款。
   * 重复登记、退款单号重复都会返回明确错误。
   */
  async registerPrepayRefund(
    taskId: string,
    input: { refundNo: string; refundedAt: string; remark: string },
    actor: CommissionActor
  ): Promise<PrepayRefundTask> {
    if (!taskId) throwBadRequest('退款任务号不能为空')
    if (!input.refundNo) throwBadRequest('请填写退款单号')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.refundedAt)) throwBadRequest('退款时间格式应为 YYYY-MM-DD')

    const result = await registerPrepayRefundTx({
      taskId,
      refundNo: input.refundNo,
      refundedAt: input.refundedAt,
      remark: input.remark,
      adminId: actor.id,
      adminName: actor.name,
      operatorRole: actor.role,
      ip: actor.ip,
      userAgent: actor.userAgent,
    })

    if (!result.ok) {
      switch (result.reason) {
        case 'TASK_NOT_FOUND':
          return throwNotFound('退款任务不存在')
        case 'ALREADY_REFUNDED':
          return throwConflict('该退款任务已核销，请勿重复登记')
        case 'ALREADY_OFFSET':
          return throwConflict('该退款任务已随团队尾款结算抵扣，请勿重复登记')
        case 'REFUND_NO_EXISTS':
          return throwConflict('退款单号已存在，请核对后重试')
      }
    }

    return toPrepayRefundTaskView(result.task)
  }

  /** 批量读取订单佣金阶段摘要，供列表展示 */
  async getOrderSummaries(orderIds: string[]) {
    return readCommissionSummariesByOrderIds(orderIds)
  }

  /** 按订单读取佣金快照、结算流水与操作轨迹，供后续里程碑与排查复用 */
  async getOrderState(orderId: string): Promise<OrderCommissionState> {
    const [snapshot, settlements] = await Promise.all([
      readCommissionSnapshotByOrderId(orderId),
      readCommissionSettlementsByOrderId(orderId),
    ])

    const operations = await readCommissionOperationsBySettlementIds(settlements.map((row) => row.id))
    const operationsBySettlement = new Map<string, CommissionOperationRow[]>()
    for (const operation of operations) {
      const list = operationsBySettlement.get(operation.settlementId) || []
      list.push(operation)
      operationsBySettlement.set(operation.settlementId, list)
    }

    const views: CommissionSettlementView[] = settlements.map((row) => {
      const rowOperations = operationsBySettlement.get(row.id) || []
      return {
        settlementId: row.id,
        settleStage: row.settleStage,
        amountCents: Number(row.amountCents) || 0,
        status: deriveStatus(row, rowOperations.map((operation) => operation.action)),
        idempotencyKey: row.idempotencyKey,
        productNameSnapshot: row.productNameSnapshot,
        createAt: toDateTime(row.createdAt),
        operations: rowOperations.map((operation) => ({
          action: operation.action,
          amountCents: Number(operation.amountCents) || 0,
          operatorId: operation.operatorId,
          operatorName: operation.operatorName,
          operatorRole: operation.operatorRole,
          ip: operation.ip,
          createdAt: toDateTime(operation.createdAt),
          remark: operation.remark,
        })),
      }
    })

    const prepay = views.find((view) => view.settleStage === 'prepay')
    return {
      orderId,
      snapshot: snapshot
        ? {
            productPriceCents: Number(snapshot.productPriceCents) || 0,
            prepayRatio: snapshot.prepayRatio === null ? null : Number(snapshot.prepayRatio),
            prepayAmountCents: Number(snapshot.prepayAmountCents) || 0,
            tailAmountCents: Number(snapshot.tailAmountCents) || 0,
          }
        : null,
      prepayStatus: (prepay?.status as PrepayView['status'] | undefined) || null,
      settlements: views,
    }
  }

  /** 核销列表：阶段/状态/关键词/日期筛选与分页均下沉到数据层 */
  async listSettlements(
    filters: CommissionSettlementListFilters
  ): Promise<CommissionSettlementListResult> {
    const result = await listCommissionSettlements(filters)
    return {
      ...result,
      list: result.list.map((row) => ({
        ...row,
        payeePhoneSnapshot: maskPhone(row.payeePhoneSnapshot),
      })),
    }
  }

  /** 净额报表：按阶段/关键词/日期汇总各状态金额，退款登记独立口径 */
  async getSettlementReport(filters: CommissionSettlementReportFilters): Promise<CommissionSettlementReport> {
    return readCommissionSettlementReport(filters)
  }

  /** 核销详情：结算单 + 订单 + 快照 + 动作轨迹 + 凭证 */
  async getSettlementDetail(settlementId: string): Promise<CommissionSettlementDetail> {
    const data = await readCommissionSettlementDetailData(settlementId)
    if (!data) throwNotFound('结算单不存在')
    return mapSettlementDetail(data)
  }

  /**
   * 标记预付/尾款已打款（重复打款直接拒绝，防止资金风险）。
   * 打款成功后由数据层同步订单 settled。
   */
  async markSettlementPaid(
    settlementId: string,
    payload: { remark?: string; voucherId?: string },
    actor: CommissionActor
  ): Promise<{
    settlementId: string
    orderId: string
    settleStage: 'prepay' | 'tail'
    status: 'paid'
    paidAt: string
    settled: boolean
  }> {
    const result: MarkSettlementPaidResult = await markSettlementPaidTx({
      settlementId,
      voucherId: (payload.voucherId || '').trim(),
      remark: (payload.remark || '').trim().slice(0, 500),
      adminId: actor.id,
      adminName: actor.name,
      operatorRole: actor.role,
      ip: actor.ip,
      userAgent: actor.userAgent,
    })

    if (!result.ok) {
      switch (result.reason) {
        case 'SETTLEMENT_NOT_FOUND':
          return throwNotFound('结算单不存在')
        case 'ORDER_NOT_PAYABLE':
          return throwNotFound('订单不存在或不可核销')
        case 'NOT_PAYABLE_STAGE':
          return throwBadRequest('该流水不支持核销')
        case 'ALREADY_PAID':
          return throwConflict('该笔佣金已标记打款，请勿重复操作')
        case 'SETTLEMENT_CANCELED':
          return throwConflict('该笔佣金已作废，不能打款')
        case 'SETTLEMENT_REVERSED':
          return throwConflict('该笔佣金已退款冲正，不能再次打款')
        case 'SETTLEMENT_OFFSET':
          return throwConflict('该笔佣金已人工抵扣，不能再次打款')
        case 'ORDER_IN_TEAM_SETTLEMENT':
          return throwConflict('该订单尾款已进入团队尾款结算单，请到团队结算单打款')
        case 'BATCH_MISSING':
        case 'BATCH_NOT_REVIEWED':
        case 'BATCH_FUNDING_NOT_CONFIRMED':
          // 尾款双重前置（§12.7）：返回体带批次定位与缺失条件，便于前端提示与运营核查
          throw new AppError(
            BATCH_PAYOUT_GATE_MESSAGES[result.reason],
            ErrorCode.CONFLICT,
            HttpStatus.CONFLICT,
            {
              reason: result.reason,
              batchId: result.batchId || '',
              batchNo: result.batchNo || '',
              missingConditions: result.missingConditions || [],
            }
          )
        case 'VOUCHER_NOT_FOUND':
          return throwBadRequest('凭证不存在或不属于该结算单')
        default:
          return throwConflict('结算单状态已变化，请刷新后重试')
      }
    }

    // 资金已落库提交：异步写用户端通知，失败只记日志，不影响打款结果
    queueSettlementPaidNotifications([result.settlementId], {
      prepayBatchNo:
        result.settleStage === 'prepay'
          ? buildPrepayBatchNo({
              paidAt: result.paidAt,
              mode: 'single',
              operatorId: actor.id,
            })
          : undefined,
    })

    return {
      settlementId: result.settlementId,
      orderId: result.orderId,
      settleStage: result.settleStage,
      status: result.status,
      paidAt: result.paidAt,
      settled: result.settled,
    }
  }

  /**
   * 每日收单：按「日期 + 团队（可选渠道经理）」批量标记预付已打款。
   * 逐笔复用单条 mark-paid 的校验与操作人留痕，全部动作在同一事务内完成。
   */
  async batchMarkPrepayPaid(
    payload: { date: string; teamName: string; managerId?: string },
    actor: CommissionActor
  ): Promise<BatchPrepayPaidResult> {
    const result = await batchMarkPrepayPaidTx({
      date: payload.date,
      teamName: payload.teamName,
      managerId: payload.managerId || '',
      remark: `每日收单批量打款：${payload.date} ${payload.teamName || '未归属团队'}`.slice(0, 500),
      adminId: actor.id,
      adminName: actor.name,
      operatorRole: actor.role,
      ip: actor.ip,
      userAgent: actor.userAgent,
    })

    // 只对本次真正打款成功的流水发通知：跳过（已打款/作废/冲正/抵扣）不再重复提醒
    if (result.paidCount > 0) {
      queueSettlementPaidNotifications(
        result.paid.map((item) => item.settlementId),
        {
          prepayBatchNo: buildPrepayBatchNo({
            paidAt: payload.date,
            mode: 'batch',
            operatorId: actor.id,
            managerId: payload.managerId || '',
            teamName: payload.teamName || '',
          }),
        }
      )
    }
    return result
  }

  /** 取消（作废）预付结算单：仅未打款、订单未确认完成时允许 */
  async cancelPrepay(
    settlementId: string,
    remark: string,
    actor: CommissionActor
  ): Promise<{ settlementId: string; orderId: string; status: string; changed: boolean }> {
    const result: SettlementStageActionResult = await cancelPrepaySettlementTx({
      settlementId,
      remark: remark.trim().slice(0, 500),
      adminId: actor.id,
      adminName: actor.name,
      operatorRole: actor.role,
      ip: actor.ip,
      userAgent: actor.userAgent,
    })
    return mapStageActionResult(result)
  }

  /** 恢复被取消的预付结算单：仅未打款时允许 */
  async restorePrepay(
    settlementId: string,
    remark: string,
    actor: CommissionActor
  ): Promise<{ settlementId: string; orderId: string; status: string; changed: boolean }> {
    const result: SettlementStageActionResult = await restorePrepaySettlementTx({
      settlementId,
      remark: remark.trim().slice(0, 500),
      adminId: actor.id,
      adminName: actor.name,
      operatorRole: actor.role,
      ip: actor.ip,
      userAgent: actor.userAgent,
    })
    return mapStageActionResult(result)
  }

  /** 人工登记退款：已打款佣金整额冲正，待打款尾款直接作废 */
  async reverseSettlement(
    settlementId: string,
    payload: { refundNo: string; amountCents: number; refundedAt: string; remark?: string },
    actor: CommissionActor
  ): Promise<ReverseSettlementResult> {
    const refundNo = (payload.refundNo || '').trim()
    if (!refundNo) throwBadRequest('退款单号不能为空')
    if (refundNo.length > 100) throwBadRequest('退款单号不能超过 100 个字符')
    if (!Number.isSafeInteger(payload.amountCents) || payload.amountCents <= 0) {
      throwBadRequest('退款金额必须为正整数分')
    }
    const refundedAt = formatMySQLDateTime(payload.refundedAt)
    if (!refundedAt) throwBadRequest('退款时间格式不正确')

    const result: ReverseSettlementTxResult = await reverseSettlementTx({
      settlementId,
      refundNo,
      amountCents: payload.amountCents,
      refundedAt,
      remark: (payload.remark || '').trim().slice(0, 500),
      adminId: actor.id,
      adminName: actor.name,
      operatorRole: actor.role,
      ip: actor.ip,
      userAgent: actor.userAgent,
    })

    if (!result.ok) {
      switch (result.reason) {
        case 'SETTLEMENT_NOT_FOUND':
          return throwNotFound('结算单不存在')
        case 'ORDER_NOT_PAYABLE':
          return throwNotFound('订单不存在或不可处理退款')
        case 'NOT_PAYABLE_STAGE':
          return throwBadRequest('该流水不支持人工退款')
        case 'SETTLEMENT_NOT_PAID':
          return throwConflict('仅已打款佣金或待打款尾款可以人工退款')
        case 'ALREADY_REVERSED':
          return throwConflict('该笔佣金已退款冲正，请勿重复操作')
        case 'REFUND_NO_EXISTS':
          return throwConflict('退款单号已登记，请勿重复操作')
        default:
          return throwConflict('结算单状态已变化，请刷新后重试')
      }
    }

    return {
      settlementId: result.settlementId,
      orderId: result.orderId,
      status: result.status,
      reversalSettlementId: result.reversalSettlementId,
      refundId: result.refundId,
      refundNo: result.refundNo,
    }
  }

  /** 将一笔待打款佣金整额抵扣到同一收款人的退款欠款订单 */
  async offsetSettlement(
    settlementId: string,
    payload: { offsetOrderId: string; remark?: string },
    actor: CommissionActor
  ): Promise<OffsetSettlementResult> {
    const offsetOrderId = (payload.offsetOrderId || '').trim()
    if (!offsetOrderId) throwBadRequest('欠款订单号不能为空')
    if (offsetOrderId.length > 100) throwBadRequest('欠款订单号不能超过 100 个字符')

    const result: OffsetSettlementTxResult = await offsetSettlementTx({
      settlementId,
      offsetOrderId,
      remark: (payload.remark || '').trim().slice(0, 500),
      adminId: actor.id,
      adminName: actor.name,
      operatorRole: actor.role,
      ip: actor.ip,
      userAgent: actor.userAgent,
    })

    if (!result.ok) {
      switch (result.reason) {
        case 'SETTLEMENT_NOT_FOUND':
          return throwNotFound('结算单不存在')
        case 'ORDER_NOT_PAYABLE':
          return throwNotFound('订单不存在或不可抵扣')
        case 'NOT_PAYABLE_STAGE':
          return throwBadRequest('该流水不支持人工抵扣')
        case 'SETTLEMENT_NOT_PENDING':
          return throwConflict('仅待打款佣金可以人工抵扣')
        case 'ALREADY_OFFSET':
          return throwConflict('该笔佣金已人工抵扣，请勿重复操作')
        case 'OFFSET_ORDER_INVALID':
          return throwBadRequest('欠款订单不能与当前结算订单相同')
        case 'OFFSET_ORDER_NOT_FOUND':
          return throwBadRequest('欠款订单不存在或已删除')
        case 'OFFSET_ORDER_PAYEE_MISMATCH':
          return throwBadRequest('欠款订单下单人手机号与当前收款人不一致')
        case 'OFFSET_ORDER_REFUND_MISSING':
          return throwConflict('欠款订单尚未登记退款，请先完成退款冲正')
        case 'OFFSET_AMOUNT_EXCEEDS_REFUND':
          return throwConflict('抵扣金额超过欠款订单剩余可抵金额')
        default:
          return throwConflict('结算单状态已变化，请刷新后重试')
      }
    }

    return {
      settlementId: result.settlementId,
      orderId: result.orderId,
      status: result.status,
      reversalSettlementId: result.reversalSettlementId,
      offsetOrderId: result.offsetOrderId,
    }
  }

  /** 上传核销凭证：文件已由路由层落到私有目录，这里只做归属校验与落库 */
  async uploadSettlementVoucher(
    settlementId: string,
    file: {
      storageKey: string
      fileName: string
      mime: string
      size: number
      fileHash: string
    },
    actor: CommissionActor
  ): Promise<{ voucher: CommissionSettlementVoucherView; reused: boolean }> {
    const data = await readCommissionSettlementDetailData(settlementId)
    if (!data) throwNotFound('结算单不存在')
    if (data.settlement.reversalOfId) throwBadRequest('冲正流水不支持上传凭证')

    const result = await insertCommissionVoucher({
      settlementId,
      orderId: data.settlement.orderId,
      storageKey: file.storageKey,
      fileHash: file.fileHash,
      fileName: file.fileName,
      mime: file.mime,
      size: file.size,
      uploadedBy: actor.id,
    })
    return { voucher: toVoucherView(result.voucher), reused: result.reused }
  }

  /** 鉴权下载凭证所需的存储信息 */
  async getVoucherForDownload(
    voucherId: string
  ): Promise<{ storageKey: string; fileName: string; mime: string }> {
    const voucher = await readCommissionVoucherById(voucherId)
    if (!voucher) throwNotFound('凭证不存在')
    return {
      storageKey: voucher.storageKey,
      fileName: voucher.fileName,
      mime: voucher.mime,
    }
  }
}

function mapStageActionResult(
  result: SettlementStageActionResult
): { settlementId: string; orderId: string; status: string; changed: boolean } {
  if (!result.ok) {
    switch (result.reason) {
      case 'SETTLEMENT_NOT_FOUND':
        return throwNotFound('结算单不存在')
      case 'ORDER_NOT_PAYABLE':
        return throwNotFound('订单不存在或不可核销')
      case 'NOT_PAYABLE_STAGE':
      case 'ONLY_PREPAY':
        return throwBadRequest('仅支持对预付结算执行该操作')
      case 'ALREADY_PAID':
        return throwConflict('该笔佣金已标记打款，无法取消或恢复')
      case 'SETTLEMENT_REVERSED':
        return throwConflict('该笔佣金已退款冲正，无法取消或恢复')
      case 'SETTLEMENT_OFFSET':
        return throwConflict('该笔佣金已人工抵扣，无法取消或恢复')
      case 'ORDER_COMPLETED':
        return throwConflict('订单已确认完成，不能取消预付')
      default:
        return throwConflict('结算单状态已变化，请刷新后重试')
    }
  }
  return {
    settlementId: result.settlementId,
    orderId: result.orderId,
    status: result.status,
    changed: result.changed,
  }
}

function toVoucherView(row: CommissionVoucherRow): CommissionSettlementVoucherView {
  return {
    id: row.id,
    fileName: row.fileName,
    mime: row.mime,
    size: Number(row.size) || 0,
    uploadedBy: row.uploadedBy,
    uploadedAt: toDateTime(row.uploadedAt),
    fileUrl: row.fileUrl,
  }
}

function mapSettlementDetail(data: CommissionSettlementDetailData): CommissionSettlementDetail {
  const { settlement, order, snapshot } = data
  return {
    settlementId: settlement.id,
    orderId: settlement.orderId,
    settleStage: settlement.settleStage === 'tail' ? 'tail' : 'prepay',
    amountCents: Number(settlement.amountCents) || 0,
    status: data.status as CommissionSettlementDetail['status'],
    productNameSnapshot: settlement.productNameSnapshot,
    payeeNameSnapshot: settlement.payeeNameSnapshot,
    payeePhoneSnapshot: maskPhone(settlement.payeePhoneSnapshot),
    payeeAccountSnapshot: settlement.payeeAccountSnapshot,
    idempotencyKey: settlement.idempotencyKey,
    createdBy: settlement.createdBy,
    createdAt: toDateTime(settlement.createdAt),
    paidAt: data.paidAt,
    paidByName: data.paidByName,
    order: order
      ? {
          id: order.id,
          status: order.status || '',
          completedAt: toDateTime(order.completedAt),
          createdAt: toDateTime(order.createdAt),
          userName: order.userName || '',
          userPhone: maskPhone(order.userPhone),
          fundAccount: order.fundAccount || '',
          productName: order.productName || '',
          optionLabel: order.optionLabel || '',
          managerId: order.managerId || '',
          teamName: order.teamName || '',
        }
      : null,
    snapshot: snapshot
      ? {
          productPriceCents: Number(snapshot.productPriceCents) || 0,
          prepayRatio: snapshot.prepayRatio === null ? null : Number(snapshot.prepayRatio),
          prepayAmountCents: Number(snapshot.prepayAmountCents) || 0,
          tailAmountCents: Number(snapshot.tailAmountCents) || 0,
        }
      : null,
    operations: data.operations.map((operation) => ({
      id: operation.id,
      action: operation.action,
      amountCents: Number(operation.amountCents) || 0,
      voucherId: operation.voucherId,
      operatorId: operation.operatorId,
      operatorName: operation.operatorName,
      operatorRole: operation.operatorRole,
      ip: operation.ip,
      remark: operation.remark,
      createdAt: toDateTime(operation.createdAt),
    })),
    vouchers: data.vouchers.map(toVoucherView),
    reversals: data.reversals.map((reversal) => ({
      settlementId: reversal.id,
      amountCents: Number(reversal.amountCents) || 0,
      direction: Number(reversal.direction) || -1,
      reversalOfId: reversal.reversalOfId,
      offsetOrderId: reversal.offsetOrderId,
      idempotencyKey: reversal.idempotencyKey,
      createdBy: reversal.createdBy,
      createdAt: toDateTime(reversal.createdAt),
    })),
    refunds: data.refunds.map((refund) => ({
      id: refund.id,
      orderId: refund.orderId,
      refundNo: refund.refundNo,
      amountCents: Number(refund.amountCents) || 0,
      refundedAt: toDateTime(refund.refundedAt),
      source: refund.source,
      remark: refund.remark,
      createdBy: refund.createdBy,
      createdAt: toDateTime(refund.createdAt),
    })),
  }
}

export const commissionSettlementService = new CommissionSettlementService()
