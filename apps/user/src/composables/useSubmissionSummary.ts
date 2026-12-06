import { reactive } from 'vue'
import { get } from '@promo/shared/utils/request'
import { logger } from '@promo/shared/utils/logger'
import { getErrorMessage } from '@promo/shared/utils/errors'

export interface SubmissionSummary {
  unsubmitted: number
  pendingReceipt: number
  received: number
}

/**
 * 交单汇总：底部「交单」角标与交单中心页签共用同一份模块级状态。
 *
 * 两处各自请求、各自持有计数时，刷新时机不同就会出现「角标 66 / 页面 68」。
 * 收敛成唯一数据源后，任何一处刷新都会同步到两处，页面内数字恒等。
 */
const summary = reactive<SubmissionSummary>({ unsubmitted: 0, pendingReceipt: 0, received: 0 })

/** 请求代次：并发或乱序返回时只采纳最后一次请求的结果，避免旧计数覆盖新计数 */
let generation = 0

/**
 * 拉取交单汇总（服务端口径：待审核 + 未交单 + 未删除 + 排除已合并）。
 * 失败保留上一次计数，不清零闪烁。
 */
export const loadSubmissionSummary = (): Promise<void> => {
  if (!localStorage.getItem('user_token')) return Promise.resolve()
  const gen = ++generation
  return get<SubmissionSummary>('/user/orders/submission-summary')
    .then((res) => {
      if (gen !== generation) return
      if (res.code === 0 && res.data) {
        summary.unsubmitted = res.data.unsubmitted || 0
        summary.pendingReceipt = res.data.pendingReceipt || 0
        summary.received = res.data.received || 0
      }
    })
    .catch((error: unknown) => {
      logger.error('获取交单汇总失败:', { error: getErrorMessage(error) })
    })
}

/** 退出登录 / 切换账号时清空，避免把上一个账号的计数带给下一个账号 */
export const resetSubmissionSummary = () => {
  generation += 1
  summary.unsubmitted = 0
  summary.pendingReceipt = 0
  summary.received = 0
}

/** 组件内读取交单汇总（交单中心页签与底部角标共用同一份状态） */
export const useSubmissionSummary = () => ({
  summary,
  loadSummary: loadSubmissionSummary,
})
