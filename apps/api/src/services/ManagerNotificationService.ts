/**
 * 渠道经理站内消息服务（产品运营类通知）。
 *
 * 设计约束（与用户端 NotificationService 一致）：
 * - 只在上架/下架主流程**成功提交之后**调用，写入失败只记日志，绝不回滚或阻断上架；
 * - 消息内容在写入时固化产品名、价格与链接，后续改名/改价不影响历史消息；
 * - 文案面向渠道经理：说清「哪个产品因何被下架」以及「可以怎么处理」。
 */
import { getErrorMessage } from '@promo/shared'
import logger from '../utils/logger.js'
import { insertManagerNotifications, type CreateManagerNotificationInput } from '../data/index.js'

function formatYuan(price: number): string {
  return `${(Number(price) || 0).toFixed(2)} 元`
}

/** 被同链接高价产品替代而下架的通知入参 */
export interface ProductReplacedOfflineNoticeInput {
  /** 被下架产品所属渠道经理（消息接收人） */
  managerId: string
  /** 被下架产品 */
  productTitle: string
  productPrice: number
  link: string
  /** 替代它的高价产品 */
  replacementTitle: string
  replacementPrice: number
  replacementManagerName: string
}

/** 组装一条「产品被替代下架」消息（纯函数，便于单测直接断言文案） */
export function buildProductReplacedOfflineNotification(
  input: ProductReplacedOfflineNoticeInput
): CreateManagerNotificationInput | null {
  if (!input.managerId) return null
  const productName = input.productTitle || '未命名产品'
  const link = input.link || '--'
  const replacementName = input.replacementTitle || '同一做单链接的更高价产品'
  const replacementManager = input.replacementManagerName || '其他渠道经理'
  const content =
    `您的产品「${productName}」（推广费 ${formatYuan(input.productPrice)}，做单链接 ${link}）`
    + `已被系统下架：同一做单链接已由更高价产品「${replacementName}」`
    + `（渠道经理：${replacementManager}，推广费 ${formatYuan(input.replacementPrice)}）上架，`
    + `疑似该做单链接被重复上架。`
    + `如需继续推广，请将推广费调整为高于 ${formatYuan(input.replacementPrice)} 后重新上架；`
    + `如确认链接归属有争议，请联系管理员核实是否重复上架。`
  return {
    managerId: input.managerId,
    type: 'product_offline',
    title: `产品「${productName}」因同链接更高价产品上架被下架`,
    content,
  }
}

/**
 * 写入「产品被替代下架」消息。
 * 任何异常只记日志并返回 false，调用方（上架流程）不感知失败。
 */
export async function notifyProductReplacedOffline(
  input: ProductReplacedOfflineNoticeInput
): Promise<boolean> {
  try {
    const row = buildProductReplacedOfflineNotification(input)
    if (!row) return false
    const inserted = await insertManagerNotifications([row])
    return inserted > 0
  } catch (error) {
    logger.warn('[经理消息] 产品替代下架消息写入失败（不影响下架与上架结果）', {
      managerId: input.managerId,
      productTitle: input.productTitle,
      error: getErrorMessage(error),
    })
    return false
  }
}
