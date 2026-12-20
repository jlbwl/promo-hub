/**
 * 站内通知服务（资金状态变更）。
 *
 * 设计约束：
 * - 只在资金主流程**成功提交之后**调用，且以异步方式派发（queue*），
 *   通知写入失败只记日志，绝不回滚/阻断打款与结算；
 * - 幂等由触发方保证（重复打款在资金层即被拒绝，不会重复通知）；
 * - 通知内容在写入时固化金额与产品名，后续改动不影响历史消息。
 */
import { formatCentsAsYuan, getErrorMessage, maskPhone } from '@promo/shared'
import logger from '../utils/logger.js'
import {
  insertNotifications,
  readSettlementNotifyTargets,
  readTeamTailNotifyTargets,
  type CreateNotificationInput,
  type NotificationBatchType,
  type SettlementNotifyTarget,
} from '../data/notification.js'

/** 单次最多处理的结算单数量：防止异常调用误查过大 IN 列表 */
const MAX_SETTLEMENT_IDS = 500

const TITLE_BY_STAGE: Record<SettlementNotifyTarget['settleStage'], string> = {
  prepay: '预付款已打款',
  tail: '结算款已打款',
}

/** 通知写入可覆盖的批次信息（预付款没有结算批次，由调用方按打款动作生成 PAY... 批次号） */
export interface SettlementNotificationOptions {
  /** 本批预付款打款批次号（PAY...）；不传则回退为无批次 */
  prepayBatchNo?: string
}

/** 单条通知的标题与正文（金额、产品名、客户姓名/手机号均为快照值，手机号展示前脱敏） */
function buildNotification(
  target: SettlementNotifyTarget,
  options: SettlementNotificationOptions
): CreateNotificationInput | null {
  // 金额为 0 说明没有实际资金变动，不产生通知
  if (target.amountCents <= 0 || !target.userId) return null
  const productName = target.productName || '未命名产品'
  const amountText = formatCentsAsYuan(target.amountCents)
  const customerName = target.userName.trim() || '--'
  const customerPhone = maskPhone(target.userPhone)
  const stageText = target.settleStage === 'tail' ? '结算款（尾款）' : '预付款'
  const content = `${customerName}（${customerPhone}）的订单「${productName}」的${stageText}${amountText} 已打款到账，请注意查收。`
  const batchType: NotificationBatchType = target.settleStage === 'tail' ? 'settlement' : 'prepay'
  // 尾款沿用订单所属结算批次（ST...）；预付款使用本次打款动作的 PAY... 批次
  const batchNo =
    batchType === 'settlement' ? target.batchNo || null : options.prepayBatchNo || null
  return {
    userId: target.userId,
    type: target.settleStage === 'tail' ? 'settlement' : 'prepayment',
    title: TITLE_BY_STAGE[target.settleStage],
    content,
    batchType,
    batchNo,
    amountCents: target.amountCents,
  }
}

function toNotificationInputs(
  targets: SettlementNotifyTarget[],
  options: SettlementNotificationOptions
): CreateNotificationInput[] {
  return targets
    .map((target) => buildNotification(target, options))
    .filter((item): item is CreateNotificationInput => item !== null)
}

/**
 * 结算单打款成功后写通知（预付 / 尾款同一入口）。
 * 返回写入条数，异常向上抛出，由 queue* 兜底记录。
 */
export async function createSettlementPaidNotifications(
  settlementIds: string[],
  options: SettlementNotificationOptions = {}
): Promise<number> {
  const ids = Array.from(new Set(settlementIds.filter(Boolean))).slice(0, MAX_SETTLEMENT_IDS)
  if (ids.length === 0) return 0
  const targets = await readSettlementNotifyTargets(ids)
  return insertNotifications(toNotificationInputs(targets, options))
}

/** 团队尾款结算单打款成功后，按明细逐单写通知 */
export async function createTeamTailPaidNotifications(
  teamSettlementId: string,
  options: SettlementNotificationOptions = {}
): Promise<number> {
  if (!teamSettlementId) return 0
  const targets = await readTeamTailNotifyTargets(teamSettlementId)
  return insertNotifications(toNotificationInputs(targets, options))
}

/**
 * 异步派发结算单打款通知：不阻塞主流程，任何异常只记日志。
 * 传空数组时直接返回，不产生异步任务。
 */
export function queueSettlementPaidNotifications(
  settlementIds: string[],
  options: SettlementNotificationOptions = {}
): void {
  if (!settlementIds || settlementIds.length === 0) return
  const ids = [...settlementIds]
  setImmediate(() => {
    void createSettlementPaidNotifications(ids, options).catch((error: unknown) => {
      logger.warn('[通知] 预付款/结算款通知写入失败（不影响打款结果）', {
        settlementCount: ids.length,
        error: getErrorMessage(error),
      })
    })
  })
}

/** 异步派发团队尾款结算通知：同上，失败只记日志 */
export function queueTeamTailPaidNotifications(
  teamSettlementId: string,
  options: SettlementNotificationOptions = {}
): void {
  if (!teamSettlementId) return
  setImmediate(() => {
    void createTeamTailPaidNotifications(teamSettlementId, options).catch((error: unknown) => {
      logger.warn('[通知] 团队尾款结算通知写入失败（不影响打款结果）', {
        teamSettlementId,
        error: getErrorMessage(error),
      })
    })
  })
}
