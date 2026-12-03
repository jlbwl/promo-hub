import { getErrorMessage } from '@promo/shared'
import { referralFlags } from '../config/referral.js'
import {
  computeLevelStats,
  getReferralSettings,
  listEnabledLevels,
  listUserLevelsForRecalc,
  updateUserLevelFraud,
  updateUserLevelRank,
  type InviteLevelRow,
  type LevelStatsRow,
  type ReferralSettingsRow,
  type UserLevelRow,
} from '../data/referral.js'
import { insertOperationLog } from '../data/log.js'
import logger from '../utils/logger.js'
import { beijingDateKey } from '../utils/referralTime.js'
import { withReferralJob, type ReferralJobResult } from './referralJob.js'

const SCAN_BATCH_SIZE = 200
const DEFAULT_PASS_RATE_REDLINE_BPS = 1000
const DEFAULT_FRAUD_MIN_ORDER_COUNT = 20

const toInt = (value: unknown, fallback = 0): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback
}

const rankOf = (levels: InviteLevelRow[], code: string): number =>
  levels.findIndex((level) => level.levelCode === code)

function pickCurrentLevel(
  levels: InviteLevelRow[],
  stats: LevelStatsRow
): InviteLevelRow | null {
  const inviteCount = toInt(stats.inviteCount)
  const teamOrderCount = toInt(stats.teamOrderCount)
  let best: InviteLevelRow | null = null
  for (const level of levels) {
    if (
      inviteCount >= toInt(level.minInviteCount) &&
      teamOrderCount >= toInt(level.minOrderCount)
    ) {
      best = level
    }
  }
  return best
}

function decideRank(
  existing: UserLevelRow,
  levels: InviteLevelRow[],
  current: InviteLevelRow
): {
  currentLevelCode: string
  maxLevelCode: string
  commissionRateBps: number
  prepayBonusPoints: number
  levelChanged: boolean
} {
  const bestRank = rankOf(levels, current.levelCode)
  const existingMaxRank = rankOf(levels, existing.maxLevelCode)
  // 历史最高等级：只升不降；已停用/下线的历史等级保持原样，避免误降分成率
  const bestWins = !existing.maxLevelCode || (existingMaxRank >= 0 && bestRank > existingMaxRank)
  const maxLevelCode = bestWins ? current.levelCode : existing.maxLevelCode
  const maxLevelRate = bestWins
    ? toInt(current.commissionRateBps)
    : existing.maxLevelCode
      ? toInt(existing.commissionRateBps)
      : toInt(current.commissionRateBps)
  const commissionRateBps = Math.max(toInt(existing.commissionRateBps), maxLevelRate)
  const prepayFrozen = Boolean(Number(existing.prepayFrozen))

  return {
    currentLevelCode: current.levelCode,
    maxLevelCode,
    commissionRateBps,
    prepayBonusPoints: prepayFrozen ? 0 : toInt(current.prepayBonusPoints),
    levelChanged:
      current.levelCode !== existing.currentLevelCode || maxLevelCode !== existing.maxLevelCode,
  }
}

function decideFraud(
  stats: LevelStatsRow,
  settings: ReferralSettingsRow | null
): { passRateBps30d: number | null; orderCount30d: number; frozen: boolean; reason: string } {
  const passCount = toInt(stats.passCount30d)
  const rejectCount = toInt(stats.rejectCount30d)
  const sample = passCount + rejectCount
  const passRateBps30d = sample > 0 ? Math.round((passCount * 10000) / sample) : null
  const orderCount30d = Math.max(sample, toInt(stats.orderCount30d))
  const freezeEnabled = settings ? Boolean(Number(settings.freezeEnabled)) : true
  const redlineBps = toInt(settings?.passRateRedlineBps, DEFAULT_PASS_RATE_REDLINE_BPS)
  const minOrderCount = toInt(settings?.fraudMinOrderCount, DEFAULT_FRAUD_MIN_ORDER_COUNT)
  const shouldFreeze =
    freezeEnabled &&
    passRateBps30d !== null &&
    orderCount30d > minOrderCount &&
    passRateBps30d < redlineBps

  return {
    passRateBps30d,
    orderCount30d,
    frozen: shouldFreeze,
    reason: shouldFreeze
      ? `近30天合格率 ${(passRateBps30d / 100).toFixed(2)}%，低于红线 ${(redlineBps / 100).toFixed(2)}%（单量 ${orderCount30d}）`
      : '',
  }
}

async function writeLevelChangeLog(
  userId: string,
  reason: string,
  detail: Record<string, unknown>
): Promise<void> {
  try {
    await insertOperationLog({
      adminId: 'system',
      adminPhone: '',
      adminName: '系统任务',
      operationType: 'update',
      targetType: 'user',
      targetId: userId,
      targetName: userId,
      reason,
      detail: JSON.stringify(detail).slice(0, 2000),
    })
  } catch (error) {
    logger.warn('[referral] 等级变动操作日志写入失败', {
      userId,
      error: getErrorMessage(error),
    })
  }
}

export const levelService = {
  /**
   * 合格率风控：近 30 天 (approved+settled)/(approved+settled+rejected) < 红线
   * 且样本量 > 阈值时冻结预付加成；条件解除或开关关闭时自动解冻。
   */
  async runFraudCheck(runKey: string = beijingDateKey()): Promise<ReferralJobResult> {
    if (!referralFlags.levelEnabled) {
      return { skipped: true, stats: { disabled: true } }
    }

    return withReferralJob('fraud_check', runKey, async () => {
      const settings = await getReferralSettings()
      let checked = 0
      let frozen = 0
      let unfrozen = 0
      let failed = 0
      let lastUserId = ''

      for (;;) {
        const rows = await listUserLevelsForRecalc(lastUserId, SCAN_BATCH_SIZE)
        if (rows.length === 0) break

        for (const row of rows) {
          lastUserId = row.userId
          checked += 1
          try {
            const stats = await computeLevelStats(row.userId)
            const decision = decideFraud(stats, settings)
            const wasFrozen = Boolean(Number(row.prepayFrozen))
            await updateUserLevelFraud({
              userId: row.userId,
              passRateBps30d: decision.passRateBps30d,
              orderCount30d: decision.orderCount30d,
              prepayFrozen: decision.frozen,
              frozenReason: decision.reason,
            })
            if (decision.frozen && !wasFrozen) {
              frozen += 1
              await writeLevelChangeLog(row.userId, '预付加成自动冻结', {
                passRateBps30d: decision.passRateBps30d,
                orderCount30d: decision.orderCount30d,
              })
            } else if (!decision.frozen && wasFrozen) {
              unfrozen += 1
              await writeLevelChangeLog(row.userId, '预付加成自动解冻', {
                passRateBps30d: decision.passRateBps30d,
                orderCount30d: decision.orderCount30d,
              })
            }
          } catch (error) {
            failed += 1
            logger.warn('[referral] 合格率重算失败', {
              userId: row.userId,
              error: getErrorMessage(error),
            })
          }
        }
      }

      return { checked, frozen, unfrozen, failed }
    })
  },

  /**
   * 等级重算：有效邀请数与团队 settled 单量双条件匹配当前等级；
   * 历史最高等级只升不降，分成率永不下降，预付加点跟随当前等级。
   */
  async runLevelRecalc(runKey: string = beijingDateKey()): Promise<ReferralJobResult> {
    if (!referralFlags.levelEnabled) {
      return { skipped: true, stats: { disabled: true } }
    }

    return withReferralJob('level_recalc', runKey, async () => {
      const levels = await listEnabledLevels()
      if (levels.length === 0) {
        return { checked: 0, levelChanged: 0, failed: 0, noLevelConfig: true }
      }

      let checked = 0
      let levelChanged = 0
      let failed = 0
      let lastUserId = ''

      for (;;) {
        const rows = await listUserLevelsForRecalc(lastUserId, SCAN_BATCH_SIZE)
        if (rows.length === 0) break

        for (const row of rows) {
          lastUserId = row.userId
          checked += 1
          try {
            const stats = await computeLevelStats(row.userId)
            const current = pickCurrentLevel(levels, stats)
            if (!current) {
              logger.warn('[referral] 无匹配等级，保留原等级', { userId: row.userId })
              continue
            }
            const decision = decideRank(row, levels, current)
            await updateUserLevelRank({
              userId: row.userId,
              currentLevelCode: decision.currentLevelCode,
              maxLevelCode: decision.maxLevelCode,
              commissionRateBps: decision.commissionRateBps,
              prepayBonusPoints: decision.prepayBonusPoints,
              inviteCount: toInt(stats.inviteCount),
              teamOrderCount: toInt(stats.teamOrderCount),
              levelChanged: decision.levelChanged,
            })
            if (decision.levelChanged) {
              levelChanged += 1
              await writeLevelChangeLog(row.userId, '等级自动重算', {
                from: row.currentLevelCode,
                to: decision.currentLevelCode,
                maxFrom: row.maxLevelCode,
                maxTo: decision.maxLevelCode,
                commissionRateBps: decision.commissionRateBps,
                inviteCount: toInt(stats.inviteCount),
                teamOrderCount: toInt(stats.teamOrderCount),
              })
            }
          } catch (error) {
            failed += 1
            logger.warn('[referral] 等级重算失败', {
              userId: row.userId,
              error: getErrorMessage(error),
            })
          }
        }
      }

      return { checked, levelChanged, failed }
    })
  },

  /**
   * 等级维护合并扫描：合格率风控 + 等级重算共用一次全表分页扫描与每用户 stats。
   * 避免 fraud_check / level_recalc 两个任务各自全扫 user_level 并对同一批用户
   * 重复执行 computeLevelStats（每日两次 O(N) 点查 → 一次）。
   * 两个独立入口（runFraudCheck / runLevelRecalc）保留，供管理端手动触发。
   */
  async runLevelMaintenance(runKey: string = beijingDateKey()): Promise<ReferralJobResult> {
    if (!referralFlags.levelEnabled) {
      return { skipped: true, stats: { disabled: true } }
    }

    return withReferralJob('level_maintenance', runKey, async () => {
      const settings = await getReferralSettings()
      const levels = await listEnabledLevels()

      let checked = 0
      let frozen = 0
      let unfrozen = 0
      let levelChanged = 0
      let failed = 0
      let lastUserId = ''

      for (;;) {
        const rows = await listUserLevelsForRecalc(lastUserId, SCAN_BATCH_SIZE)
        if (rows.length === 0) break

        for (const row of rows) {
          lastUserId = row.userId
          checked += 1
          try {
            const stats = await computeLevelStats(row.userId)

            // 合格率风控（与 runFraudCheck 同口径）
            const fraud = decideFraud(stats, settings)
            const wasFrozen = Boolean(Number(row.prepayFrozen))
            await updateUserLevelFraud({
              userId: row.userId,
              passRateBps30d: fraud.passRateBps30d,
              orderCount30d: fraud.orderCount30d,
              prepayFrozen: fraud.frozen,
              frozenReason: fraud.reason,
            })
            if (fraud.frozen && !wasFrozen) {
              frozen += 1
              await writeLevelChangeLog(row.userId, '预付加成自动冻结', {
                passRateBps30d: fraud.passRateBps30d,
                orderCount30d: fraud.orderCount30d,
              })
            } else if (!fraud.frozen && wasFrozen) {
              unfrozen += 1
              await writeLevelChangeLog(row.userId, '预付加成自动解冻', {
                passRateBps30d: fraud.passRateBps30d,
                orderCount30d: fraud.orderCount30d,
              })
            }

            // 等级重算（与 runLevelRecalc 同口径）；无等级配置时只做风控部分
            if (levels.length > 0) {
              const current = pickCurrentLevel(levels, stats)
              if (!current) {
                logger.warn('[referral] 无匹配等级，保留原等级', { userId: row.userId })
                continue
              }
              const decision = decideRank(row, levels, current)
              await updateUserLevelRank({
                userId: row.userId,
                currentLevelCode: decision.currentLevelCode,
                maxLevelCode: decision.maxLevelCode,
                commissionRateBps: decision.commissionRateBps,
                prepayBonusPoints: decision.prepayBonusPoints,
                inviteCount: toInt(stats.inviteCount),
                teamOrderCount: toInt(stats.teamOrderCount),
                levelChanged: decision.levelChanged,
              })
              if (decision.levelChanged) {
                levelChanged += 1
                await writeLevelChangeLog(row.userId, '等级自动重算', {
                  from: row.currentLevelCode,
                  to: decision.currentLevelCode,
                  maxFrom: row.maxLevelCode,
                  maxTo: decision.maxLevelCode,
                  commissionRateBps: decision.commissionRateBps,
                  inviteCount: toInt(stats.inviteCount),
                  teamOrderCount: toInt(stats.teamOrderCount),
                })
              }
            }
          } catch (error) {
            failed += 1
            logger.warn('[referral] 等级维护失败', {
              userId: row.userId,
              error: getErrorMessage(error),
            })
          }
        }
      }

      return { checked, frozen, unfrozen, levelChanged, failed, noLevelConfig: levels.length === 0 }
    })
  },
}