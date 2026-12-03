/**
 * ReferralService - 拉新归因、实名认证与节点奖励。
 *
 * 资金安全边界：
 * - 节点 1 只通过 wallet_record 幂等键 `node1:{relationId}` 入账一次；
 * - 特性开关关闭时不产生任何钱包变动；
 * - 任何敏感明文只用于当场校验与加密，不写日志、不进接口响应。
 */
import { randomUUID } from 'node:crypto'
import type { PoolConnection } from 'mysql2/promise'
import {
  getErrorMessage,
  throwBadRequest,
  throwConflict,
  throwNotFound,
} from '@promo/shared'
import { referralFlags } from '../config/referral.js'
import { withTransaction } from '../data/index.js'
import {
  activateRelationTx,
  addWalletAvailableTx,
  appendRelationAbnormalReasonTx,
  countRegisterEventsByIp,
  countInvitesOfInviter,
  deleteClickEventsBefore,
  ensureUserLevelTx,
  ensureWalletRowTx,
  findInviteCodeByCode,
  findInviteCodeByUser,
  findInviteEventById,
  findInviterOfInvitee,
  findRelationByIdForUpdateTx,
  findRelationByInvitee,
  findRelationByInviteeForUpdateTx,
  findVerificationByHash,
  findVerificationById,
  findVerificationByIdForUpdateTx,
  findVerificationByUser,
  findVerificationByUserForUpdateTx,
  getUserLevel,
  getReferralSettings,
  hasAnyApprovedOrderSince,
  hasApprovedOrderInWindow,
  insertInviteCodeTx,
  insertInviteEvent,
  insertInviteRelationIgnoreTx,
  insertUserVerification,
  insertWalletRecordIgnoreTx,
  isDuplicateKeyError,
  listAdminRelations as listAdminRelationsData,
  listAllLevels,
  listDueObservations,
  listEnabledLevels,
  listRelationsOfInviter,
  listSuspiciousObservations,
  listVerifications as listVerificationsData,
  markRelationInvalidTx,
  markRelationNode1GrantedTx,
  resetVerificationForResubmit,
  reviewVerificationTx,
  setRelationIdentityFingerprintTx,
  updateInviteLevelTx,
  updateObservationStatus,
  updateReferralSettings,
  updateRelationStatusTx,
  type AdminInviteRelationRow,
  type InviteCodeLookupRow,
  type InviteLevelRow,
  type InviteRelationRow,
  type ReferralSettingsRow,
  type UserVerificationRow,
  type VerificationListRow,
} from '../data/referral.js'
import logger from '../utils/logger.js'
import { withReferralJob } from './referralJob.js'
import { levelService } from './LevelService.js'
import { walletService } from './WalletService.js'
import { beijingDateKey, isoWeekKey } from '../utils/referralTime.js'
import { maskPhone } from '../utils/phone.js'
import { generateInviteCode, isValidInviteCode, normalizeInviteCode } from '../utils/inviteCode.js'
import {
  decryptIdCard,
  decryptRealName,
  encryptIdCard,
  encryptRealName,
  hashIdCard,
  maskIdCard,
  maskRealName,
  assertIdCard,
  assertRealName,
} from '../utils/referralCrypto.js'

const TOUCH_RETENTION_DAYS = 90
const OBSERVE_BATCH_SIZE = 200
const MAX_ANCESTOR_DEPTH = 10
const IP_CLUSTER_WINDOW_MINUTES = 60
const IP_CLUSTER_THRESHOLD = 5
const DEFAULT_NODE1_REWARD_CENTS = 3000
const DEFAULT_NODE2_REWARD_CENTS = 10000
const DEFAULT_NODE2_ORDER_TARGET = 3
const DEFAULT_NODE2_WINDOW_DAYS = 90
const DEFAULT_OBSERVATION_DAYS = 7
const DEFAULT_ATTRIBUTION_WINDOW_DAYS = 30

export interface SignupAttributionInput {
  userId: string
  inviteCode?: string | null
  inviteTouchId?: string | null
  ip?: string | null
  userAgent?: string | null
  channel?: string | null
}

export interface TouchInput {
  code: string
  ip?: string | null
  userAgent?: string | null
  channel?: string | null
}

export interface TouchResult {
  valid: boolean
  touchId?: string
  expiresAt?: string
}

export interface SubmitVerificationInput {
  realName: string
  idCard: string
  ip?: string | null
}

export interface VerificationView {
  status: 'none' | 'pending' | 'approved' | 'rejected'
  realNameMasked: string
  idCardMasked: string
  submittedAt: string | Date | null
  reviewedAt: string | Date | null
  rejectReason: string
}

export interface ReviewVerificationResult {
  verificationId: string
  userId: string
  status: 'approved' | 'rejected'
  alreadyReviewed: boolean
  node1Granted: boolean
  node1RewardCents: number
}

interface NormalizedSettings {
  node1RewardCents: number
  node2RewardCents: number
  node2OrderTarget: number
  node2WindowDays: number
  observationDays: number
  attributionWindowDays: number
}

export interface JobResult {
  skipped: boolean
  stats: Record<string, unknown>
}

const newId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, '')}`

function normalizeSettings(row: ReferralSettingsRow | null): NormalizedSettings {
  return {
    node1RewardCents: Number(row?.node1RewardCents ?? DEFAULT_NODE1_REWARD_CENTS),
    node2RewardCents: Number(row?.node2RewardCents ?? DEFAULT_NODE2_REWARD_CENTS),
    node2OrderTarget: Number(row?.node2OrderTarget ?? DEFAULT_NODE2_ORDER_TARGET),
    node2WindowDays: Number(row?.node2WindowDays ?? DEFAULT_NODE2_WINDOW_DAYS),
    observationDays: Number(row?.observationDays ?? DEFAULT_OBSERVATION_DAYS),
    attributionWindowDays: Number(row?.attributionWindowDays ?? DEFAULT_ATTRIBUTION_WINDOW_DAYS),
  }
}

function sanitizeIp(ip?: string | null): string {
  return String(ip ?? '').trim().slice(0, 64)
}

function toIntInRange(value: unknown, label: string, min: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throwBadRequest(`${label}需为 ${min}~${max} 的整数`)
  }
  return parsed
}

function toBooleanValue(value: unknown, label: string): boolean {
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1' || value === 'true') return true
  if (value === 0 || value === '0' || value === 'false') return false
  throwBadRequest(`${label}格式不合法`)
}

function normalizeBatchDays(value: unknown): string {
  const parts = String(value ?? '')
    .split(',')
    .map((item) => item.trim())
  const days = parts.map((item) => {
    if (!/^\d{1,2}$/.test(item)) throwBadRequest('提现批次日需为 1~31，逗号分隔')
    const day = Number.parseInt(item, 10)
    if (day < 1 || day > 31) throwBadRequest('提现批次日需为 1~31，逗号分隔')
    return day
  })
  if (days.length === 0) throwBadRequest('至少配置一个提现批次日')
  return Array.from(new Set(days))
    .sort((a, b) => a - b)
    .join(',')
}

function levelView(row: InviteLevelRow): Record<string, unknown> {
  return {
    levelCode: row.levelCode,
    levelName: row.levelName,
    minInviteCount: Number(row.minInviteCount),
    minOrderCount: Number(row.minOrderCount),
    commissionRateBps: Number(row.commissionRateBps),
    prepayBonusPoints: Number(row.prepayBonusPoints),
    enabled: Boolean(Number(row.enabled)),
    sortOrder: Number(row.sortOrder),
    updatedAt: row.updatedAt ?? null,
  }
}

interface AdminLevelInput {
  levelCode: string
  levelName: string
  minInviteCount: number
  minOrderCount: number
  commissionRateBps: number
  prepayBonusPoints: number
  enabled: boolean
  sortOrder: number
}

function normalizeLevelInput(raw: unknown): AdminLevelInput {
  const row = (raw ?? {}) as Record<string, unknown>
  const levelCode = String(row.levelCode ?? '').trim()
  if (!levelCode) throwBadRequest('等级编码不能为空')
  const levelName = String(row.levelName ?? '').trim()
  if (levelName.length < 1 || levelName.length > 64) {
    throwBadRequest('等级名称需为 1~64 个字符')
  }
  return {
    levelCode,
    levelName,
    minInviteCount: toIntInRange(row.minInviteCount, '最低邀请数', 0, 1_000_000),
    minOrderCount: toIntInRange(row.minOrderCount, '最低单量', 0, 10_000_000),
    commissionRateBps: toIntInRange(row.commissionRateBps, '分成率', 0, 10_000),
    prepayBonusPoints: toIntInRange(row.prepayBonusPoints, '预付加点', 0, 85),
    enabled: toBooleanValue(row.enabled, '启用状态'),
    sortOrder: toIntInRange(row.sortOrder, '排序值', 0, 1_000_000),
  }
}

function settingsView(row: ReferralSettingsRow): Record<string, unknown> {
  const node1RewardCents = Number(row.node1RewardCents)
  const node2RewardCents = Number(row.node2RewardCents)
  const withdrawMinCents = Number(row.withdrawMinCents)
  return {
    node1RewardCents,
    node1RewardYuan: (node1RewardCents / 100).toFixed(2),
    node2RewardCents,
    node2RewardYuan: (node2RewardCents / 100).toFixed(2),
    node2OrderTarget: Number(row.node2OrderTarget),
    node2WindowDays: Number(row.node2WindowDays),
    observationDays: Number(row.observationDays),
    attributionWindowDays: Number(row.attributionWindowDays),
    passRateRedlineBps: Number(row.passRateRedlineBps),
    fraudMinOrderCount: Number(row.fraudMinOrderCount),
    prepayCapPercent: Number(row.prepayCapPercent),
    withdrawMinCents,
    withdrawMinYuan: (withdrawMinCents / 100).toFixed(2),
    withdrawBatchDays: row.withdrawBatchDays,
    freezeEnabled: Boolean(Number(row.freezeEnabled)),
    updatedBy: row.updatedBy ?? '',
    updatedAt: row.updatedAt ?? null,
  }
}

function pickSetting<T>(
  input: Record<string, unknown>,
  key: string,
  current: T,
  parse: (value: unknown, label: string) => T,
  label: string
): T {
  return input[key] === undefined || input[key] === null
    ? current
    : parse(input[key], label)
}

function normalizeAdminSettings(
  row: ReferralSettingsRow,
  raw: unknown
): {
  node1RewardCents: number
  node2RewardCents: number
  node2OrderTarget: number
  node2WindowDays: number
  observationDays: number
  attributionWindowDays: number
  passRateRedlineBps: number
  fraudMinOrderCount: number
  prepayCapPercent: number
  withdrawMinCents: number
  withdrawBatchDays: string
  freezeEnabled: boolean
} {
  const input = (raw ?? {}) as Record<string, unknown>
  const intIn =
    (min: number, max: number) =>
    (value: unknown, label: string): number =>
      toIntInRange(value, label, min, max)
  return {
    node1RewardCents: pickSetting(
      input,
      'node1RewardCents',
      Number(row.node1RewardCents),
      intIn(0, 100_000_000),
      '节点 1 奖励'
    ),
    node2RewardCents: pickSetting(
      input,
      'node2RewardCents',
      Number(row.node2RewardCents),
      intIn(0, 100_000_000),
      '节点 2 奖励'
    ),
    node2OrderTarget: pickSetting(
      input,
      'node2OrderTarget',
      Number(row.node2OrderTarget),
      intIn(1, 1000),
      '节点 2 单量目标'
    ),
    node2WindowDays: pickSetting(
      input,
      'node2WindowDays',
      Number(row.node2WindowDays),
      intIn(1, 365),
      '节点 2 窗口天数'
    ),
    observationDays: pickSetting(
      input,
      'observationDays',
      Number(row.observationDays),
      intIn(0, 90),
      '观察期天数'
    ),
    attributionWindowDays: pickSetting(
      input,
      'attributionWindowDays',
      Number(row.attributionWindowDays),
      intIn(1, 365),
      '归因窗口天数'
    ),
    passRateRedlineBps: pickSetting(
      input,
      'passRateRedlineBps',
      Number(row.passRateRedlineBps),
      intIn(0, 10_000),
      '合格率红线'
    ),
    fraudMinOrderCount: pickSetting(
      input,
      'fraudMinOrderCount',
      Number(row.fraudMinOrderCount),
      intIn(0, 1_000_000),
      '风控最小单量'
    ),
    prepayCapPercent: pickSetting(
      input,
      'prepayCapPercent',
      Number(row.prepayCapPercent),
      intIn(0, 85),
      '预付封顶比例'
    ),
    withdrawMinCents: pickSetting(
      input,
      'withdrawMinCents',
      Number(row.withdrawMinCents),
      intIn(100, 100_000_000),
      '起提金额'
    ),
    withdrawBatchDays:
      input.withdrawBatchDays === undefined || input.withdrawBatchDays === null
        ? row.withdrawBatchDays
        : normalizeBatchDays(input.withdrawBatchDays),
    freezeEnabled:
      input.freezeEnabled === undefined || input.freezeEnabled === null
        ? Boolean(Number(row.freezeEnabled))
        : toBooleanValue(input.freezeEnabled, '冻结开关'),
  }
}

function sanitizeUserAgent(userAgent?: string | null): string {
  return String(userAgent ?? '').trim().slice(0, 500)
}

function normalizeChannel(channel?: string | null, fallback = 'link'): string {
  const value = String(channel ?? '').trim().slice(0, 32)
  return value || fallback
}

function buildReferralFeatures(): Record<string, unknown> {
  const shareLive = referralFlags.shareEnabled && referralFlags.shareMode === 'live'
  const inviteCenterVisible =
    referralFlags.bindEnabled ||
    referralFlags.node1Enabled ||
    referralFlags.shareEnabled ||
    referralFlags.withdrawEnabled
  return {
    bindEnabled: referralFlags.bindEnabled,
    node1Enabled: referralFlags.node1Enabled,
    levelEnabled: referralFlags.levelEnabled,
    prepayBonusEnabled: referralFlags.prepayBonusEnabled,
    shareEnabled: referralFlags.shareEnabled,
    shareMode: referralFlags.shareMode,
    withdrawEnabled: referralFlags.withdrawEnabled,
    inviteCenterVisible,
    earningsVisible: referralFlags.node1Enabled || shareLive || referralFlags.withdrawEnabled,
  }
}

function isWithinWindow(createdAt: string | Date, days: number): boolean {
  const time = new Date(createdAt).getTime()
  if (!Number.isFinite(time)) return false
  return Date.now() - time <= days * 24 * 60 * 60 * 1000
}

function isSelfInviteRelationCandidate(
  relation: InviteRelationRow | null,
  inviterId: string
): boolean {
  return !!relation && relation.inviterId === inviterId
}

export const referralService = {
  /**
   * 新用户建号事务钩子：发放邀请码/等级/钱包，并按需绑定邀请关系。
   * 绑定失败一律静默（防探测），不阻断建号。
   */
  async onUserCreatedTx(conn: PoolConnection, input: SignupAttributionInput): Promise<void> {
    if (!referralFlags.bindEnabled) return

    await this.ensureProfileTx(conn, input.userId)

    const code = normalizeInviteCode(input.inviteCode)
    if (!code || !isValidInviteCode(code)) return

    try {
      await this.bindNewUserTx(conn, { ...input, inviteCode: code })
    } catch (error) {
      logger.warn('[referral] 注册归因失败，已静默忽略', {
        userId: input.userId,
        error: getErrorMessage(error),
      })
    }
  },

  async ensureProfileTx(conn: PoolConnection, userId: string): Promise<string> {
    const existing = await findInviteCodeByUser(userId, conn)
    if (existing) {
      await ensureUserLevelTx(conn, userId)
      await ensureWalletRowTx(conn, userId)
      return existing.code
    }

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const row = {
        id: newId('ic'),
        userId,
        code: generateInviteCode(),
        status: 'active',
        createdAt: new Date(),
        rotatedAt: null,
      }
      if (await insertInviteCodeTx(conn, row)) {
        await ensureUserLevelTx(conn, userId)
        await ensureWalletRowTx(conn, userId)
        return row.code
      }
      const raced = await findInviteCodeByUser(userId, conn)
      if (raced) {
        await ensureUserLevelTx(conn, userId)
        await ensureWalletRowTx(conn, userId)
        return raced.code
      }
    }
    throw new Error('[referral] 邀请码生成失败，请稍后重试')
  },

  async ensureProfile(userId: string): Promise<string> {
    return withTransaction((conn) => this.ensureProfileTx(conn, userId))
  },

  async bindNewUserTx(conn: PoolConnection, input: SignupAttributionInput): Promise<boolean> {
    const code = normalizeInviteCode(input.inviteCode)
    if (!code) return false

    const codeRow = await findInviteCodeByCode(code)
    if (!codeRow || codeRow.status !== 'active' || codeRow.inviterStatus !== 'active') {
      return false
    }
    const inviterId = codeRow.userId
    if (inviterId === input.userId) return false

    const settings = normalizeSettings(await getReferralSettings(conn))
    const touchId = String(input.inviteTouchId ?? '').trim()
    let channel = normalizeChannel(input.channel, 'manual')
    let clickEventId = ''

    if (touchId) {
      const event = await findInviteEventById(touchId)
      if (
        !event ||
        event.eventType !== 'click' ||
        event.code !== code ||
        event.inviterId !== inviterId ||
        !isWithinWindow(event.createdAt, settings.attributionWindowDays)
      ) {
        return false
      }
      clickEventId = event.id
      channel = normalizeChannel(event.channel, 'link')
    }

    if (await this.hasAncestorCycleTx(conn, inviterId, input.userId)) return false

    const ip = sanitizeIp(input.ip)
    const userAgent = sanitizeUserAgent(input.userAgent)
    const ipCluster =
      !!ip &&
      (await countRegisterEventsByIp(conn, ip, IP_CLUSTER_WINDOW_MINUTES)) >=
        IP_CLUSTER_THRESHOLD

    const relationId = newId('rel')
    const inserted = await insertInviteRelationIgnoreTx(conn, {
      id: relationId,
      inviterId,
      inviteeId: input.userId,
      inviteCode: code,
      channel,
      clickEventId,
      boundAt: new Date(),
      activatedAt: null,
      bindIp: ip,
      bindUserAgent: userAgent,
      node1Status: 'pending',
      node1RewardCents: 0,
      node1GrantedAt: null,
      node2Status: 'waiting',
      node2RewardCents: 0,
      node2TriggerOrderId: '',
      node2GrantedAt: null,
      observeStatus: 'pending',
      observeCheckedAt: null,
      status: 'pending_verify',
      abnormalReason: '',
      identityFingerprint: '',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    if (!inserted) return false

    if (ipCluster) {
      await appendRelationAbnormalReasonTx(conn, relationId, '同 IP 注册聚集，待人工复核')
    }

    await insertInviteEvent(
      {
        id: newId('ie'),
        eventType: 'register',
        code,
        inviterId,
        userId: input.userId,
        channel,
        ip,
        userAgent,
        createdAt: new Date(),
      },
      conn
    )
    return true
  },

  async hasAncestorCycleTx(
    conn: PoolConnection,
    inviterId: string,
    newInviteeId: string
  ): Promise<boolean> {
    let current = inviterId
    for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
      if (current === newInviteeId) return true
      const parent = await findInviterOfInvitee(conn, current)
      if (!parent) return false
      current = parent
    }
    // 超过深度上限仍未见根：按异常处理，宁可不绑定也不冒闭环风险
    return true
  },

  async touch(input: TouchInput): Promise<TouchResult> {
    if (!referralFlags.bindEnabled) return { valid: false }
    const code = normalizeInviteCode(input.code)
    if (!isValidInviteCode(code)) return { valid: false }

    const codeRow: InviteCodeLookupRow | null = await findInviteCodeByCode(code)
    if (!codeRow || codeRow.status !== 'active' || codeRow.inviterStatus !== 'active') {
      return { valid: false }
    }

    const settings = normalizeSettings(await getReferralSettings())
    const touchId = newId('ie')
    await insertInviteEvent({
      id: touchId,
      eventType: 'click',
      code,
      inviterId: codeRow.userId,
      userId: '',
      channel: normalizeChannel(input.channel, 'link'),
      ip: sanitizeIp(input.ip),
      userAgent: sanitizeUserAgent(input.userAgent),
      createdAt: new Date(),
    })

    return {
      valid: true,
      touchId,
      expiresAt: new Date(
        Date.now() + settings.attributionWindowDays * 24 * 60 * 60 * 1000
      ).toISOString(),
    }
  },

  async getMyReferral(userId: string): Promise<Record<string, unknown>> {
    const inviteCode = await this.ensureProfile(userId)
    const [counts, level, settings] = await Promise.all([
      countInvitesOfInviter(userId),
      getUserLevel(userId),
      getReferralSettings(),
    ])
    const normalized = normalizeSettings(settings)
    return {
      inviteCode,
      invitePath: `/user/r/${inviteCode}`,
      totalInviteCount: counts.total,
      validInviteCount: counts.valid,
      pendingInviteCount: counts.pending,
      level: {
        currentLevelCode: level?.currentLevelCode ?? 'bronze',
        maxLevelCode: level?.maxLevelCode ?? 'bronze',
        commissionRateBps: Number(level?.commissionRateBps ?? 300),
        prepayBonusPoints: Number(level?.prepayBonusPoints ?? 0),
      },
      rewards: {
        node1Cents: normalized.node1RewardCents,
        node2Cents: normalized.node2RewardCents,
        node2OrderTarget: normalized.node2OrderTarget,
        node2WindowDays: normalized.node2WindowDays,
        observationDays: normalized.observationDays,
      },
      features: buildReferralFeatures(),
    }
  },

  async listMyLevels(): Promise<Array<Record<string, unknown>>> {
    const levels = await listEnabledLevels()
    return levels.map((row) => ({
      levelCode: row.levelCode,
      levelName: row.levelName,
      minInviteCount: Number(row.minInviteCount),
      minOrderCount: Number(row.minOrderCount),
      commissionRateBps: Number(row.commissionRateBps),
      prepayBonusPoints: Number(row.prepayBonusPoints),
      sortOrder: Number(row.sortOrder),
    }))
  },

  getFeatures(): Record<string, unknown> {
    return buildReferralFeatures()
  },

  async listMyRelations(
    userId: string,
    params: { page: number; pageSize: number }
  ): Promise<{ list: Array<Record<string, unknown>>; total: number }> {
    const { list, total } = await listRelationsOfInviter(userId, params.page, params.pageSize)
    return {
      total,
      list: list.map((row) => ({
        id: row.id,
        inviteePhoneMasked: maskPhone(row.phone),
        status: row.status,
        node1Status: row.node1Status,
        node2Status: row.node2Status,
        observeStatus: row.observeStatus,
        boundAt: row.boundAt,
      })),
    }
  },

  async getVerification(userId: string): Promise<VerificationView> {
    const row = await findVerificationByUser(userId)
    if (!row) {
      return {
        status: 'none',
        realNameMasked: '',
        idCardMasked: '',
        submittedAt: null,
        reviewedAt: null,
        rejectReason: '',
      }
    }
    return {
      status: row.status as VerificationView['status'],
      realNameMasked: row.realNameMasked,
      idCardMasked: row.idCardMasked,
      submittedAt: row.submittedAt,
      reviewedAt: row.reviewedAt,
      rejectReason: row.rejectReason,
    }
  },

  async submitVerification(
    userId: string,
    input: SubmitVerificationInput
  ): Promise<VerificationView> {
    const realName = assertRealName(input.realName)
    const idCard = assertIdCard(input.idCard)

    const existing = await findVerificationByUser(userId)
    if (existing?.status === 'pending') throwConflict('实名资料审核中，请勿重复提交')
    if (existing?.status === 'approved') throwConflict('实名认证已通过，无需重复提交')

    const idCardHash = hashIdCard(idCard)
    const relation = await findRelationByInvitee(userId)

    const duplicateId = await findVerificationByHash(idCardHash)
    if (duplicateId && duplicateId.userId !== userId) {
      if (isSelfInviteRelationCandidate(relation, duplicateId.userId)) {
        await this.invalidateRelation(relation!.id, '实名证件与邀请人一致（自邀）')
      }
      throwConflict('该身份信息已被使用，如有疑问请联系客服')
    }

    const row: UserVerificationRow = {
      id: existing?.id ?? newId('uv'),
      userId,
      realNameMasked: maskRealName(realName),
      realNameEnc: encryptRealName(realName),
      idCardMasked: maskIdCard(idCard),
      idCardEnc: encryptIdCard(idCard),
      idCardHash,
      status: 'pending',
      submitIp: sanitizeIp(input.ip),
      submittedAt: new Date(),
      reviewedAt: null,
      reviewedBy: '',
      rejectReason: '',
      createdAt: new Date(),
      updatedAt: new Date(),
    }

    try {
      await withTransaction(async (conn) => {
        const locked = await findVerificationByUserForUpdateTx(conn, userId)
        if (locked?.status === 'pending') throwConflict('实名资料审核中，请勿重复提交')
        if (locked?.status === 'approved') throwConflict('实名认证已通过，无需重复提交')

        if (relation) {
          await setRelationIdentityFingerprintTx(conn, relation.id, idCardHash)
        }

        if (locked?.status === 'rejected') {
          const ok = await resetVerificationForResubmit(row, conn)
          if (!ok) throwConflict('实名资料状态已变化，请刷新后重试')
        } else {
          await insertUserVerification(row, conn)
        }
      })
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throwConflict('该身份信息已被使用，如有疑问请联系客服')
      }
      throw error
    }

    return this.getVerification(userId)
  },

  async invalidateRelation(relationId: string, reason: string): Promise<void> {
    await withTransaction((conn) => markRelationInvalidTx(conn, relationId, reason))
  },

  async listAdminLevels(): Promise<Array<Record<string, unknown>>> {
    return (await listAllLevels()).map(levelView)
  },

  async updateAdminLevels(inputs: unknown): Promise<Array<Record<string, unknown>>> {
    if (!Array.isArray(inputs) || inputs.length === 0) {
      throwBadRequest('等级配置不能为空')
    }
    const normalized = inputs.map(normalizeLevelInput)
    const codes = new Set<string>()
    for (const level of normalized) {
      if (codes.has(level.levelCode)) throwBadRequest(`等级编码重复：${level.levelCode}`)
      codes.add(level.levelCode)
    }
    const existing = await listAllLevels()
    const existingCodes = new Set(existing.map((row) => row.levelCode))
    for (const level of normalized) {
      if (!existingCodes.has(level.levelCode)) {
        throwNotFound(`等级 ${level.levelCode} 不存在`)
      }
    }
    await withTransaction(async (conn) => {
      for (const level of normalized) {
        await updateInviteLevelTx(conn, level)
      }
    })
    return this.listAdminLevels()
  },

  async getAdminSettings(): Promise<Record<string, unknown>> {
    const row = await getReferralSettings()
    if (!row) throwNotFound('拉新全局参数未初始化')
    return settingsView(row)
  },

  async updateAdminSettings(
    input: unknown,
    adminId: string
  ): Promise<Record<string, unknown>> {
    const current = await getReferralSettings()
    if (!current) throwNotFound('拉新全局参数未初始化')
    const normalized = normalizeAdminSettings(current, input)
    await updateReferralSettings(normalized, adminId || 'admin')
    return this.getAdminSettings()
  },

  async listAdminRelations(params: {
    status?: string
    keyword?: string
    page: number
    pageSize: number
  }): Promise<{
    list: Array<Omit<AdminInviteRelationRow, 'inviterPhone' | 'inviteePhone'> & {
      inviterPhoneMasked: string
      inviteePhoneMasked: string
    }>
    total: number
  }> {
    const result = await listAdminRelationsData(params)
    return {
      total: result.total,
      list: result.list.map(({ inviterPhone, inviteePhone, ...row }) => ({
        ...row,
        inviterPhoneMasked: maskPhone(inviterPhone),
        inviteePhoneMasked: maskPhone(inviteePhone),
      })),
    }
  },

  async freezeRelation(input: {
    relationId: string
    reason: string
    adminId: string
  }): Promise<Record<string, unknown>> {
    const reason = String(input.reason ?? '').trim()
    if (reason.length < 2) throwBadRequest('请填写冻结原因')
    if (reason.length > 500) throwBadRequest('冻结原因不能超过 500 字')

    return withTransaction(async (conn) => {
      const relation = await findRelationByIdForUpdateTx(conn, input.relationId)
      if (!relation) throwNotFound('邀请关系不存在')
      if (relation.status !== 'active') throwBadRequest('仅生效中的邀请关系可冻结')
      const updated = await updateRelationStatusTx(conn, {
        id: relation.id,
        from: 'active',
        to: 'frozen',
        abnormalReason: reason,
      })
      if (!updated) throwConflict('关系状态已变化，请刷新后重试')
      return {
        relationId: relation.id,
        inviterId: relation.inviterId,
        inviteeId: relation.inviteeId,
        status: 'frozen',
        reason,
      }
    })
  },

  async unfreezeRelation(relationId: string): Promise<Record<string, unknown>> {
    return withTransaction(async (conn) => {
      const relation = await findRelationByIdForUpdateTx(conn, relationId)
      if (!relation) throwNotFound('邀请关系不存在')
      if (relation.status !== 'frozen') throwBadRequest('仅已冻结的邀请关系可解冻')
      const updated = await updateRelationStatusTx(conn, {
        id: relation.id,
        from: 'frozen',
        to: 'active',
        abnormalReason: '',
      })
      if (!updated) throwConflict('关系状态已变化，请刷新后重试')
      return {
        relationId: relation.id,
        inviterId: relation.inviterId,
        inviteeId: relation.inviteeId,
        status: 'active',
      }
    })
  },

  async listVerifications(params: {
    status?: string
    page: number
    pageSize: number
  }): Promise<{
    list: Array<Omit<VerificationListRow, 'phone' | 'inviterPhone'> & {
      phoneMasked: string
      inviterPhoneMasked: string
    }>
    total: number
  }> {
    const result = await listVerificationsData(params)
    return {
      total: result.total,
      list: result.list.map(({ phone, inviterPhone, ...row }) => ({
        ...row,
        phoneMasked: maskPhone(phone),
        inviterPhoneMasked: maskPhone(inviterPhone),
      })),
    }
  },

  async revealVerification(verificationId: string): Promise<{
    verificationId: string
    userId: string
    realName: string
    idCard: string
  }> {
    const row = await findVerificationById(verificationId)
    if (!row) throwNotFound('实名记录不存在')
    if (!row.realNameEnc || !row.idCardEnc) {
      throwNotFound('实名密文缺失，无法解密')
    }
    return {
      verificationId: row.id,
      userId: row.userId,
      realName: decryptRealName(row.realNameEnc),
      idCard: decryptIdCard(row.idCardEnc),
    }
  },

  async reviewVerification(input: {
    verificationId: string
    action: 'approve' | 'reject'
    reason?: string | null
    adminId: string
  }): Promise<ReviewVerificationResult> {
    const rejectReason = String(input.reason ?? '').trim()
    if (input.action === 'reject' && rejectReason.length < 2) {
      throwBadRequest('请填写驳回原因')
    }

    return withTransaction(async (conn) => {
      const verification = await findVerificationByIdForUpdateTx(conn, input.verificationId)
      if (!verification) throwNotFound('实名记录不存在')

      if (verification.status === 'approved') {
        const relation = await findRelationByInviteeForUpdateTx(conn, verification.userId)
        const granted = relation
          ? await this.grantNode1IfPendingTx(conn, relation, input.adminId)
          : { granted: false, rewardCents: 0 }
        return {
          verificationId: verification.id,
          userId: verification.userId,
          status: 'approved' as const,
          alreadyReviewed: true,
          node1Granted: granted.granted,
          node1RewardCents: granted.rewardCents,
        }
      }
      if (verification.status !== 'pending') {
        throwConflict('该实名申请不在待审核状态')
      }

      if (input.action === 'reject') {
        await reviewVerificationTx(conn, {
          id: verification.id,
          status: 'rejected',
          reviewedBy: input.adminId,
          rejectReason,
        })
        return {
          verificationId: verification.id,
          userId: verification.userId,
          status: 'rejected' as const,
          alreadyReviewed: false,
          node1Granted: false,
          node1RewardCents: 0,
        }
      }

      await reviewVerificationTx(conn, {
        id: verification.id,
        status: 'approved',
        reviewedBy: input.adminId,
      })
      const relation = await findRelationByInviteeForUpdateTx(conn, verification.userId)
      if (relation) {
        await activateRelationTx(conn, relation.id)
        relation.status = 'active'
      }
      const granted = relation
        ? await this.grantNode1IfPendingTx(conn, relation, input.adminId)
        : { granted: false, rewardCents: 0 }

      return {
        verificationId: verification.id,
        userId: verification.userId,
        status: 'approved' as const,
        alreadyReviewed: false,
        node1Granted: granted.granted,
        node1RewardCents: granted.rewardCents,
      }
    })
  },

  async grantNode1IfPendingTx(
    conn: PoolConnection,
    relation: InviteRelationRow,
    adminId: string
  ): Promise<{ granted: boolean; rewardCents: number }> {
    if (!referralFlags.node1Enabled) return { granted: false, rewardCents: 0 }
    if (relation.status === 'invalid' || relation.node1Status !== 'pending') {
      return { granted: false, rewardCents: 0 }
    }

    const settings = normalizeSettings(await getReferralSettings(conn))
    const rewardCents = settings.node1RewardCents
    if (rewardCents <= 0) return { granted: false, rewardCents: 0 }

    await ensureWalletRowTx(conn, relation.inviterId)
    const inserted = await insertWalletRecordIgnoreTx(conn, {
      id: newId('wr'),
      userId: relation.inviterId,
      type: 'invite_node1',
      amountCents: rewardCents,
      status: 'available',
      inviteeId: relation.inviteeId,
      inviteRelationId: relation.id,
      calcSnapshot: { node: 1, rewardCents },
      idempotencyKey: `node1:${relation.id}`,
      remark: '实名审核通过奖励',
      createdBy: adminId,
    })
    if (inserted) {
      await addWalletAvailableTx(conn, relation.inviterId, rewardCents)
    }
    await markRelationNode1GrantedTx(conn, relation.id, rewardCents)
    return { granted: inserted, rewardCents }
  },

  async runObserveCheck(runKey: string = beijingDateKey()): Promise<JobResult> {
    return withReferralJob('observe_check', runKey, async () => {
      const settings = normalizeSettings(await getReferralSettings())
      let checked = 0
      let passed = 0
      let suspicious = 0
      let recovered = 0

      for (;;) {
        const due = await listDueObservations(settings.observationDays, OBSERVE_BATCH_SIZE)
        if (due.length === 0) break
        for (const relation of due) {
          const hasOrder = await hasApprovedOrderInWindow(
            relation.inviteeId,
            relation.boundAt,
            settings.observationDays
          )
          const nextStatus = hasOrder ? 'passed' : 'suspicious'
          await updateObservationStatus(relation.id, nextStatus)
          checked += 1
          if (hasOrder) passed += 1
          else suspicious += 1
        }
      }

      const suspiciousRows = await listSuspiciousObservations(OBSERVE_BATCH_SIZE)
      for (const relation of suspiciousRows) {
        if (await hasAnyApprovedOrderSince(relation.inviteeId, relation.boundAt)) {
          await updateObservationStatus(relation.id, 'passed')
          recovered += 1
        }
      }

      return {
        checked,
        passed,
        suspicious,
        recovered,
        observationDays: settings.observationDays,
      }
    })
  },

  async runInviteEventCleanup(runKey: string = isoWeekKey()): Promise<JobResult> {
    return withReferralJob('invite_event_cleanup', runKey, async () => {
      const deleted = await deleteClickEventsBefore(TOUCH_RETENTION_DAYS)
      return { deleted, retentionDays: TOUCH_RETENTION_DAYS }
    })
  },
}

export function startReferralScheduler(): () => void {
  if (!referralFlags.jobsEnabled) return () => undefined

  let stopped = false
  // 防重入：单个任务卡超一轮调度周期时，下一轮 tick 跳过而不是重叠执行
  let running = false
  const tick = async (): Promise<void> => {
    if (stopped || running) return
    running = true
    try {
      try {
        await referralService.runObserveCheck()
      } catch (error) {
        logger.warn('[referral] observe_check 执行失败', { error: getErrorMessage(error) })
      }
      try {
        await levelService.runFraudCheck()
      } catch (error) {
        logger.warn('[referral] fraud_check 执行失败', { error: getErrorMessage(error) })
      }
      try {
        await levelService.runLevelRecalc()
      } catch (error) {
        logger.warn('[referral] level_recalc 执行失败', { error: getErrorMessage(error) })
      }
      try {
        await walletService.runWalletSettle()
      } catch (error) {
        logger.warn('[referral] wallet_settle 执行失败', { error: getErrorMessage(error) })
      }
      try {
        await walletService.runNode2Expiry()
      } catch (error) {
        logger.warn('[referral] node2_expiry 执行失败', { error: getErrorMessage(error) })
      }
      try {
        await walletService.runWithdrawBatchGenerate()
      } catch (error) {
        logger.warn('[referral] withdraw_batch_generate 执行失败', { error: getErrorMessage(error) })
      }
      try {
        await walletService.runReconcile()
      } catch (error) {
        logger.warn('[referral] wallet_reconcile 执行失败', { error: getErrorMessage(error) })
      }
      try {
        await referralService.runInviteEventCleanup()
      } catch (error) {
        logger.warn('[referral] invite_event_cleanup 执行失败', { error: getErrorMessage(error) })
      }
    } finally {
      running = false
    }
  }

  const interval = setInterval(() => void tick(), 60 * 60 * 1000)
  interval.unref()
  const startup = setTimeout(() => void tick(), 30_000)
  startup.unref()

  return () => {
    stopped = true
    clearInterval(interval)
    clearTimeout(startup)
  }
}

export { beijingDateKey, isoWeekKey }