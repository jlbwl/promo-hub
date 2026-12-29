import { ref } from 'vue'
import { logger } from '@promo/shared/utils/logger'
import { fetchPendingManagerApplicationCount } from './api'

/**
 * 渠道经理入驻审核菜单未读数：与审核页共用同一份状态。
 * 进入后台、审核完成后各刷新一次，不做轮询。
 */
export const managerApplicationUnreadCount = ref(0)

export async function refreshManagerApplicationUnread(): Promise<void> {
  try {
    managerApplicationUnreadCount.value = await fetchPendingManagerApplicationCount()
  } catch (error) {
    // 未读数失败不打扰操作，菜单保持原值
    logger.warn('[渠道经理入驻审核] 未读数获取失败', error)
  }
}
