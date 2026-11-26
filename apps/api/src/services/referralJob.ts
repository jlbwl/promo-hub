import { randomUUID } from 'node:crypto'
import { getErrorMessage } from '@promo/shared'
import { claimJobRun, findJobRun, finishJobRun } from '../data/referral.js'
import logger from '../utils/logger.js'

export interface ReferralJobResult {
  skipped: boolean
  stats: Record<string, unknown>
}

/**
 * 拉新任务通用幂等壳：同一 (jobName, runKey) 只成功执行一次，
 * 失败或运行超过 30 分钟的任务允许重试。
 */
export async function withReferralJob(
  jobName: string,
  runKey: string,
  fn: () => Promise<Record<string, unknown>>
): Promise<ReferralJobResult> {
  const existing = await findJobRun(jobName, runKey)
  if (existing?.status === 'success') {
    return { skipped: true, stats: {} }
  }
  const jobId = `job_${randomUUID().replace(/-/g, '')}`
  const claimed = await claimJobRun(jobId, jobName, runKey)
  if (!claimed) return { skipped: true, stats: {} }

  try {
    const stats = await fn()
    await finishJobRun(jobId, 'success', stats, null)
    return { skipped: false, stats }
  } catch (error) {
    const message = getErrorMessage(error)
    await finishJobRun(jobId, 'failed', null, message.slice(0, 2000)).catch((finishError) => {
      logger.error('[referral] 任务失败状态写入失败', {
        jobName,
        runKey,
        error: getErrorMessage(finishError),
      })
    })
    throw error
  }
}