export const REFERRAL_INVITE_STORAGE_KEY = 'referral_invite'

export interface StoredReferralInvite {
  code: string
  touchId: string
  expiresAt: string
}

export function normalizeInviteCodeInput(raw?: string | null): string {
  if (!raw) return ''
  return String(raw)
    .trim()
    .toUpperCase()
    .replace(/[\s-]/g, '')
}

export function saveStoredReferralInvite(invite: StoredReferralInvite): void {
  sessionStorage.setItem(REFERRAL_INVITE_STORAGE_KEY, JSON.stringify(invite))
}

export function clearStoredReferralInvite(): void {
  sessionStorage.removeItem(REFERRAL_INVITE_STORAGE_KEY)
}

export function readStoredReferralInvite(): StoredReferralInvite | null {
  const raw = sessionStorage.getItem(REFERRAL_INVITE_STORAGE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredReferralInvite>
    const code = normalizeInviteCodeInput(parsed.code)
    const touchId = typeof parsed.touchId === 'string' ? parsed.touchId : ''
    const expiresAt = typeof parsed.expiresAt === 'string' ? parsed.expiresAt : ''
    if (!code || !touchId) {
      clearStoredReferralInvite()
      return null
    }
    const expiresTime = Date.parse(expiresAt)
    if (Number.isFinite(expiresTime) && expiresTime <= Date.now()) {
      clearStoredReferralInvite()
      return null
    }
    return { code, touchId, expiresAt }
  } catch {
    clearStoredReferralInvite()
    return null
  }
}

/**
 * 登录时解析邀请参数：预填码与 touchId 必须同源才一起提交，
 * 用户手工改写邀请码后只按「手填码即时归因」处理。
 */
export function resolveInvitePayload(rawCode: string): {
  inviteCode?: string
  inviteTouchId?: string
} {
  const code = normalizeInviteCodeInput(rawCode)
  if (!code) return {}
  const stored = readStoredReferralInvite()
  if (stored && stored.code === code) {
    return { inviteCode: code, inviteTouchId: stored.touchId }
  }
  return { inviteCode: code }
}