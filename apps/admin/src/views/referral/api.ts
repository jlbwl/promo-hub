/**
 * 拉新激励管理端接口封装。
 *
 * 金额一律使用整数分（*Cents）；列表中的手机号均为后端掩码结果，
 * 实名明文只能通过显式 reveal 接口获取（后端强制写查看审计）。
 */
import { get, post, put } from '@promo/shared/utils/request'
import type { PaginatedResponse } from '@promo/shared/types'

export interface ReferralLevel {
  levelCode: string
  levelName: string
  minInviteCount: number
  minOrderCount: number
  commissionRateBps: number
  prepayBonusPoints: number
  enabled: boolean
  sortOrder: number
  updatedAt: string | null
}

export interface ReferralSettings {
  node1RewardCents: number
  node1RewardYuan: string
  node2RewardCents: number
  node2RewardYuan: string
  node2OrderTarget: number
  node2WindowDays: number
  observationDays: number
  attributionWindowDays: number
  passRateRedlineBps: number
  fraudMinOrderCount: number
  prepayCapPercent: number
  withdrawMinCents: number
  withdrawMinYuan: string
  withdrawBatchDays: string
  freezeEnabled: boolean
  updatedBy: string
  updatedAt: string | null
}

export type ReferralRelationStatus = 'pending_verify' | 'active' | 'frozen' | 'invalid'

export interface ReferralRelation {
  id: string
  inviterId: string
  inviteeId: string
  inviteCode: string
  channel: string
  status: ReferralRelationStatus
  node1Status: string
  node2Status: string
  observeStatus: string
  abnormalReason: string
  boundAt: string
  inviterPhoneMasked: string
  inviteePhoneMasked: string
  inviterName: string | null
  inviteeName: string | null
}

export type VerificationStatus = 'pending' | 'approved' | 'rejected'

export interface ReferralVerification {
  id: string
  userId: string
  realNameMasked: string
  idCardMasked: string
  status: VerificationStatus
  submitIp: string
  submittedAt: string
  reviewedAt: string | null
  reviewedBy: string
  rejectReason: string
  nickname: string | null
  phoneMasked: string
  relationId: string | null
  inviterId: string | null
  relationStatus: string | null
  abnormalReason: string | null
  node1Status: string | null
  boundAt: string | null
  inviterPhoneMasked: string
}

export interface VerificationReveal {
  verificationId: string
  userId: string
  realName: string
  idCard: string
}

export interface VerificationReviewResult {
  verificationId: string
  userId: string
  status: VerificationStatus
  alreadyReviewed: boolean
  node1Granted: boolean
  node1RewardCents: number
}

export type WithdrawStatus = 'applied' | 'approved' | 'paid' | 'failed' | 'canceled'

export interface AdminWithdrawal {
  id: string
  userId: string
  amountCents: number
  amountYuan: string
  status: WithdrawStatus
  customerId: string
  payMethod: string
  accountName: string
  accountNoMasked: string
  batchId: string
  appliedAt: string
  reviewedBy: string
  reviewedAt: string | null
  paidAt: string | null
  voucherUrl: string
  failReason: string
  phone: string
  name: string
}

export interface WithdrawalAccountReveal {
  withdrawalId: string
  userId: string
  payMethod: string
  accountName: string
  accountNo: string
  amountCents: number
  amountYuan: string
  status: WithdrawStatus
}

export interface WithdrawBatch {
  id: string
  batchNo: string
  settleDate: string
  totalCents: number
  totalYuan: string
  userCount: number
  status: string
  createdBy: string
  createdAt: string
  exportedAt: string | null
  completedAt: string | null
}

export interface AdminWallet {
  userId: string
  availableCents: number
  pendingCents: number
  frozenCents: number
  withdrawnCents: number
  availableYuan: string
  pendingYuan: string
  frozenYuan: string
  withdrawnYuan: string
  updatedAt: string | null
  phone: string
  name: string
}

export interface WalletRecord {
  id: string
  userId: string
  type: string
  direction: number
  amountCents: number
  amountYuan: string
  status: string
  settleDate: string | null
  orderId: string
  inviteeId: string
  inviteRelationId: string
  rateBps: number
  isShadow: boolean
  remark: string
  createdAt: string
  phone: string
  name: string
  calcSnapshot: unknown
}

export interface WalletAdjustResult {
  applied: boolean
  idempotencyKey: string
  amountCents: number
  wallet: AdminWallet
}

export interface ReconciliationMismatch {
  userId: string
  availableCents: number
  pendingCents: number
  frozenCents: number
  withdrawnCents: number
  netCents: number
  orderIds: string[]
}

export interface ReconciliationResult {
  mismatchCount: number
  mismatches: ReconciliationMismatch[]
}

export interface ShadowReportMismatch {
  recordId: string
  userId: string
  type: string
  orderId: string
  amountCents: number
  expectedCents: number | null
  diffCents: number | null
  reason: string
}

export interface ShadowReportRecord {
  id: string
  userId: string
  type: string
  amountCents: number
  orderId: string
  inviteeId: string
  createdAt: string
}

export interface ShadowReportResult {
  startDate: string
  endDate: string
  mode: 'off' | 'shadow' | 'live'
  shareEnabled: boolean
  status: 'ok' | 'mismatch' | 'live_detected' | 'no_data'
  recordCount: number
  amountCents: number
  checkedCount: number
  mismatchCount: number
  mismatches: ShadowReportMismatch[]
  liveModeCount: number
  liveModeRecords: ShadowReportRecord[]
  truncated: boolean
}

export interface ReferralJobResult {
  job: string
  skipped: boolean
  stats: Record<string, unknown>
}

export async function fetchLevels(): Promise<ReferralLevel[]> {
  const res = await get<{ list: ReferralLevel[] }>('/admin/referral/levels')
  return res.data.list
}

export async function saveLevels(levels: ReferralLevel[]): Promise<ReferralLevel[]> {
  const res = await put<{ list: ReferralLevel[] }>('/admin/referral/levels', { levels })
  return res.data.list
}

export async function fetchSettings(): Promise<ReferralSettings> {
  const res = await get<ReferralSettings>('/admin/referral/settings')
  return res.data
}

export async function saveSettings(payload: Partial<ReferralSettings>): Promise<ReferralSettings> {
  const res = await put<ReferralSettings>('/admin/referral/settings', payload)
  return res.data
}

export async function fetchRelations(params: {
  status?: string
  keyword?: string
  page: number
  pageSize: number
}): Promise<PaginatedResponse<ReferralRelation>> {
  const res = await get<PaginatedResponse<ReferralRelation>>('/admin/referral/relations', params)
  return res.data
}

export async function freezeRelation(id: string, reason: string): Promise<void> {
  await post(`/admin/referral/relations/${id}/freeze`, { reason })
}

export async function unfreezeRelation(id: string): Promise<void> {
  await post(`/admin/referral/relations/${id}/unfreeze`)
}

export async function fetchVerifications(params: {
  status?: string
  page: number
  pageSize: number
}): Promise<PaginatedResponse<ReferralVerification>> {
  const res = await get<PaginatedResponse<ReferralVerification>>(
    '/admin/referral/verifications',
    params
  )
  return res.data
}

export async function revealVerification(id: string): Promise<VerificationReveal> {
  const res = await post<VerificationReveal>(`/admin/referral/verifications/${id}/reveal`)
  return res.data
}

export async function reviewVerification(
  id: string,
  action: 'approve' | 'reject',
  reason?: string
): Promise<VerificationReviewResult> {
  const res = await post<VerificationReviewResult>(`/admin/referral/verifications/${id}/review`, {
    action,
    reason,
  })
  return res.data
}

export async function fetchWithdrawals(params: {
  status?: string
  keyword?: string
  page: number
  pageSize: number
}): Promise<PaginatedResponse<AdminWithdrawal>> {
  const res = await get<PaginatedResponse<AdminWithdrawal>>('/admin/referral/withdrawals', params)
  return res.data
}

export async function revealWithdrawalAccount(id: string): Promise<WithdrawalAccountReveal> {
  const res = await post<WithdrawalAccountReveal>(
    `/admin/referral/withdrawals/${id}/reveal-account`
  )
  return res.data
}

export async function approveWithdrawal(id: string): Promise<AdminWithdrawal> {
  const res = await post<AdminWithdrawal>(`/admin/referral/withdrawals/${id}/approve`)
  return res.data
}

export async function rejectWithdrawal(id: string, reason: string): Promise<AdminWithdrawal> {
  const res = await post<AdminWithdrawal>(`/admin/referral/withdrawals/${id}/reject`, { reason })
  return res.data
}

export async function markWithdrawalPaid(
  id: string,
  voucherUrl: string
): Promise<AdminWithdrawal> {
  const res = await post<AdminWithdrawal>(`/admin/referral/withdrawals/${id}/paid`, { voucherUrl })
  return res.data
}

export async function markWithdrawalFailed(
  id: string,
  failReason: string
): Promise<AdminWithdrawal> {
  const res = await post<AdminWithdrawal>(`/admin/referral/withdrawals/${id}/fail`, { failReason })
  return res.data
}

export async function fetchBatches(params: {
  page: number
  pageSize: number
}): Promise<PaginatedResponse<WithdrawBatch>> {
  const res = await get<PaginatedResponse<WithdrawBatch>>(
    '/admin/referral/withdraw-batches',
    params
  )
  return res.data
}

export async function createBatch(settleDate: string): Promise<{
  batch: WithdrawBatch | null
  created: boolean
  attached: number
}> {
  const res = await post<{ batch: WithdrawBatch | null; created: boolean; attached: number }>(
    '/admin/referral/withdraw-batches',
    { settleDate }
  )
  return res.data
}

export async function fetchBatchDetail(id: string): Promise<{
  batch: WithdrawBatch
  items: AdminWithdrawal[]
}> {
  const res = await get<{ batch: WithdrawBatch; items: AdminWithdrawal[] }>(
    `/admin/referral/withdraw-batches/${id}`
  )
  return res.data
}

export async function fetchWallets(params: {
  keyword?: string
  page: number
  pageSize: number
}): Promise<PaginatedResponse<AdminWallet>> {
  const res = await get<PaginatedResponse<AdminWallet>>('/admin/referral/wallets', params)
  return res.data
}

export async function fetchWalletRecords(params: {
  userId?: string
  type?: string
  status?: string
  keyword?: string
  startDate?: string
  endDate?: string
  includeShadow?: boolean
  page: number
  pageSize: number
}): Promise<PaginatedResponse<WalletRecord>> {
  const res = await get<PaginatedResponse<WalletRecord>>(
    '/admin/referral/wallet/records',
    params
  )
  return res.data
}

export async function adjustWallet(
  userId: string,
  payload: { amountCents: number; reason: string; idempotencyKey: string }
): Promise<WalletAdjustResult> {
  const res = await post<WalletAdjustResult>(
    `/admin/referral/wallets/${userId}/adjust`,
    payload
  )
  return res.data
}

export async function fetchReconciliation(limit = 200): Promise<ReconciliationResult> {
  const res = await get<ReconciliationResult>('/admin/referral/reconciliation', { limit })
  return res.data
}

export async function fetchShadowReport(params: {
  startDate?: string
  endDate?: string
  limit?: number
}): Promise<ShadowReportResult> {
  const res = await get<ShadowReportResult>('/admin/referral/shadow-report', params)
  return res.data
}

export async function runReferralJob(name: string, runKey?: string): Promise<ReferralJobResult> {
  const res = await post<ReferralJobResult>(`/admin/referral/jobs/${name}/run`, { runKey })
  return res.data
}