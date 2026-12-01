/**
 * 拉新激励特性开关。
 *
 * 每次读取环境变量，便于测试与灰度时热更新；除调度开关 `jobsEnabled` 外默认全部关闭，
 * 资金相关能力（绑定/分级/预付奖励/分享/提现）必须显式开启，关闭时不得产生对应资金流水。
 * `jobsEnabled` 默认值为 `NODE_ENV !== 'test'`，即生产环境默认开启小时级调度器。
 */
export type ReferralShareMode = 'off' | 'shadow' | 'live'

function readFlag(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase()
  if (!raw) return fallback
  if (['1', 'true', 'on', 'yes'].includes(raw)) return true
  if (['0', 'false', 'off', 'no'].includes(raw)) return false
  return fallback
}

export const referralFlags = {
  get bindEnabled(): boolean {
    return readFlag('REFERRAL_BIND_ENABLED', false)
  },
  get node1Enabled(): boolean {
    return readFlag('REFERRAL_NODE1_ENABLED', false)
  },
  get levelEnabled(): boolean {
    return readFlag('REFERRAL_LEVEL_ENABLED', false)
  },
  get prepayBonusEnabled(): boolean {
    return readFlag('REFERRAL_PREPAY_BONUS_ENABLED', false)
  },
  get shareEnabled(): boolean {
    return readFlag('REFERRAL_SHARE_ENABLED', false)
  },
  get withdrawEnabled(): boolean {
    return readFlag('REFERRAL_WITHDRAW_ENABLED', false)
  },
  get shareMode(): ReferralShareMode {
    const raw = process.env.REFERRAL_SHARE_MODE?.trim().toLowerCase()
    return raw === 'shadow' || raw === 'live' ? raw : 'off'
  },
  get jobsEnabled(): boolean {
    return readFlag('REFERRAL_JOBS_ENABLED', process.env.NODE_ENV !== 'test')
  },
}