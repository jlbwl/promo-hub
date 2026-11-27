export interface ReferralFeatures {
  bindEnabled: boolean
  node1Enabled: boolean
  levelEnabled: boolean
  prepayBonusEnabled: boolean
  shareEnabled: boolean
  shareMode: 'off' | 'shadow' | 'live'
  withdrawEnabled: boolean
  inviteCenterVisible: boolean
  earningsVisible: boolean
}

export interface ReferralLevel {
  currentLevelCode: string
  maxLevelCode: string
  commissionRateBps: number
  prepayBonusPoints: number
  prepayFrozen?: boolean
  frozenReason?: string
}

export interface ReferralLevelRule {
  levelCode: string
  levelName: string
  minInviteCount: number
  minOrderCount: number
  commissionRateBps: number
  prepayBonusPoints: number
  sortOrder: number
}

export interface ReferralOverview {
  inviteCode: string
  invitePath: string
  totalInviteCount: number
  validInviteCount: number
  pendingInviteCount: number
  level: ReferralLevel
  rewards: {
    node1Cents: number
    node2Cents: number
    node2OrderTarget: number
    node2WindowDays: number
    observationDays: number
  }
  features: ReferralFeatures
}

export interface InviteeRelation {
  id: string
  inviteePhoneMasked: string
  status: string
  node1Status: string
  node2Status: string
  observeStatus: string
  boundAt: string
}

export interface WalletWithdrawSettings {
  enabled: boolean
  minCents: number
  minYuan: string
  batchDays: string
}

export interface WalletOverview {
  userId: string
  availableCents: number
  pendingCents: number
  frozenCents: number
  withdrawnCents: number
  availableYuan: string
  pendingYuan: string
  frozenYuan: string
  withdrawnYuan: string
  level: ReferralLevel
  withdraw: WalletWithdrawSettings
}

export interface WalletRecord {
  id: string
  type: string
  direction: number
  amountCents: number
  amountYuan: string
  status: string
  settleDate: string | null
  orderId: string
  rateBps: number
  remark: string
  createdAt: string
}

export interface WithdrawalRecord {
  id: string
  amountCents: number
  amountYuan: string
  status: string
  payMethod: string
  accountName: string
  accountNoMasked: string
  batchId: string
  appliedAt: string
  reviewedAt: string | null
  paidAt: string | null
  failReason: string
}

export interface VerificationView {
  status: 'none' | 'pending' | 'approved' | 'rejected'
  realNameMasked: string
  idCardMasked: string
  submittedAt: string | null
  reviewedAt: string | null
  rejectReason: string
}

export interface Paged<T> {
  list: T[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export const WALLET_RECORD_TYPE_LABELS: Record<string, string> = {
  invite_node1: '节点 1 奖励',
  invite_node2: '节点 2 奖励',
  referral_share: '邀请分成',
  referral_reversal: '驳回冲正',
  admin_adjust: '人工调整',
}

export const WALLET_RECORD_STATUS_LABELS: Record<string, string> = {
  pending: '待结算',
  available: '已结算',
  canceled: '已取消',
}

export const WITHDRAW_STATUS_LABELS: Record<string, string> = {
  applied: '待审核',
  approved: '待打款',
  paid: '已打款',
  canceled: '已驳回',
  failed: '打款失败',
}

export const RELATION_STATUS_LABELS: Record<string, string> = {
  pending_verify: '待实名',
  active: '已生效',
  frozen: '已冻结',
  invalid: '无效',
}

export const NODE2_STATUS_LABELS: Record<string, string> = {
  waiting: '累计单量中',
  granted: '已达成',
  expired: '已过期',
}

export function parseYuanToCents(input: string): number | null {
  const text = String(input ?? '').trim()
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null
  const cents = Math.round(Number(text) * 100)
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null
}

export function formatRate(rateBps: number): string {
  return `${(Number(rateBps || 0) / 100).toFixed(2).replace(/\.?0+$/, '')}%`
}

/** 后台上发的是逗号分隔的批次日（如 10,25），展示时补上“日” */
export function formatBatchDays(raw: string): string {
  const days = String(raw ?? '')
    .split(',')
    .map((item) => Number.parseInt(item.trim(), 10))
    .filter((day) => Number.isInteger(day) && day >= 1 && day <= 31)
  return Array.from(new Set(days))
    .sort((a, b) => a - b)
    .map((day) => `${day} 日`)
    .join('、')
}