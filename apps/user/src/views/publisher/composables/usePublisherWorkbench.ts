import { ref } from 'vue'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { createWorkbenchTicket, fetchPublisherSelf, type PublisherSelfStatus } from '../api'
import { buildPublisherWorkbenchUrl } from '../managerEntryUrl'

/**
 * 「我要放单」入口状态 + 进入工作台。
 *
 * - 三态（未开通 / 已开通 / 已停用）由 GET /publishers/me 决定，接口失败按未开通展示，
 *   避免入口整体消失后用户找不到申请口径；
 * - 进入工作台：先取一次性票据，再整页跳到经理端登录页换取会话（免二次登录）。
 *   `navigate` 可注入，便于单测直接断言跳转地址而不触发真实导航。
 */
export function usePublisherWorkbench(options: { navigate?: (url: string) => void } = {}) {
  const navigate = options.navigate ?? ((url: string) => { window.location.href = url })

  const loading = ref(false)
  const entering = ref(false)
  const self = ref<PublisherSelfStatus | null>(null)

  const status = ref<PublisherSelfStatus['status']>('none')

  const loadStatus = async (): Promise<void> => {
    loading.value = true
    try {
      const data = await fetchPublisherSelf()
      self.value = data
      status.value = data?.status === 'active' || data?.status === 'disabled' ? data.status : 'none'
    } catch {
      // 接口失败不改写已有状态：首次失败按未开通展示
    } finally {
      loading.value = false
    }
  }

  const enterWorkbench = async (): Promise<boolean> => {
    if (entering.value) return false
    entering.value = true
    try {
      const { ticket } = await createWorkbenchTicket()
      if (!ticket) throw new Error('票据签发失败')
      navigate(buildPublisherWorkbenchUrl(ticket))
      return true
    } catch (error) {
      throw new Error(getErrorMessage(error, '进入放单工作台失败，请稍后重试'))
    } finally {
      entering.value = false
    }
  }

  return { loading, entering, self, status, loadStatus, enterWorkbench }
}
