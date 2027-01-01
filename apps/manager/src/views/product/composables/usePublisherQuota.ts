import { ref } from 'vue'
import { get } from '@promo/shared/utils/request'
import { logger } from '@promo/shared/utils/logger'
import { isPublisherSession } from '../../../composables/publisherSession'

/**
 * 团队放单名额门禁（产品管理「新建产品」按钮）。
 *
 * 口径：名额与已占额都取服务端 `/publishers/me/quota` 的 canCreate，
 * 前端不按「有没有产品」猜额度，也不硬编码 1 个名额。
 */
export const PUBLISHER_QUOTA_FULL_HINT = '名额已满，需先删除现有产品或申请换品'

interface ManagerQuotaResponse {
  accountType: 'manager' | 'publisher'
  quota: number
  productCount: number
  remaining: number
  canCreate: boolean
}

export function usePublisherQuota() {
  const quotaFull = ref(false)
  const isPublisher = isPublisherSession()

  const refresh = async (): Promise<void> => {
    if (!isPublisher) return
    try {
      const res = await get<ManagerQuotaResponse>('/publishers/me/quota')
      quotaFull.value = res.data?.canCreate === false
    } catch (error) {
      // 名额查询失败不阻断列表：按可创建处理，真正超额建品仍由服务端拦截
      logger.error('获取放单名额失败:', error)
      quotaFull.value = false
    }
  }

  return { quotaFull, isPublisher, refresh }
}
