import { logger } from '@promo/shared/utils/logger'
import { ref } from 'vue'
import { get } from '@promo/shared/utils/request'
import type { ReferralFeatures } from '../../referral/types'

/**
 * 个人中心入口按服务端开关显隐：灰度期关闭时不暴露任何拉新入口。
 */
export function useReferralEntry() {
  const visible = ref(false)
  const earningsVisible = ref(false)

  const load = async () => {
    try {
      const res = await get<ReferralFeatures>('/referral/features')
      visible.value = res.data?.inviteCenterVisible === true
      earningsVisible.value = res.data?.earningsVisible === true
    } catch (error) {
      logger.warn('获取拉新入口开关失败，按关闭处理:', error)
      visible.value = false
      earningsVisible.value = false
    }
  }

  return { visible, earningsVisible, load }
}