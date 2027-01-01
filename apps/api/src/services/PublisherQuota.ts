import { getErrorMessage, throwConflict } from '@promo/shared'
import {
  countManagerProducts,
  countRecentProductOps,
  readManagerAccountType,
  readManagerUnsettledDue,
  readPublisherQuota,
} from '../data/index.js'
import logger from '../utils/logger.js'

/**
 * 团队放单「只能创建 1 个产品」的服务层与接口层校验。
 *
 * 三层防线（见 docs/用户端我要放单_实现方案与分析.md §4.1）：
 * - 接口层：控制器 / 批量入口调用本文件做快速预检，给可读文案、省一次事务；
 * - 服务层：ProductService.createProduct 内调用（所有建品入口的必经之路）；
 * - 数据库层：products.publisherSlot 唯一索引兜底并发，重复键由本文件映射成 409。
 *
 * 占额口径：行存在即占额（草稿/下架都占），物理删除才释放。
 */

export const PUBLISHER_QUOTA_EXHAUSTED_MESSAGE = '放单名额已用完（1/1）。如需换品，请先下架并申请换品'
export const PUBLISHER_QUOTA_RACE_MESSAGE = '放单名额刚刚被占用，请刷新后查看'

/** 本文件抛出的配额类冲突文案统一以此开头，供 AI 工作台把行级失败映射成独立错误码 */
const QUOTA_MESSAGE_MARK = '放单名额'

/**
 * 校验团队放单名额，并返回本次建品应落库的 ownerType。
 * - 普通经理：一次 accountType 查询即返回，不产生额外统计开销；
 * - 团队放单：按「已用 + 本次计划数量」整体判断，批量入口可传 plannedCount 做到整体拒绝。
 *
 * 账号类型只查一次并由返回值带出，避免调用方再查一遍（也避免两次判断口径不一致）。
 */
export async function assertPublisherProductQuota(
  managerId: string,
  plannedCount = 1
): Promise<'manager' | 'publisher'> {
  if (!managerId) return 'manager'
  if ((await readManagerAccountType(managerId)) !== 'publisher') return 'manager'
  if (plannedCount <= 0) return 'publisher'

  const quota = await readPublisherQuota(managerId)
  const used = await countManagerProducts(managerId)
  const remaining = Math.max(0, quota - used)
  if (remaining >= plannedCount) return 'publisher'

  if (remaining === 0) {
    throwConflict(PUBLISHER_QUOTA_EXHAUSTED_MESSAGE)
  }
  throwConflict(
    `本次将新建 ${plannedCount} 个产品，超出放单名额（剩余 ${remaining} 个），` +
      `请减少到 ${remaining} 个或改用手工新建`
  )
}

/** 是否为放单名额类业务冲突（服务层与数据库层两种文案都覆盖） */
export function isPublisherQuotaError(error: unknown): boolean {
  return getErrorMessage(error, '').includes(QUOTA_MESSAGE_MARK)
}

/**
 * 应缴前置（方案 §7.3 R2'）：有未结清应缴的团队放单禁止新建/上架。
 *
 * 只对团队放单生效：普通经理的产品创建链路不因应缴单据被阻断（行为不变）。
 * 口径是「周期单据未确认且应缴 > 0」，与尾款打款的批次级交款确认是两件事（§12.7）。
 */
export async function assertPublisherNoUnsettledDue(managerId: string): Promise<void> {
  if (!managerId) return
  if ((await readManagerAccountType(managerId)) !== 'publisher') return

  const due = await readManagerUnsettledDue(managerId)
  if (due.receiptCount <= 0 || due.dueAmountCents <= 0) return
  throwConflict(
    `存在未结清应缴（${(due.dueAmountCents / 100).toFixed(2)} 元），` +
      '请先在「结算管理 - 应缴平台」完成交款后再新建或上架产品。' +
      '注意：应缴单据未确认且应缴大于 0 即视为未结清，即使尚未到交款期限也会拦截'
  )
}

/**
 * 换品冷却（§7.3）：代码只记数与告警，审批走运营。
 * 调用方需在建/删动作完成并写入 operation_logs 之后调用，返回近 N 天建/删次数。
 */
export async function warnPublisherProductChurn(managerId: string, days = 7): Promise<number> {
  if (!managerId) return 0
  try {
    const count = await countRecentProductOps(managerId, days)
    if (count > 1) {
      logger.warn('[放单风控] 团队放单换品频繁（仅告警，不阻断）', { managerId, count, days })
    }
    return count
  } catch (error) {
    // 统计失败不影响建品/删品主流程
    logger.warn('[放单风控] 换品次数统计失败', { managerId, error: getErrorMessage(error) })
    return 0
  }
}

/**
 * 是否为团队放单槽位唯一索引冲突（并发下第二个建品请求撞库）。
 * 只认 uniq_products_publisher_slot，避免把其它唯一键冲突误报成配额问题。
 */
export function isPublisherSlotConflict(error: unknown): boolean {
  const dbError = error as { code?: unknown; message?: unknown } | null
  if (!dbError || dbError.code !== 'ER_DUP_ENTRY') return false
  return String(dbError.message ?? '').includes('uniq_products_publisher_slot')
}
