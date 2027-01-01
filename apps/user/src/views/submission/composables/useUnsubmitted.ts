import { computed, ref, type Ref } from 'vue'
import { showConfirmDialog, showToast } from 'vant'
import { post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { logger } from '@promo/shared/utils/logger'
import type { Order } from '@promo/shared/types'
import {
  UNSUBMITTED_MAX_PAGES,
  buildGroups,
  fetchAllOrders,
  type SubmissionGroup,
  type SubmissionGroupBy,
  type SubmitResult,
} from './submissionData'

export interface UseUnsubmittedOptions {
  /** 待交单 / 待收单共用分组维度 */
  groupBy: Ref<SubmissionGroupBy>
  /** 交单成功后刷新页签计数与底部角标 */
  loadSummary: () => Promise<unknown>
  /** 交单成功后清空分组展开状态 */
  resetExpandedGroups: () => void
}

/**
 * 待交单页签：全量加载 + 排除式勾选 + 一键交单（复合码逐单备注为前置条件）。
 */
export function useUnsubmitted(options: UseUnsubmittedOptions) {
  const { groupBy, loadSummary, resetExpandedGroups } = options

  const unsubmittedOrders = ref<Order[]>([])
  const unsubmittedLoading = ref(false)
  const unsubmittedError = ref(false)
  /** 排除式勾选：默认全交，这里只记录被取消勾选的例外单 */
  const excludedIds = ref<string[]>([])
  const submitting = ref(false)
  const unsubmittedTruncated = ref(false)

  const loadUnsubmitted = async (): Promise<boolean> => {
    unsubmittedLoading.value = true
    try {
      const { orders, truncated } = await fetchAllOrders(
        { status: 'pending', submitted: 0 },
        UNSUBMITTED_MAX_PAGES
      )
      unsubmittedOrders.value = orders
      unsubmittedError.value = false
      unsubmittedTruncated.value = truncated
      if (truncated) {
        showToast(`待交单数据较多，已加载前 ${orders.length} 条，请先交单后再刷新`)
      }
      // 数据刷新后剔除已不在待交单集合里的排除项，避免脏状态
      const aliveIds = new Set(orders.map((order) => order.id))
      excludedIds.value = excludedIds.value.filter((id) => aliveIds.has(id))
      return true
    } catch (error) {
      logger.error('获取待交单列表失败:', error)
      if (unsubmittedOrders.value.length === 0) unsubmittedError.value = true
      return false
    } finally {
      unsubmittedLoading.value = false
    }
  }

  /** 待交单分组：客户组内按做单时间升序，产品组内按选项 + 做单时间升序 */
  const unsubmittedGroups = computed<SubmissionGroup[]>(() =>
    buildGroups(unsubmittedOrders.value, groupBy.value, 'createdAt')
  )

  /** 本次将交单数量 = 全部待交单 - 被排除的例外 */
  const selectedCount = computed(() => unsubmittedOrders.value.length - excludedIds.value.length)

  const isExcluded = (id: string): boolean => excludedIds.value.includes(id)

  const toggleExclude = (id: string): void => {
    excludedIds.value = isExcluded(id)
      ? excludedIds.value.filter((item) => item !== id)
      : [...excludedIds.value, id]
  }

  /** 组内未排除数量（分组头展示用） */
  const groupSelectedCount = (group: SubmissionGroup): number =>
    group.orders.filter((order) => !isExcluded(order.id)).length

  /** 复合码订单是否已填写券商备注（备注已落库到订单 orders.remark） */
  const hasSavedRemark = (order: Order): boolean => Boolean((order.remark || '').trim())

  /** 本次待交单中的复合码订单（未排除）：交单前必须逐单填写券商备注 */
  const compoundOrdersToRemark = computed<Order[]>(() =>
    unsubmittedOrders.value.filter((order) => order.isCompoundCode === true && !isExcluded(order.id))
  )

  /** 仍未填写券商备注的复合码订单：存在时一键交单不直接提交，由页面提示左滑填写 */
  const compoundOrdersMissingRemark = computed<Order[]>(() =>
    compoundOrdersToRemark.value.filter((order) => !hasSavedRemark(order))
  )

  /** 批量排除：去微信交单群线下交单时，把不满足条件的订单从「已选中」切到「已排除」 */
  const excludeOrders = (ids: string[]): void => {
    if (ids.length === 0) return
    excludedIds.value = [...new Set([...excludedIds.value, ...ids])]
  }

  /**
   * 一键交单（排除式，统一交单入口）：
   * 复合码订单必须都已填写券商备注，否则由页面提示「N 单未填券商备注，请左滑填写」；
   * 已填写的随本次交单一并提交。
   */
  const submitAll = async (): Promise<void> => {
    if (submitting.value || selectedCount.value <= 0) return
    if (compoundOrdersMissingRemark.value.length > 0) return
    const remarks: Record<string, string> = {}
    compoundOrdersToRemark.value.forEach((order) => {
      const remark = (order.remark || '').trim()
      if (remark) remarks[order.id] = remark
    })
    await doSubmit(remarks)
  }

  /** 二次确认 + 提交；remarks 只在包含复合码订单时非空 */
  const doSubmit = async (remarks: Record<string, string>): Promise<void> => {
    const remarkCount = Object.keys(remarks).length
    try {
      await showConfirmDialog({
        title: '确认交单',
        message: excludedIds.value.length > 0
          ? `将交单 ${selectedCount.value} 单，排除 ${excludedIds.value.length} 单。交单后平台将在每日收单中核对。`
          : `将交单全部 ${selectedCount.value} 单。交单后平台将在每日收单中核对。`,
        confirmButtonText: '确认交单',
        cancelButtonText: '再检查一下',
      })
    } catch {
      return
    }

    submitting.value = true
    try {
      const res = await post<SubmitResult>('/user/orders/submit', {
        excludeIds: excludedIds.value,
        ...(remarkCount > 0 ? { remarks } : {}),
      })
      if (res.code === 0) {
        const count = res.data?.submittedCount || 0
        showToast(count > 0 ? `已交单 ${count} 单` : res.message || '没有可交单的订单')
        excludedIds.value = []
        resetExpandedGroups()
        window.dispatchEvent(new Event('submission-changed'))
        await Promise.all([loadUnsubmitted(), loadSummary()])
      } else {
        showToast(res.message || '交单失败')
      }
    } catch (error) {
      logger.error('交单失败:', error)
      showToast(getErrorMessage(error, '交单失败，请重试'))
    } finally {
      submitting.value = false
    }
  }

  /** 删除成功后同步移除列表行与排除状态（总量由接口返回值之外的地方自行维护） */
  const removeOrder = (order: Order): void => {
    unsubmittedOrders.value = unsubmittedOrders.value.filter((item) => item.id !== order.id)
    excludedIds.value = excludedIds.value.filter((id) => id !== order.id)
  }

  return {
    unsubmittedOrders,
    unsubmittedLoading,
    unsubmittedError,
    unsubmittedTruncated,
    unsubmittedGroups,
    excludedIds,
    selectedCount,
    submitting,
    isExcluded,
    toggleExclude,
    groupSelectedCount,
    compoundOrdersToRemark,
    compoundOrdersMissingRemark,
    excludeOrders,
    submitAll,
    loadUnsubmitted,
    removeOrder,
  }
}
