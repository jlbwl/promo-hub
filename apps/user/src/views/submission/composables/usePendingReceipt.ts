import { computed, reactive, ref, type Ref } from 'vue'
import { showConfirmDialog, showToast } from 'vant'
import { post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { logger } from '@promo/shared/utils/logger'
import type { Order } from '@promo/shared/types'
import { buildSubmissionListParams, type SubmissionDateRange } from '../exportOrders'
import {
  FULL_LOAD_PAGE_SIZE,
  PENDING_RECEIPT_MAX_PAGES,
  buildGroups,
  fetchAllOrders,
  newListState,
  type ListState,
  type RevokeResult,
  type SubmissionGroup,
  type SubmissionGroupBy,
} from './submissionData'

export interface UsePendingReceiptOptions {
  /** 待交单 / 待收单共用分组维度 */
  groupBy: Ref<SubmissionGroupBy>
  /** 交单日期区间：待收单按交单时间归日 */
  dateRange: () => SubmissionDateRange
  /** 撤回 / 撤销后待交单增多，需要同步刷新 */
  loadUnsubmitted: () => Promise<boolean>
  /** 撤回 / 撤销后刷新页签计数与底部角标 */
  loadSummary: () => Promise<unknown>
}

/**
 * 待收单页签：全量拉取后前端分组（取消分页）、逐单撤回、整页一键撤销。
 */
export function usePendingReceipt(options: UsePendingReceiptOptions) {
  const { groupBy, dateRange, loadUnsubmitted, loadSummary } = options

  const pendingReceiptState = reactive<ListState>(newListState())
  /** 待收单是否因全量拉取上限被截断（提示用户用日期筛选缩小范围） */
  const pendingReceiptTruncated = ref(false)

  /** 待收单：全量拉取后前端分组，取消分页 */
  const loadPendingReceipt = async (): Promise<boolean> => {
    pendingReceiptState.loading = true
    try {
      const baseParams = buildSubmissionListParams(
        'pendingReceipt',
        dateRange(),
        1,
        FULL_LOAD_PAGE_SIZE
      )
      const { orders, total, truncated } = await fetchAllOrders(baseParams, PENDING_RECEIPT_MAX_PAGES)
      pendingReceiptState.list = orders
      pendingReceiptState.total = total
      pendingReceiptState.page = 1
      pendingReceiptState.error = false
      pendingReceiptTruncated.value = truncated
      if (truncated) {
        showToast(`待收单数据较多，已加载前 ${orders.length} 条，请用交单日期缩小范围`)
      }
      return true
    } catch (error) {
      logger.error('获取待收单列表失败:', error)
      if (pendingReceiptState.list.length === 0) pendingReceiptState.error = true
      return false
    } finally {
      pendingReceiptState.loading = false
    }
  }

  /** 待收单分组：客户组内按交单时间升序，产品组内按选项 + 交单时间升序 */
  const pendingReceiptGroups = computed<SubmissionGroup[]>(() =>
    buildGroups(pendingReceiptState.list, groupBy.value, 'submittedAt')
  )

  /** 撤回交单：与一键撤销同一守卫，已收单/已审核/已进资金流程的单服务端会跳过并在提示中说明 */
  const unsubmitOrder = async (order: Order): Promise<void> => {
    try {
      await showConfirmDialog({
        title: '撤回交单',
        message: `「${order.productName || '该订单'}」撤回后将回到待交单。确定撤回吗？`,
        confirmButtonText: '撤回',
        cancelButtonText: '再想想',
      })
    } catch {
      return
    }

    try {
      const res = await post<{ updated: number; skippedReceived: number; skipped: number }>(
        '/user/orders/unsubmit',
        { orderIds: [order.id] }
      )
      if (res.code === 0) {
        showToast(res.message || '已撤回')
        window.dispatchEvent(new Event('submission-changed'))
        await Promise.all([loadPendingReceipt(), loadSummary()])
      } else {
        showToast(res.message || '撤回失败')
      }
    } catch (error) {
      logger.error('撤回交单失败:', error)
      showToast(getErrorMessage(error, '撤回失败'))
    }
  }

  // ============ 待收单：一键撤销（整页回退待交单） ============
  /** 撤销进行中：按钮 loading + 防连点（重复点击不会重复发请求） */
  const revoking = ref(false)

  /** 撤销结果文案：成功数 + 跳过原因，与接口 data 同源，避免前后端两套说法 */
  const describeRevokeResult = (data: RevokeResult | null | undefined): string => {
    const detail = (data?.skippedReasons || [])
      .filter((item) => item.count > 0)
      .map((item) => `${item.reason} ${item.count} 单`)
      .join('、')
    const revoked = data?.revoked || 0
    if (revoked > 0) {
      return detail
        ? `已撤销 ${revoked} 单，跳过 ${data?.skipped || 0} 单（${detail}）`
        : `已撤销 ${revoked} 单`
    }
    return detail ? `没有可撤销的订单（${detail}）` : '没有可撤销的订单'
  }

  /**
   * 一键撤销：把待收单页签当前整页（含交单日期筛选）的订单回退到待交单。
   * 已收单、已进入佣金/结算/审核流程的订单由服务端拦截并在结果里说明，资金数据不动。
   */
  const revokeAllPendingReceipt = async (): Promise<void> => {
    if (revoking.value) return
    const targets = pendingReceiptState.list
    if (targets.length === 0) {
      showToast('暂无可撤销的订单')
      return
    }

    try {
      await showConfirmDialog({
        title: '一键撤销交单',
        message: `将撤销本页 ${targets.length} 单交单，撤销后回到「待交单」。已收单或已进入佣金/结算流程的订单会自动跳过。`,
        confirmButtonText: '确认撤销',
        cancelButtonText: '再想想',
        confirmButtonColor: '#9c382d',
      })
    } catch {
      return
    }

    revoking.value = true
    try {
      const res = await post<RevokeResult>('/user/orders/revoke', {
        orderIds: targets.map((order) => order.id),
      })
      if (res.code === 0) {
        showToast(describeRevokeResult(res.data))
        window.dispatchEvent(new Event('submission-changed'))
        // 待收单减、待交单增：两个列表与角标计数一起刷新，避免页签数字互相打架
        await Promise.all([loadPendingReceipt(), loadUnsubmitted(), loadSummary()])
      } else {
        showToast(res.message || '撤销失败')
      }
    } catch (error) {
      logger.error('一键撤销交单失败:', error)
      showToast(getErrorMessage(error, '撤销失败，请重试'))
    } finally {
      revoking.value = false
    }
  }

  /** 删除成功后同步移除列表行与总量 */
  const removeOrder = (order: Order): void => {
    if (!pendingReceiptState.list.some((item) => item.id === order.id)) return
    pendingReceiptState.list = pendingReceiptState.list.filter((item) => item.id !== order.id)
    pendingReceiptState.total = Math.max(0, pendingReceiptState.total - 1)
  }

  return {
    pendingReceiptState,
    pendingReceiptGroups,
    pendingReceiptTruncated,
    loadPendingReceipt,
    unsubmitOrder,
    revoking,
    revokeAllPendingReceipt,
    removeOrder,
  }
}
