import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { post, clearAuthStorage } from '@promo/shared/utils/request'
import { resetManagerProfile } from './useManagerProfile'
import { stopManagerUnreadPolling } from './useManagerUnread'
import { resolveUserAppBaseUrl } from './userAppUrl'

/**
 * 渠道经理退出登录：二次确认 → 停止轮询 → 吊销 refresh token → 清除本端登录态。
 * 布局抽屉与个人中心的「退出登录」共用，避免两处清理步骤漂移。
 * @param onLeaving 确认后、请求登出前的回调（如布局层标记停止资料同步）
 * @returns 是否已退出（用户取消时为 false）
 */
export function useManagerLogout() {
  const router = useRouter()

  const confirmAndLogout = async (onLeaving?: () => void): Promise<boolean> => {
    try {
      await ElMessageBox.confirm('确定要退出登录吗？', '提示', {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning'
      })
    } catch {
      // 用户取消操作
      return false
    }

    onLeaving?.()
    // 停止资料与消息轮询并清空共享数据，避免退出后继续请求或把旧账号数据带入下次登录
    resetManagerProfile()
    stopManagerUnreadPolling()

    // 服务端吊销 refresh token，并清除本端全部登录态
    const refreshToken = localStorage.getItem('manager_refresh_token')
    try {
      await post('/auth/logout', refreshToken ? { refreshToken } : {})
    } catch {
      // 网络异常不阻塞本地登出
    }
    clearAuthStorage()
    ElMessage.success('已退出登录')
    void router.push('/login')
    return true
  }

  /**
   * 团队放单「返回用户端」：退出放单工作台，只清经理端会话。
   *
   * 用户端与经理端各自独立存放登录态（user_token / manager_token），
   * clearAuthStorage 按当前应用作用域清理，不会误清用户端登录态；
   * 这里吊销的是经理端自己的 refresh token，同样不影响用户端会话。
   */
  const leaveToUserApp = async (): Promise<boolean> => {
    try {
      await ElMessageBox.confirm(
        '返回用户端将退出放单工作台，只清除经理端登录状态，用户端登录态不受影响；若用户端登录已过期，返回后需重新登录。确定返回吗？',
        '返回用户端',
        { confirmButtonText: '返回用户端', cancelButtonText: '取消', type: 'warning' }
      )
    } catch {
      // 用户取消操作
      return false
    }

    resetManagerProfile()
    stopManagerUnreadPolling()

    // 只吊销经理端 refresh token（与用户端 refresh token 相互独立）
    const refreshToken = localStorage.getItem('manager_refresh_token')
    try {
      await post('/auth/logout', refreshToken ? { refreshToken } : {})
    } catch {
      // 网络异常不阻塞返回
    }
    clearAuthStorage()
    // 跨应用跳转必须整页导航，不能走经理端 router
    window.location.href = resolveUserAppBaseUrl()
    return true
  }

  return { confirmAndLogout, leaveToUserApp }
}
