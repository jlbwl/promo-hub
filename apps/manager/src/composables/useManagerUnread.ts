/**
 * 经理端未读消息角标：全局单例，顶栏铃铛与消息页面共用一份计数。
 *
 * 口径与用户端结算中心角标一致：
 * - 只统计本人未读条数；
 * - 页面切到后台不轮询，恢复可见立即拉一次；
 * - 轮询失败静默保留上一次计数，不打断页面。
 */
import { readonly, ref } from 'vue'
import { get } from '@promo/shared/utils/request'
import { logger } from '@promo/shared/utils/logger'

/** 轮询间隔：经理端已有 30s 资料轮询，这里同样保持分钟级，避免请求风暴 */
const POLL_INTERVAL_MS = 60_000

const unreadCount = ref(0)
let pollTimer: ReturnType<typeof setTimeout> | undefined
let started = false

const requestUnread = async (): Promise<void> => {
  try {
    const res = await get<{ unreadCount: number }>(
      '/managers/me/notifications/unread-count',
      { _t: Date.now() },
      { silentAuth: true }
    )
    unreadCount.value = Number(res.data?.unreadCount) || 0
  } catch (error) {
    logger.warn('[经理消息] 未读数获取失败，保留上次计数', error)
  }
}

const scheduleNext = (): void => {
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = setTimeout(async () => {
    pollTimer = undefined
    if (document.hidden) {
      scheduleNext()
      return
    }
    await requestUnread()
    scheduleNext()
  }, POLL_INTERVAL_MS)
}

const handleVisibilityChange = (): void => {
  if (document.hidden) return
  void requestUnread()
  scheduleNext()
}

/** 立即刷新一次未读数（打开消息页、标记已读后调用） */
export const refreshManagerUnread = (): Promise<void> => requestUnread()

/** 本地直接改计数：标记已读后用接口返回值即时更新角标，避免等下一轮轮询 */
export const setManagerUnread = (count: number): void => {
  unreadCount.value = Math.max(0, Number(count) || 0)
}

/** 启动轮询（幂等，多次调用只注册一次监听与一条定时器） */
export const startManagerUnreadPolling = (): void => {
  if (started) return
  started = true
  void requestUnread()
  scheduleNext()
  document.addEventListener('visibilitychange', handleVisibilityChange)
}

/** 退出登录时停止轮询并清零，避免把上一个账号的角标带到下次登录 */
export const stopManagerUnreadPolling = (): void => {
  started = false
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = undefined
  }
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  unreadCount.value = 0
}

export const managerUnreadCount = readonly(unreadCount)
