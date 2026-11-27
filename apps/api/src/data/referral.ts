/**
 * 拉新激励数据访问层。
 *
 * 所有 SQL 集中在此：邀请码/点击事件/关系/实名/等级/钱包/job_runs。
 * 传入 conn 的方法必须在调用方事务内执行；未传入时使用连接池。
 */
import type { PoolConnection } from 'mysql2/promise'
import { query, queryOne } from '../db.js'

export interface InviteCodeRow {
  id: string
  userId: string
  code: string
  status: string
  createdAt: string | Date
  rotatedAt: string | Date | null
}

export interface InviteCodeLookupRow extends InviteCodeRow {
  inviterStatus: string
}

export interface InviteEventRow {
  id: string
  eventType: string
  code: string
  inviterId: string
  userId: string
  channel: string
  ip: string
  userAgent: string
  createdAt: string | Date
}

export interface InviteRelationRow {
  id: string
  inviterId: string
  inviteeId: string
  inviteCode: string
  channel: string
  clickEventId: string
  boundAt: string | Date
  activatedAt: string | Date | null
  bindIp: string
  bindUserAgent: string
  node1Status: string
  node1RewardCents: number | string
  node1GrantedAt: string | Date | null
  node2Status: string
  node2RewardCents: number | string
  node2TriggerOrderId: string
  node2GrantedAt: string | Date | null
  observeStatus: string
  observeCheckedAt: string | Date | null
  status: string
  abnormalReason: string
  identityFingerprint: string
  createdAt: string | Date
  updatedAt: string | Date
}

export interface UserVerificationRow {
  id: string
  userId: string
  realNameMasked: string
  realNameEnc: string | null
  idCardMasked: string
  idCardEnc: string | null
  idCardHash: string
  status: string
  submitIp: string
  submittedAt: string | Date
  reviewedAt: string | Date | null
  reviewedBy: string
  rejectReason: string
  createdAt: string | Date
  updatedAt: string | Date
}

export interface UserLevelRow {
  userId: string
  currentLevelCode: string
  maxLevelCode: string
  commissionRateBps: number
  prepayBonusPoints: number
  inviteCount: number
  teamOrderCount: number
  passRateBps30d: number | null
  orderCount30d: number
  prepayFrozen: number | boolean
  frozenReason: string
  levelChangedAt: string | Date | null
  statsUpdatedAt: string | Date | null
}

export interface InviteLevelRow {
  id: string
  levelCode: string
  levelName: string
  minInviteCount: number | string
  minOrderCount: number | string
  commissionRateBps: number | string
  prepayBonusPoints: number | string
  enabled: number | boolean
  sortOrder: number | string
  depositCents?: number | string
  productScope?: unknown
  createdAt?: string | Date
  updatedAt?: string | Date
}

export interface AdminInviteRelationRow {
  id: string
  inviterId: string
  inviteeId: string
  inviteCode: string
  channel: string
  status: string
  node1Status: string
  node2Status: string
  observeStatus: string
  abnormalReason: string
  boundAt: string | Date
  inviterPhone: string | null
  inviterName: string | null
  inviteePhone: string | null
  inviteeName: string | null
}

export interface LevelStatsRow {
  inviteCount: number | string
  teamOrderCount: number | string
  passCount30d: number | string
  rejectCount30d: number | string
  orderCount30d: number | string
}

export interface ReferralSettingsRow {
  id: number
  node1RewardCents: number | string
  node2RewardCents: number | string
  node2OrderTarget: number
  node2WindowDays: number
  observationDays: number
  attributionWindowDays: number
  passRateRedlineBps: number
  fraudMinOrderCount: number
  prepayCapPercent: number
  withdrawMinCents: number | string
  withdrawBatchDays: string
  freezeEnabled: number | boolean
  updatedBy?: string
  updatedAt?: string | Date
}

export interface VerificationListRow {
  id: string
  userId: string
  realNameMasked: string
  idCardMasked: string
  status: string
  submitIp: string
  submittedAt: string | Date
  reviewedAt: string | Date | null
  reviewedBy: string
  rejectReason: string
  phone: string | null
  nickname: string | null
  relationId: string | null
  inviterId: string | null
  relationStatus: string | null
  abnormalReason: string | null
  node1Status: string | null
  boundAt: string | Date | null
  inviterPhone: string | null
}

export interface InviteCountRow {
  total: number | string
  valid: number | string
  pending: number | string
}

export interface InviteeRelationRow {
  id: string
  inviteeId: string
  status: string
  node1Status: string
  node2Status: string
  observeStatus: string
  boundAt: string | Date
  createdAt: string | Date
  phone: string | null
}

export interface JobRunRow {
  id: string
  jobName: string
  runKey: string
  status: string
  startedAt: string | Date
  finishedAt: string | Date | null
  stats: unknown
  error: string | null
}

async function run(conn: PoolConnection | undefined, sql: string, params: unknown[] = []): Promise<unknown> {
  if (conn) {
    const [rows] = await conn.query(sql, params)
    return rows
  }
  return query(sql, params)
}

async function runOne<T>(
  conn: PoolConnection | undefined,
  sql: string,
  params: unknown[] = []
): Promise<T | null> {
  if (conn) {
    const [rows] = await conn.query(sql, params)
    return ((rows as T[])[0] as T) || null
  }
  return queryOne<T>(sql, params)
}

function isDuplicateKeyError(error: unknown): boolean {
  const e = error as { code?: string; errno?: number }
  return e?.code === 'ER_DUP_ENTRY' || e?.errno === 1062
}

export { isDuplicateKeyError }

export async function findInviteCodeByCode(code: string): Promise<InviteCodeLookupRow | null> {
  return queryOne<InviteCodeLookupRow>(
    `SELECT ic.*, u.status AS inviterStatus
       FROM invite_code ic
       JOIN users u ON u.id = ic.userId
      WHERE ic.code = ?
      LIMIT 1`,
    [code]
  )
}

export async function findInviteCodeByUser(
  userId: string,
  conn?: PoolConnection
): Promise<InviteCodeRow | null> {
  return runOne<InviteCodeRow>(
    conn,
    'SELECT * FROM invite_code WHERE userId = ? LIMIT 1',
    [userId]
  )
}

export async function insertInviteCodeTx(conn: PoolConnection, row: InviteCodeRow): Promise<boolean> {
  const [result] = (await conn.query(
    `INSERT IGNORE INTO invite_code (id, userId, code, status, createdAt)
     VALUES (?, ?, ?, ?, NOW())`,
    [row.id, row.userId, row.code, row.status]
  )) as unknown as [{ affectedRows: number }]
  return Number(result.affectedRows ?? 0) > 0
}

export async function updateInviteCodeStatusTx(
  conn: PoolConnection,
  id: string,
  status: string
): Promise<void> {
  await conn.query('UPDATE invite_code SET status = ? WHERE id = ?', [status, id])
}

export async function insertInviteEvent(row: InviteEventRow, conn?: PoolConnection): Promise<void> {
  await run(
    conn,
    `INSERT INTO invite_event
       (id, eventType, code, inviterId, userId, channel, ip, userAgent, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [row.id, row.eventType, row.code, row.inviterId, row.userId, row.channel, row.ip, row.userAgent]
  )
}

export async function findInviteEventById(id: string): Promise<InviteEventRow | null> {
  return queryOne<InviteEventRow>('SELECT * FROM invite_event WHERE id = ? LIMIT 1', [id])
}

export async function countRegisterEventsByIp(
  conn: PoolConnection,
  ip: string,
  minutes: number
): Promise<number> {
  const row = await runOne<{ count: number | string }>(
    conn,
    `SELECT COUNT(*) AS count
       FROM invite_event
      WHERE eventType = 'register'
        AND ip = ?
        AND createdAt >= DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
    [ip, minutes]
  )
  return Number(row?.count ?? 0)
}

export async function insertInviteRelationIgnoreTx(
  conn: PoolConnection,
  row: InviteRelationRow
): Promise<boolean> {
  const [result] = (await conn.query(
    `INSERT IGNORE INTO invite_relation
       (id, inviterId, inviteeId, inviteCode, channel, clickEventId, boundAt,
        bindIp, bindUserAgent, node1Status, node2Status, observeStatus, status,
        abnormalReason, identityFingerprint, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, NOW(), ?, ?, 'pending', 'waiting', 'pending', 'pending_verify', '', '', NOW(), NOW())`,
    [
      row.id,
      row.inviterId,
      row.inviteeId,
      row.inviteCode,
      row.channel,
      row.clickEventId,
      row.bindIp,
      row.bindUserAgent,
    ]
  )) as unknown as [{ affectedRows: number }]
  return Number(result.affectedRows ?? 0) > 0
}

export async function findRelationByInvitee(
  inviteeId: string,
  conn?: PoolConnection
): Promise<InviteRelationRow | null> {
  return runOne<InviteRelationRow>(
    conn,
    'SELECT * FROM invite_relation WHERE inviteeId = ? LIMIT 1',
    [inviteeId]
  )
}

export async function findRelationByInviteeForUpdateTx(
  conn: PoolConnection,
  inviteeId: string
): Promise<InviteRelationRow | null> {
  const [rows] = await conn.query(
    'SELECT * FROM invite_relation WHERE inviteeId = ? LIMIT 1 FOR UPDATE',
    [inviteeId]
  )
  return ((rows as InviteRelationRow[])[0] as InviteRelationRow) || null
}

export async function findInviterOfInvitee(
  conn: PoolConnection,
  inviteeId: string
): Promise<string | null> {
  const row = await runOne<{ inviterId: string }>(
    conn,
    'SELECT inviterId FROM invite_relation WHERE inviteeId = ? LIMIT 1',
    [inviteeId]
  )
  return row?.inviterId || null
}

export async function markRelationInvalidTx(
  conn: PoolConnection,
  relationId: string,
  reason: string
): Promise<void> {
  await conn.query(
    `UPDATE invite_relation
        SET status = 'invalid',
            abnormalReason = CASE WHEN abnormalReason = '' THEN ? ELSE abnormalReason END,
            updatedAt = NOW()
      WHERE id = ? AND status <> 'invalid'`,
    [reason.slice(0, 500), relationId]
  )
}

export async function appendRelationAbnormalReasonTx(
  conn: PoolConnection,
  relationId: string,
  reason: string
): Promise<void> {
  const text = reason.slice(0, 200)
  await conn.query(
    `UPDATE invite_relation
        SET abnormalReason = CASE
              WHEN abnormalReason = '' THEN ?
              WHEN abnormalReason LIKE CONCAT('%', ?, '%') THEN abnormalReason
              ELSE CONCAT(LEFT(abnormalReason, 300), '；', ?)
            END,
            updatedAt = NOW()
      WHERE id = ?`,
    [text, text, text, relationId]
  )
}

export async function setRelationIdentityFingerprintTx(
  conn: PoolConnection,
  relationId: string,
  fingerprint: string
): Promise<void> {
  await conn.query(
    'UPDATE invite_relation SET identityFingerprint = ?, updatedAt = NOW() WHERE id = ?',
    [fingerprint, relationId]
  )
}

export async function activateRelationTx(
  conn: PoolConnection,
  relationId: string
): Promise<boolean> {
  const [result] = (await conn.query(
    `UPDATE invite_relation
        SET status = 'active',
            activatedAt = COALESCE(activatedAt, NOW()),
            updatedAt = NOW()
      WHERE id = ? AND status = 'pending_verify'`,
    [relationId]
  )) as unknown as [{ affectedRows: number }]
  return Number(result.affectedRows ?? 0) > 0
}

export async function markRelationNode1GrantedTx(
  conn: PoolConnection,
  relationId: string,
  rewardCents: number
): Promise<void> {
  await conn.query(
    `UPDATE invite_relation
        SET node1Status = 'passed',
            node1RewardCents = ?,
            node1GrantedAt = NOW(),
            updatedAt = NOW()
      WHERE id = ? AND node1Status = 'pending'`,
    [rewardCents, relationId]
  )
}

export async function ensureWalletRowTx(conn: PoolConnection, userId: string): Promise<void> {
  await conn.query('INSERT IGNORE INTO user_wallet (userId) VALUES (?)', [userId])
}

export async function insertWalletRecordIgnoreTx(
  conn: PoolConnection,
  input: {
    id: string
    userId: string
    type: string
    amountCents: number
    status: string
    direction?: 1 | -1
    settleDate?: string | null
    orderId?: string
    inviteeId?: string
    inviteRelationId?: string
    rateBps?: number
    isShadow?: boolean
    calcSnapshot?: unknown
    idempotencyKey: string
    remark?: string
    createdBy?: string
  }
): Promise<boolean> {
  const [result] = (await conn.query(
    `INSERT IGNORE INTO wallet_record
       (id, userId, type, direction, amountCents, status, settleDate, orderId, inviteeId,
        inviteRelationId, rateBps, isShadow, calcSnapshot, idempotencyKey, remark, createdBy,
        createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    [
      input.id,
      input.userId,
      input.type,
      input.direction ?? 1,
      input.amountCents,
      input.status,
      input.settleDate ?? null,
      input.orderId ?? '',
      input.inviteeId ?? '',
      input.inviteRelationId ?? '',
      input.rateBps ?? 0,
      input.isShadow ? 1 : 0,
      input.calcSnapshot === undefined ? null : JSON.stringify(input.calcSnapshot),
      input.idempotencyKey,
      input.remark ?? '',
      input.createdBy ?? '',
    ]
  )) as unknown as [{ affectedRows: number }]
  return Number(result.affectedRows ?? 0) > 0
}

export async function addWalletAvailableTx(
  conn: PoolConnection,
  userId: string,
  amountCents: number
): Promise<void> {
  await conn.query(
    `UPDATE user_wallet
        SET availableCents = availableCents + ?,
            version = version + 1,
            updatedAt = NOW()
      WHERE userId = ?`,
    [amountCents, userId]
  )
}

export async function addWalletPendingTx(
  conn: PoolConnection,
  userId: string,
  amountCents: number
): Promise<void> {
  await conn.query(
    `UPDATE user_wallet
        SET pendingCents = pendingCents + ?,
            version = version + 1,
            updatedAt = NOW()
      WHERE userId = ?`,
    [amountCents, userId]
  )
}

export async function getUserLevelTx(
  conn: PoolConnection,
  userId: string
): Promise<UserLevelRow | null> {
  const [rows] = await conn.query(
    'SELECT * FROM user_level WHERE userId = ? LIMIT 1',
    [userId]
  )
  return ((rows as UserLevelRow[])[0] as UserLevelRow | undefined) || null
}

/** 被邀请人在节点 1 审核通过后的固定窗口内已结算的订单数（含当前订单） */
export async function countInviteeSettledOrdersTx(
  conn: PoolConnection,
  inviteeId: string,
  activatedAt: string | Date | null,
  windowDays: number
): Promise<number> {
  if (!activatedAt) return 0
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS total FROM orders
      WHERE userId = ? AND deleted = 0 AND status = 'settled'
        AND COALESCE(settledAt, updatedAt) >= ?
        AND COALESCE(settledAt, updatedAt) < DATE_ADD(?, INTERVAL ? DAY)`,
    [inviteeId, activatedAt, activatedAt, windowDays]
  )
  return Number((rows as Array<{ total?: number | string }>)[0]?.total) || 0
}

export async function grantNode2Tx(
  conn: PoolConnection,
  relationId: string,
  rewardCents: number,
  triggerOrderId: string
): Promise<boolean> {
  const [result] = (await conn.query(
    `UPDATE invite_relation
        SET node2Status = 'granted', node2RewardCents = ?, node2TriggerOrderId = ?,
            node2GrantedAt = NOW(), updatedAt = NOW()
      WHERE id = ? AND node2Status = 'waiting'`,
    [rewardCents, triggerOrderId, relationId]
  )) as unknown as [{ affectedRows: number }]
  return Number(result.affectedRows ?? 0) > 0
}

/** 节点 2 窗口到期：从节点 1 审核通过起算；未激活关系不计入 */
export async function expireNode2Waiting(windowDays: number): Promise<number> {
  const result = (await query(
    `UPDATE invite_relation
        SET node2Status = 'expired', updatedAt = NOW()
      WHERE node2Status = 'waiting'
        AND (
          (activatedAt IS NOT NULL AND activatedAt < DATE_SUB(NOW(), INTERVAL ? DAY))
          OR (
            activatedAt IS NULL
            AND status IN ('active', 'frozen')
            AND boundAt < DATE_SUB(NOW(), INTERVAL ? DAY)
          )
        )`,
    [windowDays, windowDays]
  )) as { affectedRows?: number }
  return Number(result?.affectedRows ?? 0)
}

export async function findVerificationByUser(userId: string): Promise<UserVerificationRow | null> {
  return queryOne<UserVerificationRow>(
    'SELECT * FROM user_verification WHERE userId = ? LIMIT 1',
    [userId]
  )
}

export async function findVerificationById(id: string): Promise<UserVerificationRow | null> {
  return queryOne<UserVerificationRow>(
    'SELECT * FROM user_verification WHERE id = ? LIMIT 1',
    [id]
  )
}

export async function findVerificationByUserForUpdateTx(
  conn: PoolConnection,
  userId: string
): Promise<UserVerificationRow | null> {
  const [rows] = await conn.query(
    'SELECT * FROM user_verification WHERE userId = ? LIMIT 1 FOR UPDATE',
    [userId]
  )
  return ((rows as UserVerificationRow[])[0] as UserVerificationRow) || null
}

export async function findVerificationByIdForUpdateTx(
  conn: PoolConnection,
  id: string
): Promise<UserVerificationRow | null> {
  const [rows] = await conn.query(
    'SELECT * FROM user_verification WHERE id = ? LIMIT 1 FOR UPDATE',
    [id]
  )
  return ((rows as UserVerificationRow[])[0] as UserVerificationRow) || null
}

export async function findVerificationByHash(idCardHash: string): Promise<{ userId: string } | null> {
  return queryOne<{ userId: string }>(
    'SELECT userId FROM user_verification WHERE idCardHash = ? LIMIT 1',
    [idCardHash]
  )
}

export async function insertUserVerification(
  row: UserVerificationRow,
  conn?: PoolConnection
): Promise<void> {
  await run(
    conn,
    `INSERT INTO user_verification
       (id, userId, realNameMasked, realNameEnc, idCardMasked, idCardEnc, idCardHash,
        status, submitIp, submittedAt, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NOW(), NOW(), NOW())`,
    [
      row.id,
      row.userId,
      row.realNameMasked,
      row.realNameEnc,
      row.idCardMasked,
      row.idCardEnc,
      row.idCardHash,
      row.submitIp,
    ]
  )
}

/** 仅允许被驳回的记录重新提交，重置审核字段并清除旧驳回原因 */
export async function resetVerificationForResubmit(
  row: UserVerificationRow,
  conn?: PoolConnection
): Promise<boolean> {
  const [result] = (await run(
    conn,
    `UPDATE user_verification
        SET realNameMasked = ?, realNameEnc = ?, idCardMasked = ?, idCardEnc = ?,
            idCardHash = ?, bankCardMasked = '', bankCardEnc = NULL,
            bankCardFingerprint = '', bankName = '', status = 'pending', submitIp = ?,
            submittedAt = NOW(), reviewedAt = NULL, reviewedBy = '', rejectReason = '',
            updatedAt = NOW()
      WHERE id = ? AND status = 'rejected'`,
    [
      row.realNameMasked,
      row.realNameEnc,
      row.idCardMasked,
      row.idCardEnc,
      row.idCardHash,
      row.submitIp,
      row.id,
    ]
  )) as unknown as [{ affectedRows: number }]
  return Number(result.affectedRows ?? 0) > 0
}

export async function reviewVerificationTx(
  conn: PoolConnection,
  input: {
    id: string
    status: 'approved' | 'rejected'
    reviewedBy: string
    rejectReason?: string
  }
): Promise<void> {
  await conn.query(
    `UPDATE user_verification
        SET status = ?, reviewedAt = NOW(), reviewedBy = ?, rejectReason = ?, updatedAt = NOW()
      WHERE id = ?`,
    [input.status, input.reviewedBy, (input.rejectReason ?? '').slice(0, 500), input.id]
  )
}

export async function listVerifications(params: {
  status?: string
  page: number
  pageSize: number
}): Promise<{ list: VerificationListRow[]; total: number }> {
  const where: string[] = []
  const args: unknown[] = []
  if (params.status) {
    where.push('v.status = ?')
    args.push(params.status)
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
  const offset = (params.page - 1) * params.pageSize

  const list = (await query(
    `SELECT v.id, v.userId, v.realNameMasked, v.idCardMasked,
            v.status, v.submitIp, v.submittedAt, v.reviewedAt, v.reviewedBy, v.rejectReason,
            u.phone, u.nickname,
            r.id AS relationId, r.inviterId, r.status AS relationStatus,
            r.abnormalReason, r.node1Status, r.boundAt,
            inviter.phone AS inviterPhone
       FROM user_verification v
       JOIN users u ON u.id = v.userId
       LEFT JOIN invite_relation r ON r.inviteeId = v.userId
       LEFT JOIN users inviter ON inviter.id = r.inviterId
       ${whereSql}
      ORDER BY v.submittedAt ASC
      LIMIT ${params.pageSize} OFFSET ${offset}`,
    args
  )) as VerificationListRow[]

  const countRow = await queryOne<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM user_verification v ${whereSql}`,
    args
  )
  return { list, total: Number(countRow?.total ?? 0) }
}

export async function getReferralSettings(conn?: PoolConnection): Promise<ReferralSettingsRow | null> {
  return runOne<ReferralSettingsRow>(
    conn,
    'SELECT * FROM referral_settings WHERE id = 1 LIMIT 1'
  )
}

export async function ensureUserLevelTx(conn: PoolConnection, userId: string): Promise<void> {
  await conn.query(
    `INSERT IGNORE INTO user_level
       (userId, currentLevelCode, maxLevelCode, commissionRateBps, prepayBonusPoints)
     VALUES (?, 'bronze', 'bronze', 300, 0)`,
    [userId]
  )
}

export async function getUserLevel(userId: string): Promise<UserLevelRow | null> {
  return queryOne<UserLevelRow>('SELECT * FROM user_level WHERE userId = ? LIMIT 1', [userId])
}

export async function countInvitesOfInviter(inviterId: string): Promise<InviteCountRow> {
  const row = await queryOne<InviteCountRow>(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE
              WHEN status = 'active' AND node1Status = 'passed' AND observeStatus = 'passed'
              THEN 1 ELSE 0 END), 0) AS valid,
            COALESCE(SUM(CASE WHEN status = 'pending_verify' THEN 1 ELSE 0 END), 0) AS pending
       FROM invite_relation
      WHERE inviterId = ?`,
    [inviterId]
  )
  return {
    total: Number(row?.total ?? 0),
    valid: Number(row?.valid ?? 0),
    pending: Number(row?.pending ?? 0),
  }
}

export async function listRelationsOfInviter(
  inviterId: string,
  page: number,
  pageSize: number
): Promise<{ list: InviteeRelationRow[]; total: number }> {
  const countRow = await queryOne<{ total: number | string }>(
    'SELECT COUNT(*) AS total FROM invite_relation WHERE inviterId = ?',
    [inviterId]
  )
  const offset = Math.max(0, (page - 1) * pageSize)
  const list = (await query(
    `SELECT r.id, r.inviteeId, r.status, r.node1Status, r.node2Status,
            r.observeStatus, r.boundAt, r.createdAt, u.phone
       FROM invite_relation r
       LEFT JOIN users u ON u.id = r.inviteeId
      WHERE r.inviterId = ?
      ORDER BY r.boundAt DESC, r.id DESC
      LIMIT ? OFFSET ?`,
    [inviterId, pageSize, offset]
  )) as InviteeRelationRow[]
  return { list, total: Number(countRow?.total ?? 0) }
}

export async function listEnabledLevels(): Promise<InviteLevelRow[]> {
  return (await query(
    'SELECT * FROM invite_level WHERE enabled = 1 ORDER BY sortOrder ASC, levelCode ASC'
  )) as InviteLevelRow[]
}

export async function findInviteLevelByCode(code: string): Promise<InviteLevelRow | null> {
  return queryOne<InviteLevelRow>('SELECT * FROM invite_level WHERE levelCode = ? LIMIT 1', [code])
}

export async function listAllLevels(): Promise<InviteLevelRow[]> {
  return (await query(
    'SELECT * FROM invite_level ORDER BY sortOrder ASC, levelCode ASC'
  )) as InviteLevelRow[]
}

export async function updateInviteLevelTx(
  conn: PoolConnection,
  input: {
    levelCode: string
    levelName: string
    minInviteCount: number
    minOrderCount: number
    commissionRateBps: number
    prepayBonusPoints: number
    enabled: boolean
    sortOrder: number
  }
): Promise<number> {
  const [result] = (await conn.query(
    `UPDATE invite_level
        SET levelName = ?, minInviteCount = ?, minOrderCount = ?, commissionRateBps = ?,
            prepayBonusPoints = ?, enabled = ?, sortOrder = ?, updatedAt = NOW()
      WHERE levelCode = ?`,
    [
      input.levelName,
      input.minInviteCount,
      input.minOrderCount,
      input.commissionRateBps,
      input.prepayBonusPoints,
      input.enabled ? 1 : 0,
      input.sortOrder,
      input.levelCode,
    ]
  )) as unknown as [{ affectedRows: number }]
  return Number(result.affectedRows ?? 0)
}

export async function updateReferralSettings(
  input: {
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
  },
  updatedBy: string
): Promise<void> {
  await query(
    `UPDATE referral_settings
        SET node1RewardCents = ?, node2RewardCents = ?, node2OrderTarget = ?, node2WindowDays = ?,
            observationDays = ?, attributionWindowDays = ?, passRateRedlineBps = ?,
            fraudMinOrderCount = ?, prepayCapPercent = ?, withdrawMinCents = ?,
            withdrawBatchDays = ?, freezeEnabled = ?, updatedBy = ?, updatedAt = NOW()
      WHERE id = 1`,
    [
      input.node1RewardCents,
      input.node2RewardCents,
      input.node2OrderTarget,
      input.node2WindowDays,
      input.observationDays,
      input.attributionWindowDays,
      input.passRateRedlineBps,
      input.fraudMinOrderCount,
      input.prepayCapPercent,
      input.withdrawMinCents,
      input.withdrawBatchDays,
      input.freezeEnabled ? 1 : 0,
      updatedBy.slice(0, 100),
    ]
  )
}

export async function listAdminRelations(params: {
  status?: string
  keyword?: string
  page: number
  pageSize: number
}): Promise<{ list: AdminInviteRelationRow[]; total: number }> {
  const conditions: string[] = []
  const values: unknown[] = []
  if (params.status) {
    conditions.push('r.status = ?')
    values.push(params.status)
  }
  if (params.keyword) {
    const like = `%${params.keyword.replace(/[!%_]/g, (char) => `!${char}`)}%`
    conditions.push(
      `(r.id LIKE ? ESCAPE '!' OR r.inviterId LIKE ? ESCAPE '!' OR r.inviteeId LIKE ? ESCAPE '!'
        OR iu.phone LIKE ? ESCAPE '!' OR iu.nickname LIKE ? ESCAPE '!'
        OR eu.phone LIKE ? ESCAPE '!' OR eu.nickname LIKE ? ESCAPE '!')`
    )
    values.push(like, like, like, like, like, like, like)
  }
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
  const totalRow = await queryOne<{ total: number | string }>(
    `SELECT COUNT(1) AS total FROM invite_relation r
       LEFT JOIN users iu ON iu.id = r.inviterId
       LEFT JOIN users eu ON eu.id = r.inviteeId${where}`,
    values
  )
  const offset = Math.max(0, (params.page - 1) * params.pageSize)
  const list = (await query(
    `SELECT r.id, r.inviterId, r.inviteeId, r.inviteCode, r.channel, r.status,
            r.node1Status, r.node2Status, r.observeStatus, r.abnormalReason, r.boundAt,
            iu.phone AS inviterPhone, iu.nickname AS inviterName,
            eu.phone AS inviteePhone, eu.nickname AS inviteeName
       FROM invite_relation r
       LEFT JOIN users iu ON iu.id = r.inviterId
       LEFT JOIN users eu ON eu.id = r.inviteeId
       ${where}
      ORDER BY r.boundAt DESC, r.id DESC
      LIMIT ? OFFSET ?`,
    [...values, params.pageSize, offset]
  )) as AdminInviteRelationRow[]
  return { list, total: Number(totalRow?.total ?? 0) }
}

export async function findRelationByIdForUpdateTx(
  conn: PoolConnection,
  id: string
): Promise<InviteRelationRow | null> {
  const [rows] = await conn.query('SELECT * FROM invite_relation WHERE id = ? LIMIT 1 FOR UPDATE', [
    id,
  ])
  return ((rows as InviteRelationRow[])[0] as InviteRelationRow) || null
}

export async function updateRelationStatusTx(
  conn: PoolConnection,
  input: { id: string; from: string; to: string; abnormalReason: string }
): Promise<boolean> {
  const [result] = (await conn.query(
    `UPDATE invite_relation
        SET status = ?, abnormalReason = ?, updatedAt = NOW()
      WHERE id = ? AND status = ?`,
    [input.to, input.abnormalReason.slice(0, 500), input.id, input.from]
  )) as unknown as [{ affectedRows: number }]
  return Number(result.affectedRows ?? 0) > 0
}

export async function listUserLevelsForRecalc(
  afterUserId: string,
  limit: number
): Promise<UserLevelRow[]> {
  return (await query(
    'SELECT * FROM user_level WHERE userId > ? ORDER BY userId ASC LIMIT ?',
    [afterUserId, limit]
  )) as UserLevelRow[]
}

/**
 * 等级/风控统计：
 * - 有效邀请 = 关系有效且节点 1、观察期均通过；
 * - 团队单量 = 非失效关系名下的 settled 订单（orders.userId 已归主账号，含员工单）；
 * - 近 30 天合格率以 approved+settled 为通过、rejected 为拒绝。
 */
export async function computeLevelStats(inviterId: string): Promise<LevelStatsRow> {
  const row = await queryOne<LevelStatsRow>(
    `SELECT
       (SELECT COUNT(*) FROM invite_relation r
         WHERE r.inviterId = ?
           AND r.status = 'active'
           AND r.node1Status = 'passed'
           AND r.observeStatus = 'passed') AS inviteCount,
       (SELECT COUNT(*) FROM invite_relation r
          JOIN orders o ON o.userId = r.inviteeId AND o.status = 'settled'
         WHERE r.inviterId = ? AND r.status <> 'invalid') AS teamOrderCount,
       (SELECT COUNT(*) FROM invite_relation r
          JOIN orders o ON o.userId = r.inviteeId
         WHERE r.inviterId = ? AND r.status <> 'invalid'
           AND o.status IN ('approved', 'settled')
           AND o.createdAt >= DATE_SUB(NOW(), INTERVAL 30 DAY)) AS passCount30d,
       (SELECT COUNT(*) FROM invite_relation r
          JOIN orders o ON o.userId = r.inviteeId
         WHERE r.inviterId = ? AND r.status <> 'invalid'
           AND o.status = 'rejected'
           AND o.createdAt >= DATE_SUB(NOW(), INTERVAL 30 DAY)) AS rejectCount30d,
       (SELECT COUNT(*) FROM invite_relation r
          JOIN orders o ON o.userId = r.inviteeId
         WHERE r.inviterId = ? AND r.status <> 'invalid'
           AND o.status IN ('approved', 'settled', 'rejected')
           AND o.createdAt >= DATE_SUB(NOW(), INTERVAL 30 DAY)) AS orderCount30d`,
    [inviterId, inviterId, inviterId, inviterId, inviterId]
  )
  return {
    inviteCount: Number(row?.inviteCount ?? 0),
    teamOrderCount: Number(row?.teamOrderCount ?? 0),
    passCount30d: Number(row?.passCount30d ?? 0),
    rejectCount30d: Number(row?.rejectCount30d ?? 0),
    orderCount30d: Number(row?.orderCount30d ?? 0),
  }
}

export async function updateUserLevelRank(input: {
  userId: string
  currentLevelCode: string
  maxLevelCode: string
  commissionRateBps: number
  prepayBonusPoints: number
  inviteCount: number
  teamOrderCount: number
  levelChanged: boolean
}): Promise<void> {
  await query(
    `UPDATE user_level
        SET currentLevelCode = ?, maxLevelCode = ?, commissionRateBps = ?,
            prepayBonusPoints = ?, inviteCount = ?, teamOrderCount = ?,
            levelChangedAt = IF(?, NOW(), levelChangedAt),
            statsUpdatedAt = NOW(), updatedAt = NOW()
      WHERE userId = ?`,
    [
      input.currentLevelCode,
      input.maxLevelCode,
      input.commissionRateBps,
      input.prepayBonusPoints,
      input.inviteCount,
      input.teamOrderCount,
      input.levelChanged ? 1 : 0,
      input.userId,
    ]
  )
}

export async function updateUserLevelFraud(input: {
  userId: string
  passRateBps30d: number | null
  orderCount30d: number
  prepayFrozen: boolean
  frozenReason: string
}): Promise<void> {
  await query(
    `UPDATE user_level
        SET passRateBps30d = ?, orderCount30d = ?, prepayFrozen = ?,
            frozenReason = ?, statsUpdatedAt = NOW(), updatedAt = NOW()
      WHERE userId = ?`,
    [
      input.passRateBps30d,
      input.orderCount30d,
      input.prepayFrozen ? 1 : 0,
      input.frozenReason,
      input.userId,
    ]
  )
}

export async function listDueObservations(
  days: number,
  limit: number
): Promise<InviteRelationRow[]> {
  return (await query(
    `SELECT * FROM invite_relation
      WHERE observeStatus = 'pending'
        AND status IN ('pending_verify', 'active')
        AND boundAt <= DATE_SUB(NOW(), INTERVAL ? DAY)
      ORDER BY id ASC
      LIMIT ${limit}`,
    [days]
  )) as InviteRelationRow[]
}

export async function listSuspiciousObservations(limit: number): Promise<InviteRelationRow[]> {
  return (await query(
    `SELECT * FROM invite_relation
      WHERE observeStatus = 'suspicious'
        AND status IN ('pending_verify', 'active')
      ORDER BY id ASC
      LIMIT ${limit}`
  )) as InviteRelationRow[]
}

export async function hasApprovedOrderInWindow(
  inviteeId: string,
  boundAt: string | Date,
  days: number
): Promise<boolean> {
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM orders
      WHERE userId = ?
        AND status IN ('approved', 'pending_payment', 'settled')
        AND createdAt >= ?
        AND createdAt < DATE_ADD(?, INTERVAL ? DAY)
      LIMIT 1`,
    [inviteeId, boundAt, boundAt, days]
  )
  return !!row
}

export async function hasAnyApprovedOrderSince(
  inviteeId: string,
  boundAt: string | Date
): Promise<boolean> {
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM orders
      WHERE userId = ?
        AND status IN ('approved', 'pending_payment', 'settled')
        AND createdAt >= ?
      LIMIT 1`,
    [inviteeId, boundAt]
  )
  return !!row
}

export async function updateObservationStatus(
  relationId: string,
  status: 'passed' | 'suspicious'
): Promise<void> {
  await query(
    `UPDATE invite_relation
        SET observeStatus = ?, observeCheckedAt = NOW(), updatedAt = NOW()
      WHERE id = ? AND observeStatus <> ?`,
    [status, relationId, status]
  )
}

export async function deleteClickEventsBefore(days: number): Promise<number> {
  const result = (await query(
    `DELETE FROM invite_event
      WHERE eventType = 'click'
        AND createdAt < DATE_SUB(NOW(), INTERVAL ? DAY)`,
    [days]
  )) as { affectedRows?: number }
  return Number(result.affectedRows ?? 0)
}

export async function findJobRun(jobName: string, runKey: string): Promise<JobRunRow | null> {
  return queryOne<JobRunRow>(
    'SELECT * FROM job_runs WHERE jobName = ? AND runKey = ? LIMIT 1',
    [jobName, runKey]
  )
}

/**
 * 原子占位：同一 (jobName, runKey) 只允许一个执行者。
 * 已成功或正在运行的记录直接跳过；失败记录允许当天补跑。
 */
export async function claimJobRun(id: string, jobName: string, runKey: string): Promise<boolean> {
  const insertResult = (await query(
    `INSERT IGNORE INTO job_runs (id, jobName, runKey, status, startedAt)
     VALUES (?, ?, ?, 'running', NOW())`,
    [id, jobName, runKey]
  )) as { affectedRows?: number }
  if (Number(insertResult.affectedRows ?? 0) > 0) return true

  const retryResult = (await query(
    `UPDATE job_runs
        SET id = ?, status = 'running', startedAt = NOW(), finishedAt = NULL, stats = NULL, error = NULL
      WHERE jobName = ? AND runKey = ?
        AND (status = 'failed'
             OR (status = 'running' AND startedAt < DATE_SUB(NOW(), INTERVAL 30 MINUTE)))`,
    [id, jobName, runKey]
  )) as { affectedRows?: number }
  return Number(retryResult.affectedRows ?? 0) > 0
}

export async function finishJobRun(
  id: string,
  status: 'success' | 'failed',
  stats: Record<string, unknown> | null,
  error: string | null
): Promise<void> {
  await query(
    `UPDATE job_runs
        SET status = ?, finishedAt = NOW(), stats = ?, error = ?
      WHERE id = ?`,
    [status, stats ? JSON.stringify(stats) : null, error, id]
  )
}