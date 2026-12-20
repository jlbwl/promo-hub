/**
 * 订单回收站：已删除订单的查看、恢复与永久删除。
 *
 * 原先写在佣金页 useCommission 内部，现抽成独立 composable，
 * 供「佣金信息」页与「交单中心 - 已收单」页共用同一套接口、提示与批量语义，
 * 避免两处各写一套后口径漂移（服务端归属校验、可删判定、审计留痕全部沿用后端）。
 */
import { ref } from 'vue'
import { showToast, showConfirmDialog } from 'vant'
import { get, post, del } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { logger } from '@promo/shared/utils/logger'
import { getUserId } from '../utils'
import type { Order } from '@promo/shared/types'

export interface OrderRecycleBinOptions {
  /** 恢复成功后的回调：由调用方刷新自己的列表 / 统计 */
  onRestored?: () => void | Promise<void>
}

export function useOrderRecycleBin(options: OrderRecycleBinOptions = {}) {
  // 回收站弹窗开关
  const showRecycleBin = ref(false)
  // 已删除订单
  const deletedOrders = ref<Order[]>([])
  // 批量永久删除进行中：弹窗据此禁用重复提交并展示 loading
  const batchPurging = ref(false)

  // 打开回收站：先拉取最新已删除订单，再展示弹窗
  const openRecycleBin = async () => {
    await loadDeletedOrders()
    showRecycleBin.value = true
  }

  // 加载已删除订单
  const loadDeletedOrders = async () => {
    try {
      const res = await get<Order[]>('/user/orders/deleted', { userId: getUserId() })
      if (res.code === 0) {
        deletedOrders.value = res.data || []
      }
    } catch (error) {
      logger.error('获取已删除订单失败:', error)
    }
  }

  // 恢复订单
  const handleRestore = async (order: Order) => {
    if (!order) {
      showToast('请选择要恢复的订单')
      return
    }

    try {
      const res = await post(`/user/orders/${order.id}/restore`, { userId: getUserId() })
      if (res.code === 0) {
        showToast('恢复成功')
        // 从回收站移除
        const index = deletedOrders.value.findIndex(o => o.id === order.id)
        if (index > -1) {
          deletedOrders.value.splice(index, 1)
        }
        // 数据已变更，交由调用方刷新列表与统计
        await options.onRestored?.()
      } else {
        showToast(res.message || '恢复失败')
      }
    } catch (error) {
      logger.error('恢复订单失败:', error)
      showToast(getErrorMessage(error, '恢复失败'))
    }
  }

  // 永久删除订单（物理删除，不可恢复）
  const handlePurge = async (order: Order) => {
    if (!order) {
      return
    }

    try {
      await showConfirmDialog({
        title: '永久删除',
        message: '该订单将从数据库中彻底移除，且不可恢复。确定要永久删除吗？',
        confirmButtonText: '永久删除',
        cancelButtonText: '再想想'
      })
    } catch {
      return // 用户取消
    }

    try {
      const res = await del(`/user/orders/${order.id}/purge`)
      if (res.code === 0) {
        showToast('已永久删除')
        // 从回收站移除
        const index = deletedOrders.value.findIndex(o => o.id === order.id)
        if (index > -1) {
          deletedOrders.value.splice(index, 1)
        }
      } else {
        showToast(res.message || '删除失败')
      }
    } catch (error) {
      logger.error('永久删除订单失败:', error)
      showToast(getErrorMessage(error, '删除失败'))
    }
  }

  /**
   * 批量永久删除：逐单复用单条 purge 接口，服务端的归属校验 / 阻断判定 / 审计留痕全部沿用，
   * 不在前端另开口径，避免越权或绕过状态校验。前端只过滤服务端已判定可删的行。
   */
  const handleBatchPurge = async (orders: Order[]) => {
    const targets = (orders || []).filter(order => order && order.canPurge === true)
    if (targets.length === 0) {
      showToast('所选订单均不可永久删除')
      return
    }

    const skipped = (orders || []).length - targets.length
    try {
      await showConfirmDialog({
        title: '批量永久删除',
        message: skipped > 0
          ? `选中的 ${targets.length} 单将从数据库中彻底移除（另有 ${skipped} 单不可删除，已跳过），且不可恢复。确定继续吗？`
          : `选中的 ${targets.length} 单将从数据库中彻底移除，且不可恢复。确定继续吗？`,
        confirmButtonText: '永久删除',
        cancelButtonText: '再想想'
      })
    } catch {
      return // 用户取消
    }

    batchPurging.value = true
    let succeeded = 0
    const failed: Order[] = []
    try {
      // 串行执行：回收站单量有限，避免一次性并发打满接口，也便于逐单收集失败原因
      for (const order of targets) {
        try {
          const res = await del(`/user/orders/${order.id}/purge`)
          if (res.code === 0) {
            succeeded += 1
          } else {
            failed.push(order)
          }
        } catch (error) {
          logger.error('批量永久删除订单失败:', error)
          failed.push(order)
        }
      }

      // 以服务端回收站为准刷新：成功删除的消失，失败的（含状态已被并发改变的）仍在列表中
      await loadDeletedOrders()

      if (failed.length === 0) {
        showToast(`已永久删除 ${succeeded} 单`)
      } else {
        showToast(`已删除 ${succeeded} 单，${failed.length} 单删除失败，请刷新后重试`)
      }
    } finally {
      batchPurging.value = false
    }
  }

  return {
    showRecycleBin,
    deletedOrders,
    batchPurging,
    openRecycleBin,
    loadDeletedOrders,
    handleRestore,
    handlePurge,
    handleBatchPurge,
  }
}
