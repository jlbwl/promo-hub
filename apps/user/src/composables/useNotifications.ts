import { reactive } from 'vue'
import { get } from '@promo/shared/utils/request'
import { logger } from '@promo/shared/utils/logger'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { NotificationUnreadCount } from '@promo/shared/types'

/**
 * 结算未对账批次数：底部「结算」角标、侧边菜单与结算中心页共用同一份模块级状态。
 *
 * - 服务端口径为未对账批次数（同批次多条只算 1，无批次折叠为 1，系统通知不参与）；
 * - 对账状态与已读状态分离：标记已读不会改变角标，只有对账才会清零；
 * - 轮询与列表页刷新都写这里，任何一处更新后角标立即同步；
 * - 失败保留上一次计数，不清零闪烁；
 * - 请求代次防止并发/乱序返回时旧值覆盖新值。
 */
const state = reactive({ unreconciled: 0 })

let generation = 0

export const loadUnreadNotificationCount = (): Promise<void> => {
  if (!localStorage.getItem('user_token')) return Promise.resolve()
  const gen = ++generation
  return get<NotificationUnreadCount>('/users/me/notifications/unread-count')
    .then((res) => {
      if (gen !== generation) return
      if (res.code === 0 && res.data) {
        state.unreconciled = Number(res.data.unreconciledCount) || 0
      }
    })
    .catch((error: unknown) => {
      logger.error('获取未对账通知批次数失败:', { error: getErrorMessage(error) })
    })
}

/** 列表页拿到服务端未对账批次数时同步角标（与列表同一口径） */
export const setUnreadNotificationCount = (count: number): void => {
  generation += 1
  state.unreconciled = Math.max(0, Number(count) || 0)
}

/** 退出登录 / 切换账号时清空，避免把上一个账号的未对账数带给下一个账号 */
export const resetNotificationState = (): void => {
  generation += 1
  state.unreconciled = 0
}

export const useNotifications = () => ({
  notificationState: state,
  loadUnreadCount: loadUnreadNotificationCount,
})
