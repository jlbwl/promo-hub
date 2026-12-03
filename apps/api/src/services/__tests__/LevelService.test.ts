import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const referralMocks = vi.hoisted(() => ({
  claimJobRun: vi.fn(),
  computeLevelStats: vi.fn(),
  findJobRun: vi.fn(),
  finishJobRun: vi.fn(),
  getReferralSettings: vi.fn(),
  listEnabledLevels: vi.fn(),
  listUserLevelsForRecalc: vi.fn(),
  updateUserLevelFraud: vi.fn(),
  updateUserLevelRank: vi.fn(),
}))

const logMocks = vi.hoisted(() => ({
  insertOperationLog: vi.fn(),
}))

vi.mock('../../data/referral.js', () => referralMocks)
vi.mock('../../data/log.js', () => logMocks)
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { levelService } from '../LevelService.js'

const LEVELS = [
  { id: 'l1', levelCode: 'bronze', levelName: '青铜', minInviteCount: 0, minOrderCount: 0, commissionRateBps: 300, prepayBonusPoints: 0, enabled: 1, sortOrder: 1 },
  { id: 'l2', levelCode: 'silver', levelName: '白银', minInviteCount: 5, minOrderCount: 10, commissionRateBps: 500, prepayBonusPoints: 5, enabled: 1, sortOrder: 2 },
  { id: 'l3', levelCode: 'gold', levelName: '黄金', minInviteCount: 20, minOrderCount: 50, commissionRateBps: 800, prepayBonusPoints: 10, enabled: 1, sortOrder: 3 },
]

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'u1',
    currentLevelCode: 'bronze',
    maxLevelCode: 'bronze',
    commissionRateBps: 300,
    prepayBonusPoints: 0,
    inviteCount: 0,
    teamOrderCount: 0,
    passRateBps30d: null,
    orderCount30d: 0,
    prepayFrozen: 0,
    frozenReason: '',
    levelChangedAt: null,
    statsUpdatedAt: null,
    ...overrides,
  }
}

function stats(overrides: Record<string, unknown> = {}) {
  return {
    inviteCount: 0,
    teamOrderCount: 0,
    passCount30d: 0,
    rejectCount30d: 0,
    orderCount30d: 0,
    ...overrides,
  }
}

const SETTINGS = {
  id: 1,
  node1RewardCents: 0,
  node2RewardCents: 0,
  node2OrderTarget: 0,
  node2WindowDays: 0,
  observationDays: 7,
  attributionWindowDays: 30,
  passRateRedlineBps: 1000,
  fraudMinOrderCount: 20,
  prepayCapPercent: 85,
  withdrawMinCents: 0,
  withdrawBatchDays: '[]',
  freezeEnabled: 1,
}

function scanOnce(rows: ReturnType<typeof userRow>[]) {
  referralMocks.listUserLevelsForRecalc.mockResolvedValueOnce(rows).mockResolvedValue([])
}

const envKeys = ['REFERRAL_LEVEL_ENABLED'] as const
const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))

describe('LevelService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.REFERRAL_LEVEL_ENABLED = 'true'
    referralMocks.findJobRun.mockResolvedValue(null)
    referralMocks.claimJobRun.mockResolvedValue(true)
    referralMocks.finishJobRun.mockResolvedValue(undefined)
    referralMocks.getReferralSettings.mockResolvedValue(SETTINGS)
    referralMocks.listEnabledLevels.mockResolvedValue(LEVELS)
    referralMocks.listUserLevelsForRecalc.mockResolvedValue([])
    referralMocks.updateUserLevelRank.mockResolvedValue(undefined)
    referralMocks.updateUserLevelFraud.mockResolvedValue(undefined)
    logMocks.insertOperationLog.mockResolvedValue(undefined)
  })

  afterEach(() => {
    for (const key of envKeys) {
      const value = originalEnv[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  describe('开关关闭', () => {
    it('等级任务与风控任务均跳过，不扫描用户', async () => {
      process.env.REFERRAL_LEVEL_ENABLED = 'false'

      await expect(levelService.runFraudCheck('2026-11-26')).resolves.toEqual({
        skipped: true,
        stats: { disabled: true },
      })
      await expect(levelService.runLevelRecalc('2026-11-26')).resolves.toEqual({
        skipped: true,
        stats: { disabled: true },
      })
      expect(referralMocks.listUserLevelsForRecalc).not.toHaveBeenCalled()
      expect(referralMocks.updateUserLevelRank).not.toHaveBeenCalled()
    })
  })

  describe('runLevelRecalc 等级重算', () => {
    it('双条件达标时升级，同步最大等级、分成率与预付加点', async () => {
      scanOnce([userRow()])
      referralMocks.computeLevelStats.mockResolvedValue(stats({ inviteCount: 6, teamOrderCount: 12 }))

      const result = await levelService.runLevelRecalc('2026-11-26')

      expect(result).toMatchObject({ skipped: false, stats: { checked: 1, levelChanged: 1, failed: 0 } })
      expect(referralMocks.updateUserLevelRank).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'u1',
          currentLevelCode: 'silver',
          maxLevelCode: 'silver',
          commissionRateBps: 500,
          prepayBonusPoints: 5,
          inviteCount: 6,
          teamOrderCount: 12,
          levelChanged: true,
        })
      )
      expect(logMocks.insertOperationLog).toHaveBeenCalledWith(
        expect.objectContaining({ targetId: 'u1', reason: '等级自动重算' })
      )
    })

    it('当前等级可降，最大等级与分成率不降', async () => {
      scanOnce([userRow({ currentLevelCode: 'gold', maxLevelCode: 'gold', commissionRateBps: 800 })])
      referralMocks.computeLevelStats.mockResolvedValue(stats())

      await levelService.runLevelRecalc('2026-11-26')

      expect(referralMocks.updateUserLevelRank).toHaveBeenCalledWith(
        expect.objectContaining({
          currentLevelCode: 'bronze',
          maxLevelCode: 'gold',
          commissionRateBps: 800,
          prepayBonusPoints: 0,
          levelChanged: true,
        })
      )
    })

    it('历史最高等级已下线时保持原等级与原分成率', async () => {
      scanOnce([
        userRow({
          currentLevelCode: 'bronze',
          maxLevelCode: 'platinum',
          commissionRateBps: 900,
          prepayFrozen: 0,
        }),
      ])
      referralMocks.computeLevelStats.mockResolvedValue(stats())

      await levelService.runLevelRecalc('2026-11-26')

      expect(referralMocks.updateUserLevelRank).toHaveBeenCalledWith(
        expect.objectContaining({
          currentLevelCode: 'bronze',
          maxLevelCode: 'platinum',
          commissionRateBps: 900,
        })
      )
    })

    it('预付冻结时加点归零，等级与分成率仍按规则上升', async () => {
      scanOnce([
        userRow({
          currentLevelCode: 'silver',
          maxLevelCode: 'silver',
          commissionRateBps: 500,
          prepayFrozen: 1,
          frozenReason: '合格率过低',
        }),
      ])
      referralMocks.computeLevelStats.mockResolvedValue(stats({ inviteCount: 25, teamOrderCount: 60 }))

      await levelService.runLevelRecalc('2026-11-26')

      expect(referralMocks.updateUserLevelRank).toHaveBeenCalledWith(
        expect.objectContaining({
          currentLevelCode: 'gold',
          maxLevelCode: 'gold',
          commissionRateBps: 800,
          prepayBonusPoints: 0,
        })
      )
    })

    it('无匹配等级时保留原等级且不写更新', async () => {
      referralMocks.listEnabledLevels.mockResolvedValue([LEVELS[1]])
      scanOnce([userRow()])
      referralMocks.computeLevelStats.mockResolvedValue(stats())

      const result = await levelService.runLevelRecalc('2026-11-26')

      expect(result).toMatchObject({ skipped: false, stats: { checked: 1, levelChanged: 0 } })
      expect(referralMocks.updateUserLevelRank).not.toHaveBeenCalled()
    })

    it('等级表为空时直接返回配置缺失', async () => {
      referralMocks.listEnabledLevels.mockResolvedValue([])

      const result = await levelService.runLevelRecalc('2026-11-26')

      expect(result).toMatchObject({ skipped: false, stats: { checked: 0, noLevelConfig: true } })
      expect(referralMocks.listUserLevelsForRecalc).not.toHaveBeenCalled()
    })

    it('单用户计算失败不影响其他用户', async () => {
      scanOnce([userRow({ userId: 'u1' }), userRow({ userId: 'u2' })])
      referralMocks.computeLevelStats.mockImplementation(async (userId: string) => {
        if (userId === 'u1') throw new Error('db down')
        return stats({ inviteCount: 6, teamOrderCount: 12 })
      })

      const result = await levelService.runLevelRecalc('2026-11-26')

      expect(result).toMatchObject({ skipped: false, stats: { checked: 2, failed: 1 } })
      expect(referralMocks.updateUserLevelRank).toHaveBeenCalledTimes(1)
      expect(referralMocks.updateUserLevelRank).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u2', currentLevelCode: 'silver' })
      )
    })

    it('按游标分批扫描直到空批', async () => {
      scanOnce([userRow({ userId: 'u1' }), userRow({ userId: 'u2' })])
      referralMocks.computeLevelStats.mockResolvedValue(stats())

      await levelService.runLevelRecalc('2026-11-26')

      expect(referralMocks.listUserLevelsForRecalc).toHaveBeenNthCalledWith(1, '', 200)
      expect(referralMocks.listUserLevelsForRecalc).toHaveBeenNthCalledWith(2, 'u2', 200)
    })

    it('同一 runKey 已成功时跳过执行', async () => {
      referralMocks.findJobRun.mockResolvedValue({ status: 'success' })

      const result = await levelService.runLevelRecalc('2026-11-26')

      expect(result).toEqual({ skipped: true, stats: {} })
      expect(referralMocks.listUserLevelsForRecalc).not.toHaveBeenCalled()
    })

    it('占位失败时视为已被其他实例执行', async () => {
      referralMocks.claimJobRun.mockResolvedValue(false)

      const result = await levelService.runLevelRecalc('2026-11-26')

      expect(result).toEqual({ skipped: true, stats: {} })
      expect(referralMocks.listUserLevelsForRecalc).not.toHaveBeenCalled()
    })

    it('执行成功写入任务完成状态', async () => {
      referralMocks.listEnabledLevels.mockResolvedValue([])

      await levelService.runLevelRecalc('2026-11-26')

      expect(referralMocks.finishJobRun).toHaveBeenCalledWith(
        expect.stringMatching(/^job_/),
        'success',
        expect.objectContaining({ checked: 0, noLevelConfig: true }),
        null
      )
    })
  })

  describe('runFraudCheck 合格率风控', () => {
    it('样本超过阈值且合格率低于红线时冻结预付加成', async () => {
      scanOnce([userRow({ prepayFrozen: 0 })])
      referralMocks.computeLevelStats.mockResolvedValue(
        stats({ passCount30d: 2, rejectCount30d: 23, orderCount30d: 25 })
      )

      const result = await levelService.runFraudCheck('2026-11-26')

      expect(result).toMatchObject({ skipped: false, stats: { checked: 1, frozen: 1, unfrozen: 0 } })
      expect(referralMocks.updateUserLevelFraud).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'u1',
          passRateBps30d: 800,
          orderCount30d: 25,
          prepayFrozen: true,
        })
      )
      expect(logMocks.insertOperationLog).toHaveBeenCalledWith(
        expect.objectContaining({ targetId: 'u1', reason: '预付加成自动冻结' })
      )
    })

    it('样本量等于阈值时不冻结（需严格大于）', async () => {
      scanOnce([userRow()])
      referralMocks.computeLevelStats.mockResolvedValue(
        stats({ passCount30d: 10, rejectCount30d: 10, orderCount30d: 20 })
      )

      await levelService.runFraudCheck('2026-11-26')

      expect(referralMocks.updateUserLevelFraud).toHaveBeenCalledWith(
        expect.objectContaining({ prepayFrozen: false, passRateBps30d: 5000 })
      )
    })

    it('合格率恰好等于红线时不冻结', async () => {
      scanOnce([userRow()])
      referralMocks.computeLevelStats.mockResolvedValue(
        stats({ passCount30d: 2, rejectCount30d: 18, orderCount30d: 20 })
      )

      await levelService.runFraudCheck('2026-11-26')

      expect(referralMocks.updateUserLevelFraud).toHaveBeenCalledWith(
        expect.objectContaining({ prepayFrozen: false, passRateBps30d: 1000 })
      )
    })

    it('冻结开关关闭时即使合格率过低也不冻结', async () => {
      referralMocks.getReferralSettings.mockResolvedValue({ ...SETTINGS, freezeEnabled: 0 })
      scanOnce([userRow()])
      referralMocks.computeLevelStats.mockResolvedValue(
        stats({ passCount30d: 1, rejectCount30d: 30, orderCount30d: 31 })
      )

      const result = await levelService.runFraudCheck('2026-11-26')

      expect(result).toMatchObject({ skipped: false, stats: { frozen: 0 } })
      expect(referralMocks.updateUserLevelFraud).toHaveBeenCalledWith(
        expect.objectContaining({ prepayFrozen: false })
      )
    })

    it('条件解除后自动解冻并记录操作日志', async () => {
      scanOnce([userRow({ prepayFrozen: 1, frozenReason: '旧原因' })])
      referralMocks.computeLevelStats.mockResolvedValue(
        stats({ passCount30d: 50, rejectCount30d: 2, orderCount30d: 52 })
      )

      const result = await levelService.runFraudCheck('2026-11-26')

      expect(result).toMatchObject({ skipped: false, stats: { frozen: 0, unfrozen: 1 } })
      expect(referralMocks.updateUserLevelFraud).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u1', prepayFrozen: false, frozenReason: '' })
      )
      expect(logMocks.insertOperationLog).toHaveBeenCalledWith(
        expect.objectContaining({ targetId: 'u1', reason: '预付加成自动解冻' })
      )
    })

    it('无近 30 天样本时合格率为空且不冻结，只更新统计', async () => {
      scanOnce([userRow({ prepayFrozen: 1 })])
      referralMocks.computeLevelStats.mockResolvedValue(stats({ orderCount30d: 5 }))

      await levelService.runFraudCheck('2026-11-26')

      expect(referralMocks.updateUserLevelFraud).toHaveBeenCalledWith(
        expect.objectContaining({ passRateBps30d: null, orderCount30d: 5, prepayFrozen: false })
      )
    })

    it('未配置风控参数时按默认红线与默认单量阈值判断', async () => {
      referralMocks.getReferralSettings.mockResolvedValue(null)
      scanOnce([userRow()])
      referralMocks.computeLevelStats.mockResolvedValue(
        stats({ passCount30d: 2, rejectCount30d: 20, orderCount30d: 22 })
      )

      await levelService.runFraudCheck('2026-11-26')

      expect(referralMocks.updateUserLevelFraud).toHaveBeenCalledWith(
        expect.objectContaining({ prepayFrozen: true })
      )
    })

    it('已冻结用户满足条件时不重复计数也不重复写日志', async () => {
      scanOnce([userRow({ prepayFrozen: 1 })])
      referralMocks.computeLevelStats.mockResolvedValue(
        stats({ passCount30d: 1, rejectCount30d: 30, orderCount30d: 31 })
      )

      const result = await levelService.runFraudCheck('2026-11-26')

      expect(result).toMatchObject({ skipped: false, stats: { frozen: 0, unfrozen: 0 } })
      expect(logMocks.insertOperationLog).not.toHaveBeenCalled()
    })
  })

  describe('runLevelMaintenance 合并扫描（P2 修复）', () => {
    it('同一批用户只统计一次 stats，同时应用风控与等级重算', async () => {
      scanOnce([
        userRow({ userId: 'u1' }),
        userRow({ userId: 'u2', currentLevelCode: 'silver', maxLevelCode: 'silver', commissionRateBps: 500 }),
      ])
      referralMocks.computeLevelStats.mockImplementation(async (userId: string) =>
        userId === 'u1'
          ? // 合格率触红线（384bps < 1000bps）且单量超阈值 → 冻结；邀请/单量达标 → 升白银
            stats({ inviteCount: 6, teamOrderCount: 12, passCount30d: 1, rejectCount30d: 25, orderCount30d: 30 })
          : stats({ inviteCount: 6, teamOrderCount: 12 })
      )

      const result = await levelService.runLevelMaintenance('2026-11-26')

      // 幂等键：合并任务以 level_maintenance 名义认领
      expect(referralMocks.claimJobRun).toHaveBeenCalledWith(
        expect.any(String), 'level_maintenance', '2026-11-26'
      )
      // 两个用户各统计一次（合并前是 4 次）
      expect(referralMocks.computeLevelStats).toHaveBeenCalledTimes(2)
      // 风控：u1 冻结，u2 不冻结
      expect(referralMocks.updateUserLevelFraud).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u1', prepayFrozen: true })
      )
      expect(referralMocks.updateUserLevelFraud).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u2', prepayFrozen: false })
      )
      // 等级：两用户各重算一次，u1 升白银
      expect(referralMocks.updateUserLevelRank).toHaveBeenCalledTimes(2)
      expect(referralMocks.updateUserLevelRank).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u1', currentLevelCode: 'silver', levelChanged: true })
      )
      expect(result).toMatchObject({
        skipped: false,
        stats: { checked: 2, frozen: 1, unfrozen: 0, levelChanged: 1, failed: 0 },
      })
    })

    it('无等级配置时只执行风控部分，不更新等级', async () => {
      referralMocks.listEnabledLevels.mockResolvedValue([])
      scanOnce([userRow({ userId: 'u1' })])
      referralMocks.computeLevelStats.mockResolvedValue(
        stats({ passCount30d: 1, rejectCount30d: 25, orderCount30d: 30 })
      )

      const result = await levelService.runLevelMaintenance('2026-11-26')

      expect(referralMocks.updateUserLevelFraud).toHaveBeenCalledTimes(1)
      expect(referralMocks.updateUserLevelRank).not.toHaveBeenCalled()
      expect(result).toMatchObject({
        skipped: false,
        stats: { checked: 1, frozen: 1, levelChanged: 0, noLevelConfig: true },
      })
    })

    it('开关关闭时跳过，不扫描用户', async () => {
      process.env.REFERRAL_LEVEL_ENABLED = 'false'

      await expect(levelService.runLevelMaintenance('2026-11-26')).resolves.toEqual({
        skipped: true,
        stats: { disabled: true },
      })
      expect(referralMocks.listUserLevelsForRecalc).not.toHaveBeenCalled()
    })
  })
})