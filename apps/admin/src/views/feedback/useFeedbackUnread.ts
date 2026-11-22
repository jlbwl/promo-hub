import { ref } from 'vue'
import { logger } from '@promo/shared/utils/logger'
import { fetchFeedbackUnreadCount } from './api'

/**
 * 菜单未读数：AdminLayout 与反馈列表页共用同一份状态。
 * 只做低频刷新（进入后台 / 处理完一条），不做轮询。
 */
export const feedbackUnreadCount = ref(0)

export async function refreshFeedbackUnread(): Promise<void> {
  try {
    feedbackUnreadCount.value = await fetchFeedbackUnreadCount()
  } catch (error) {
    // 未读数失败不打扰操作，菜单保持原值
    logger.warn('[意见反馈] 未读数获取失败', error)
  }
}
