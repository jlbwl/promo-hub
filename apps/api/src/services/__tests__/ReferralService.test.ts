import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dataMocks = vi.hoisted(() => ({
  withTransaction: vi.fn(),
}))

const referralMocks = vi.hoisted(() => ({
  activateRelationTx: vi.fn(),
  addWalletAvailableTx: vi.fn(),
  appendRelationAbnormalReasonTx: vi.fn(),
  claimJobRun: vi.fn(),
  countRegisterEventsByIp: vi.fn(),
  countInvitesOfInviter: vi.fn(),
  deleteClickEventsBefore: vi.fn(),
  ensureUserLevelTx: vi.fn(),
  ensureWalletRowTx: vi.fn(),
  findInviteCodeByCode: vi.fn(),
  findInviteCodeByUser: vi.fn(),
  findInviteEventById: vi.fn(),
  findInviterOfInvitee: vi.fn(),
  findJobRun: vi.fn(),
  findRelationByInvitee: vi.fn(),
  findRelationByInviteeForUpdateTx: vi.fn(),
  findRelationByIdForUpdateTx: vi.fn(),
  findVerificationByHash: vi.fn(),
  findVerificationById: vi.fn(),
  findVerificationByIdForUpdateTx: vi.fn(),
  findVerificationByUser: vi.fn(),
  findVerificationByUserForUpdateTx: vi.fn(),
  finishJobRun: vi.fn(),
  getUserLevel: vi.fn(),
  getReferralSettings: vi.fn(),
  hasAnyApprovedOrderSince: vi.fn(),
  hasApprovedOrderInWindow: vi.fn(),
  insertInviteCodeTx: vi.fn(),
  insertInviteEvent: vi.fn(),
  insertInviteRelationIgnoreTx: vi.fn(),
  insertUserVerification: vi.fn(),
  insertWalletRecordIgnoreTx: vi.fn(),
  isDuplicateKeyError: vi.fn(),
  listDueObservations: vi.fn(),
  listAdminRelations: vi.fn(),
  listAllLevels: vi.fn(),
  listEnabledLevels: vi.fn(),
  listRelationsOfInviter: vi.fn(),
  listSuspiciousObservations: vi.fn(),
  listVerifications: vi.fn(),
  markRelationInvalidTx: vi.fn(),
  markRelationNode1GrantedTx: vi.fn(),
  resetVerificationForResubmit: vi.fn(),
  reviewVerificationTx: vi.fn(),
  setRelationIdentityFingerprintTx: vi.fn(),
  updateInviteLevelTx: vi.fn(),
  updateObservationStatus: vi.fn(),
  updateReferralSettings: vi.fn(),
  updateRelationStatusTx: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../../data/referral.js', () => referralMocks)
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { referralService } from '../ReferralService.js'
import { encryptIdCard, hashIdCard } from '../../utils/referralCrypto.js'

const conn = { id: 'fake-conn' } as never
const CODE = '23456789'
const INVITER_ID = 'u_inviter'
const INVITEE_ID = 'u_invitee'
const VALID_ID_CARD = '11010519491231002X'

const RELATION = {
  id: 'rel_1',
  inviterId: INVITER_ID,
  inviteeId: INVITEE_ID,
  inviteCode: CODE,
  channel: 'link',
  clickEventId: '',
  boundAt: new Date(),
  activatedAt: null,
  bindIp: '',
  bindUserAgent: '',
  node1Status: 'pending' as const,
  node1RewardCents: 0,
  node1GrantedAt: null,
  node2Status: 'waiting' as const,
  node2RewardCents: 0,
  node2TriggerOrderId: '',
  node2GrantedAt: null,
  observeStatus: 'pending' as const,
  observeCheckedAt: null,
  status: 'pending_verify' as const,
  abnormalReason: '',
  identityFingerprint: '',
  createdAt: new Date(),
  updatedAt: new Date(),
}

let envBackup: Record<string, string | undefined>

beforeEach(() => {
  vi.clearAllMocks()
  envBackup = {
    REFERRAL_BIND_ENABLED: process.env.REFERRAL_BIND_ENABLED,
    REFERRAL_NODE1_ENABLED: process.env.REFERRAL_NODE1_ENABLED,
    REFERRAL_SHARE_ENABLED: process.env.REFERRAL_SHARE_ENABLED,
    REFERRAL_SHARE_MODE: process.env.REFERRAL_SHARE_MODE,
    REFERRAL_WITHDRAW_ENABLED: process.env.REFERRAL_WITHDRAW_ENABLED,
  }
  process.env.REFERRAL_BIND_ENABLED = 'true'
  process.env.REFERRAL_NODE1_ENABLED = 'true'

  dataMocks.withTransaction.mockImplementation(async (fn: (c: never) => unknown) => fn(conn))
  referralMocks.findJobRun.mockResolvedValue(null)
  referralMocks.claimJobRun.mockResolvedValue(true)
  referralMocks.finishJobRun.mockResolvedValue(undefined)
  referralMocks.insertInviteEvent.mockResolvedValue(undefined)
  referralMocks.insertInviteRelationIgnoreTx.mockResolvedValue(true)
  referralMocks.getReferralSettings.mockResolvedValue(null)
  referralMocks.findInviterOfInvitee.mockResolvedValue(null)
  referralMocks.countRegisterEventsByIp.mockResolvedValue(0)
  referralMocks.ensureUserLevelTx.mockResolvedValue(undefined)
  referralMocks.ensureWalletRowTx.mockResolvedValue(undefined)
  referralMocks.addWalletAvailableTx.mockResolvedValue(undefined)
  referralMocks.markRelationNode1GrantedTx.mockResolvedValue(undefined)
  referralMocks.insertWalletRecordIgnoreTx.mockResolvedValue(true)
  referralMocks.isDuplicateKeyError.mockReturnValue(false)
  referralMocks.findVerificationByHash.mockResolvedValue(null)
  referralMocks.findRelationByInvitee.mockResolvedValue(null)
})

afterEach(() => {
  for (const [key, value] of Object.entries(envBackup)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

const activeCodeRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'ic_1',
  userId: INVITER_ID,
  code: CODE,
  status: 'active',
  inviterStatus: 'active',
  ...overrides,
})

describe('邀请绑定', () => {
  it('开关关闭时注册钩子与 touch 均不产生任何数据', async () => {
    process.env.REFERRAL_BIND_ENABLED = 'false'

    await referralService.onUserCreatedTx(conn, { userId: INVITEE_ID, inviteCode: CODE })
    const result = await referralService.touch({ code: CODE })

    expect(result.valid).toBe(false)
    expect(referralMocks.insertInviteEvent).not.toHaveBeenCalled()
    expect(referralMocks.insertInviteRelationIgnoreTx).not.toHaveBeenCalled()
  })

  it('手填邀请码无需 touch 即可绑定，关系落在待实名态', async () => {
    referralMocks.findInviteCodeByCode.mockResolvedValue(activeCodeRow())

    const bound = await referralService.bindNewUserTx(conn, {
      userId: INVITEE_ID,
      inviteCode: ` ${CODE.toLowerCase()} `,
      ip: '10.0.0.1',
    })

    expect(bound).toBe(true)
    const relation = referralMocks.insertInviteRelationIgnoreTx.mock.calls[0][1]
    expect(relation).toMatchObject({
      inviterId: INVITER_ID,
      inviteeId: INVITEE_ID,
      inviteCode: CODE,
      channel: 'manual',
      status: 'pending_verify',
      observeStatus: 'pending',
      node1Status: 'pending',
      node1RewardCents: 0,
    })
    expect(referralMocks.insertInviteEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'register', userId: INVITEE_ID, code: CODE }),
      conn
    )
  })

  it('touch 在 30 天窗口内可归因，并沿用点击来源渠道', async () => {
    referralMocks.findInviteCodeByCode.mockResolvedValue(activeCodeRow())
    referralMocks.findInviteEventById.mockResolvedValue({
      id: 'ie_click',
      eventType: 'click',
      code: CODE,
      inviterId: INVITER_ID,
      channel: 'qr',
      createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    })

    const bound = await referralService.bindNewUserTx(conn, {
      userId: INVITEE_ID,
      inviteCode: CODE,
      inviteTouchId: 'ie_click',
    })

    expect(bound).toBe(true)
    expect(referralMocks.insertInviteRelationIgnoreTx.mock.calls[0][1]).toMatchObject({
      channel: 'qr',
      clickEventId: 'ie_click',
    })
  })

  it('touch 超过归因窗口或与邀请码不匹配时拒绝绑定', async () => {
    referralMocks.findInviteCodeByCode.mockResolvedValue(activeCodeRow())
    referralMocks.findInviteEventById.mockResolvedValue({
      id: 'ie_old',
      eventType: 'click',
      code: CODE,
      inviterId: INVITER_ID,
      channel: 'link',
      createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
    })

    const expired = await referralService.bindNewUserTx(conn, {
      userId: INVITEE_ID,
      inviteCode: CODE,
      inviteTouchId: 'ie_old',
    })

    referralMocks.findInviteEventById.mockResolvedValue({
      id: 'ie_other',
      eventType: 'click',
      code: '34567892',
      inviterId: INVITER_ID,
      channel: 'link',
      createdAt: new Date(),
    })
    const mismatched = await referralService.bindNewUserTx(conn, {
      userId: INVITEE_ID,
      inviteCode: CODE,
      inviteTouchId: 'ie_other',
    })

    expect(expired).toBe(false)
    expect(mismatched).toBe(false)
    expect(referralMocks.insertInviteRelationIgnoreTx).not.toHaveBeenCalled()
  })

  it('自邀与邀请链环路均拒绝绑定', async () => {
    referralMocks.findInviteCodeByCode.mockResolvedValue(activeCodeRow())
    const selfBound = await referralService.bindNewUserTx(conn, {
      userId: INVITER_ID,
      inviteCode: CODE,
    })

    referralMocks.findInviteCodeByCode.mockResolvedValue(activeCodeRow())
    // 邀请人正被新用户邀请，构成闭环
    referralMocks.findInviterOfInvitee.mockResolvedValue(INVITEE_ID)
    const cyclicBound = await referralService.bindNewUserTx(conn, {
      userId: INVITEE_ID,
      inviteCode: CODE,
    })

    expect(selfBound).toBe(false)
    expect(cyclicBound).toBe(false)
    expect(referralMocks.insertInviteRelationIgnoreTx).not.toHaveBeenCalled()
  })

  it('同 IP 注册聚集会打上人工复核标记', async () => {
    referralMocks.findInviteCodeByCode.mockResolvedValue(activeCodeRow())
    referralMocks.countRegisterEventsByIp.mockResolvedValue(5)
    referralMocks.appendRelationAbnormalReasonTx.mockResolvedValue(undefined)

    const bound = await referralService.bindNewUserTx(conn, {
      userId: INVITEE_ID,
      inviteCode: CODE,
      ip: '10.0.0.9',
    })

    expect(bound).toBe(true)
    expect(referralMocks.appendRelationAbnormalReasonTx).toHaveBeenCalledWith(
      conn,
      expect.any(String),
      '同 IP 注册聚集，待人工复核'
    )
  })

  it('注册钩子内绑定异常被静默吞掉，不影响建号', async () => {
    referralMocks.findInviteCodeByUser.mockResolvedValue({ code: CODE })
    referralMocks.findInviteCodeByCode.mockResolvedValue(activeCodeRow())
    referralMocks.insertInviteRelationIgnoreTx.mockRejectedValue(new Error('db down'))

    await expect(
      referralService.onUserCreatedTx(conn, { userId: INVITEE_ID, inviteCode: CODE })
    ).resolves.toBeUndefined()
  })
})

describe('实名提交与审核', () => {
  const submitInput = {
    realName: '张三',
    idCard: VALID_ID_CARD,
  }

  const approvedView = {
    status: 'approved',
    realNameMasked: '张*',
    idCardMasked: '110105********002X',
    submittedAt: new Date(),
    reviewedAt: new Date(),
    rejectReason: '',
  }

  it('提交时只落密文、摘要与掩码，不保存明文', async () => {
    referralMocks.findVerificationByUser
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(approvedView)
    referralMocks.findVerificationByUserForUpdateTx.mockResolvedValue(null)
    referralMocks.insertUserVerification.mockResolvedValue(undefined)

    const view = await referralService.submitVerification(INVITEE_ID, submitInput)

    const row = referralMocks.insertUserVerification.mock.calls[0][0]
    expect(JSON.stringify(row)).not.toContain(VALID_ID_CARD)
    expect(row).toMatchObject({
      userId: INVITEE_ID,
      realNameMasked: '张*',
      idCardMasked: '110105********002X',
      idCardHash: hashIdCard(VALID_ID_CARD),
      realNameEnc: expect.stringMatching(/^v1:/),
      idCardEnc: expect.stringMatching(/^v1:/),
    })
    expect(view.status).toBe('approved')
  })

  it('身份证与邀请人一致时作废绑定关系并拒绝提交', async () => {
    referralMocks.findVerificationByUser.mockResolvedValue(null)
    referralMocks.findVerificationByHash.mockResolvedValue({
      id: 'v_inviter',
      userId: INVITER_ID,
    })
    referralMocks.findRelationByInvitee.mockResolvedValue(RELATION)
    referralMocks.markRelationInvalidTx.mockResolvedValue(undefined)

    await expect(
      referralService.submitVerification(INVITEE_ID, submitInput)
    ).rejects.toThrow('该身份信息已被使用')

    expect(referralMocks.markRelationInvalidTx).toHaveBeenCalledWith(
      conn,
      RELATION.id,
      '实名证件与邀请人一致（自邀）'
    )
    expect(referralMocks.insertUserVerification).not.toHaveBeenCalled()
  })

  it('审核通过会激活关系并按开关发放节点一奖励', async () => {
    referralMocks.findVerificationByIdForUpdateTx.mockResolvedValue({
      id: 'v_1',
      userId: INVITEE_ID,
      status: 'pending',
    })
    referralMocks.reviewVerificationTx.mockResolvedValue(undefined)
    referralMocks.findRelationByInviteeForUpdateTx.mockResolvedValue({ ...RELATION })
    referralMocks.activateRelationTx.mockResolvedValue(undefined)

    const result = await referralService.reviewVerification({
      verificationId: 'v_1',
      action: 'approve',
      adminId: 'admin_1',
    })

    expect(referralMocks.activateRelationTx).toHaveBeenCalledWith(conn, RELATION.id)
    expect(referralMocks.insertWalletRecordIgnoreTx).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({
        userId: INVITER_ID,
        type: 'invite_node1',
        amountCents: 3000,
        inviteRelationId: RELATION.id,
        idempotencyKey: `node1:${RELATION.id}`,
      })
    )
    expect(referralMocks.addWalletAvailableTx).toHaveBeenCalledWith(conn, INVITER_ID, 3000)
    expect(result).toMatchObject({ status: 'approved', node1Granted: true, node1RewardCents: 3000 })
  })

  it('尚未激活或节点一已发放的关系不会重复入账', async () => {
    const granted = await referralService.grantNode1IfPendingTx(
      conn,
      { ...RELATION, status: 'invalid' },
      'admin_1'
    )
    const alreadyGranted = await referralService.grantNode1IfPendingTx(
      conn,
      { ...RELATION, node1Status: 'granted' },
      'admin_1'
    )

    expect(granted.granted).toBe(false)
    expect(alreadyGranted.granted).toBe(false)
    expect(referralMocks.insertWalletRecordIgnoreTx).not.toHaveBeenCalled()
  })

  it('节点一开关关闭时审核通过也不产生资金流水', async () => {
    process.env.REFERRAL_NODE1_ENABLED = 'false'
    const result = await referralService.grantNode1IfPendingTx(conn, { ...RELATION, status: 'active' }, 'admin_1')

    expect(result).toEqual({ granted: false, rewardCents: 0 })
    expect(referralMocks.insertWalletRecordIgnoreTx).not.toHaveBeenCalled()
  })

  it('钱包流水已存在时只补记关系状态，不重复加余额', async () => {
    referralMocks.insertWalletRecordIgnoreTx.mockResolvedValue(false)

    const result = await referralService.grantNode1IfPendingTx(
      conn,
      { ...RELATION, status: 'active' },
      'admin_1'
    )

    expect(result).toEqual({ granted: false, rewardCents: 3000 })
    expect(referralMocks.addWalletAvailableTx).not.toHaveBeenCalled()
    expect(referralMocks.markRelationNode1GrantedTx).toHaveBeenCalledWith(conn, RELATION.id, 3000)
  })

  it('驳回必须填写原因', async () => {
    await expect(
      referralService.reviewVerification({
        verificationId: 'v_1',
        action: 'reject',
        reason: ' ',
        adminId: 'admin_1',
      })
    ).rejects.toThrow('请填写驳回原因')

    expect(dataMocks.withTransaction).not.toHaveBeenCalled()
  })
})

describe('观察期与清理任务', () => {
  it('到期关系按首单情况判定通过/可疑，可疑单可补单恢复', async () => {
    referralMocks.listDueObservations
      .mockResolvedValueOnce([
        { ...RELATION, id: 'rel_ok', inviteeId: 'u_ok' },
        { ...RELATION, id: 'rel_bad', inviteeId: 'u_bad' },
      ])
      .mockResolvedValueOnce([])
    referralMocks.hasApprovedOrderInWindow.mockImplementation(async (userId: string) => userId === 'u_ok')
    referralMocks.listSuspiciousObservations.mockResolvedValue([
      { ...RELATION, id: 'rel_bad', inviteeId: 'u_bad' },
    ])
    referralMocks.hasAnyApprovedOrderSince.mockResolvedValue(true)
    referralMocks.updateObservationStatus.mockResolvedValue(undefined)

    const result = await referralService.runObserveCheck('2026-11-26')

    expect(result).toMatchObject({
      skipped: false,
      stats: { checked: 2, passed: 1, suspicious: 1, recovered: 1 },
    })
    expect(referralMocks.updateObservationStatus).toHaveBeenCalledWith('rel_ok', 'passed')
    expect(referralMocks.updateObservationStatus).toHaveBeenCalledWith('rel_bad', 'suspicious')
    expect(referralMocks.updateObservationStatus).toHaveBeenCalledWith('rel_bad', 'passed')
    expect(referralMocks.finishJobRun).toHaveBeenCalledWith(
      expect.any(String),
      'success',
      expect.objectContaining({ recovered: 1 }),
      null
    )
  })

  it('同一 runKey 成功执行过的任务直接跳过', async () => {
    referralMocks.findJobRun.mockResolvedValue({ id: 'job_1', status: 'success' })

    const result = await referralService.runInviteEventCleanup()

    expect(result).toEqual({ skipped: true, stats: {} })
    expect(referralMocks.claimJobRun).not.toHaveBeenCalled()
    expect(referralMocks.deleteClickEventsBefore).not.toHaveBeenCalled()
  })

  it('点击事件按 90 天保留期清理', async () => {
    referralMocks.deleteClickEventsBefore.mockResolvedValue(7)

    const result = await referralService.runInviteEventCleanup('2026-W48')

    expect(referralMocks.deleteClickEventsBefore).toHaveBeenCalledWith(90)
    expect(result).toMatchObject({ skipped: false, stats: { deleted: 7, retentionDays: 90 } })
  })
})

describe('邀请中心', () => {
  beforeEach(() => {
    referralMocks.findInviteCodeByUser.mockResolvedValue({ code: CODE })
    referralMocks.countInvitesOfInviter.mockResolvedValue({ total: 5, valid: 2, pending: 3 })
  })

  it('下发节点 2 目标、窗口与实盘可见性', async () => {
    process.env.REFERRAL_SHARE_ENABLED = 'true'
    process.env.REFERRAL_SHARE_MODE = 'live'

    const data = await referralService.getMyReferral(INVITER_ID)

    expect(data).toMatchObject({
      inviteCode: CODE,
      invitePath: `/user/r/${CODE}`,
      totalInviteCount: 5,
      validInviteCount: 2,
      pendingInviteCount: 3,
      rewards: { node2OrderTarget: 3, node2WindowDays: 90 },
      features: {
        shareMode: 'live',
        inviteCenterVisible: true,
        earningsVisible: true,
      },
    })
  })

  it('影子期与节点奖励关闭时不向用户展示收益入口', async () => {
    process.env.REFERRAL_NODE1_ENABLED = 'false'
    process.env.REFERRAL_SHARE_ENABLED = 'true'
    process.env.REFERRAL_SHARE_MODE = 'shadow'

    const data = await referralService.getMyReferral(INVITER_ID)

    expect(data.features).toMatchObject({
      shareMode: 'shadow',
      inviteCenterVisible: true,
      earningsVisible: false,
    })
  })

  it('等级对照只下发启用等级的阈值与分成率，不带后台字段', async () => {
    referralMocks.listEnabledLevels.mockResolvedValue([
      {
        id: 'lvl_1',
        levelCode: 'bronze',
        levelName: '青铜',
        minInviteCount: '0',
        minOrderCount: '0',
        commissionRateBps: '300',
        prepayBonusPoints: '0',
        enabled: 1,
        sortOrder: '1',
        updatedAt: '2026-11-01 00:00:00',
      },
      {
        id: 'lvl_2',
        levelCode: 'silver',
        levelName: '白银',
        minInviteCount: '5',
        minOrderCount: '10',
        commissionRateBps: '1200',
        prepayBonusPoints: '2',
        enabled: 1,
        sortOrder: '2',
        updatedAt: '2026-11-01 00:00:00',
      },
    ])

    const data = await referralService.listMyLevels()

    expect(data).toEqual([
      {
        levelCode: 'bronze',
        levelName: '青铜',
        minInviteCount: 0,
        minOrderCount: 0,
        commissionRateBps: 300,
        prepayBonusPoints: 0,
        sortOrder: 1,
      },
      {
        levelCode: 'silver',
        levelName: '白银',
        minInviteCount: 5,
        minOrderCount: 10,
        commissionRateBps: 1200,
        prepayBonusPoints: 2,
        sortOrder: 2,
      },
    ])
    expect(data[0]).not.toHaveProperty('enabled')
    expect(data[0]).not.toHaveProperty('updatedAt')
  })

  it('关系列表只返回掩码手机号与进度状态', async () => {
    referralMocks.listRelationsOfInviter.mockResolvedValue({
      total: 1,
      list: [
        {
          id: 'rel_1',
          inviteeId: INVITEE_ID,
          status: 'active',
          node1Status: 'passed',
          node2Status: 'waiting',
          observeStatus: 'passed',
          boundAt: '2026-11-01 10:00:00',
          createdAt: '2026-11-01 10:00:00',
          phone: '13800001111',
        },
      ],
    })

    const result = await referralService.listMyRelations(INVITER_ID, { page: 1, pageSize: 10 })

    expect(referralMocks.listRelationsOfInviter).toHaveBeenCalledWith(INVITER_ID, 1, 10)
    expect(result.total).toBe(1)
    expect(result.list[0]).toMatchObject({
      inviteePhoneMasked: '138****1111',
      status: 'active',
      node2Status: 'waiting',
    })
    expect(result.list[0]).not.toHaveProperty('phone')
    expect(result.list[0]).not.toHaveProperty('inviteeId')
  })
})

describe('管理端查看', () => {
  it('列表脱敏手机号且不返回手机号明文', async () => {
    referralMocks.listVerifications.mockResolvedValue({
      total: 1,
      list: [
        {
          id: 'v_1',
          userId: INVITEE_ID,
          phone: '13800001111',
          inviterPhone: '13900002222',
          status: 'pending',
        },
      ],
    })

    const result = await referralService.listVerifications({ page: 1, pageSize: 20 })

    expect(result.list[0]).not.toHaveProperty('phone')
    expect(result.list[0]).not.toHaveProperty('inviterPhone')
    expect(result.list[0].phoneMasked).toBe('138****1111')
    expect(result.list[0].inviterPhoneMasked).toBe('139****2222')
  })

  it('显式查看才解密身份信息', async () => {
    referralMocks.findVerificationById.mockResolvedValue({
      id: 'v_1',
      userId: INVITEE_ID,
      realNameEnc: encryptIdCard(VALID_ID_CARD),
      idCardEnc: encryptIdCard(VALID_ID_CARD),
    })

    const view = await referralService.revealVerification('v_1')

    expect(view).toMatchObject({ verificationId: 'v_1', idCard: VALID_ID_CARD })
  })
})

describe('管理端等级、参数与关系风控', () => {
  const LEVEL_ROW = {
    id: 'level_bronze',
    levelCode: 'bronze',
    levelName: '青铜',
    minInviteCount: 0,
    minOrderCount: 0,
    commissionRateBps: 300,
    prepayBonusPoints: 0,
    enabled: 1,
    sortOrder: 10,
    updatedAt: '2026-11-26 10:00:00',
  }

  const SETTINGS_ROW = {
    id: 1,
    node1RewardCents: 3000,
    node2RewardCents: 10000,
    node2OrderTarget: 3,
    node2WindowDays: 90,
    observationDays: 7,
    attributionWindowDays: 30,
    passRateRedlineBps: 1000,
    fraudMinOrderCount: 20,
    prepayCapPercent: 85,
    withdrawMinCents: 10000,
    withdrawBatchDays: '10,25',
    freezeEnabled: 1,
    updatedBy: 'admin',
    updatedAt: '2026-11-26 10:00:00',
  }

  it('等级更新前校验编码存在且不重复，并只写合法字段', async () => {
    referralMocks.listAllLevels.mockResolvedValue([LEVEL_ROW])

    await expect(
      referralService.updateAdminLevels([
        { ...LEVEL_ROW, levelCode: 'bronze' },
        { ...LEVEL_ROW, levelCode: 'bronze' },
      ])
    ).rejects.toThrow('等级编码重复')

    await expect(
      referralService.updateAdminLevels([{ ...LEVEL_ROW, levelCode: 'unknown' }])
    ).rejects.toThrow('不存在')

    expect(referralMocks.updateInviteLevelTx).not.toHaveBeenCalled()
  })

  it('等级更新写入合法配置并回读', async () => {
    referralMocks.listAllLevels.mockResolvedValue([LEVEL_ROW])
    referralMocks.updateInviteLevelTx.mockResolvedValue(1)

    const result = await referralService.updateAdminLevels([
      { ...LEVEL_ROW, commissionRateBps: 500, enabled: false },
    ])

    expect(referralMocks.updateInviteLevelTx).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({ levelCode: 'bronze', commissionRateBps: 500, enabled: false })
    )
    expect(result[0]).toMatchObject({ levelCode: 'bronze', commissionRateBps: 300, enabled: true })
  })

  it('全局参数按范围校验，批次日去重排序后落库', async () => {
    referralMocks.getReferralSettings
      .mockResolvedValueOnce(SETTINGS_ROW)
      .mockResolvedValue({ ...SETTINGS_ROW, prepayCapPercent: 80 })

    const result = await referralService.updateAdminSettings(
      { withdrawBatchDays: '25, 10,25', prepayCapPercent: 80 },
      'admin_1'
    )

    expect(referralMocks.updateReferralSettings).toHaveBeenCalledWith(
      expect.objectContaining({ withdrawBatchDays: '10,25', prepayCapPercent: 80 }),
      'admin_1'
    )
    expect(result).toMatchObject({ withdrawBatchDays: '10,25', prepayCapPercent: 80 })
  })

  it('非法批次日与超上限参数被拒绝且不落库', async () => {
    referralMocks.getReferralSettings.mockResolvedValue(SETTINGS_ROW)

    await expect(
      referralService.updateAdminSettings({ withdrawBatchDays: '10,32' }, 'admin_1')
    ).rejects.toThrow('1~31')
    await expect(
      referralService.updateAdminSettings({ prepayCapPercent: 90 }, 'admin_1')
    ).rejects.toThrow('0~85')

    expect(referralMocks.updateReferralSettings).not.toHaveBeenCalled()
  })

  it('管理端关系列表只下发掩码手机号', async () => {
    referralMocks.listAdminRelations.mockResolvedValue({
      total: 1,
      list: [
        {
          id: 'rel_1',
          inviterId: INVITER_ID,
          inviteeId: INVITEE_ID,
          inviterPhone: '13900002222',
          inviteePhone: '13800001111',
          status: 'active',
        },
      ],
    })

    const result = await referralService.listAdminRelations({ page: 1, pageSize: 20 })

    expect(result.list[0]).not.toHaveProperty('inviterPhone')
    expect(result.list[0]).not.toHaveProperty('inviteePhone')
    expect(result.list[0]).toMatchObject({
      inviterPhoneMasked: '139****2222',
      inviteePhoneMasked: '138****1111',
    })
  })

  it('仅生效中的关系可冻结，冻结原因必填', async () => {
    referralMocks.findRelationByIdForUpdateTx.mockResolvedValue({
      ...RELATION,
      status: 'pending_verify',
    })
    referralMocks.updateRelationStatusTx.mockResolvedValue(true)

    await expect(
      referralService.freezeRelation({ relationId: 'rel_1', reason: ' ', adminId: 'admin_1' })
    ).rejects.toThrow('请填写冻结原因')
    await expect(
      referralService.freezeRelation({ relationId: 'rel_1', reason: '异常刷单', adminId: 'admin_1' })
    ).rejects.toThrow('仅生效中的邀请关系可冻结')

    expect(referralMocks.updateRelationStatusTx).not.toHaveBeenCalled()
  })

  it('冻结与解冻按状态机流转', async () => {
    referralMocks.findRelationByIdForUpdateTx
      .mockResolvedValueOnce({ ...RELATION, status: 'active' })
      .mockResolvedValueOnce({ ...RELATION, status: 'frozen' })
    referralMocks.updateRelationStatusTx.mockResolvedValue(true)

    const frozen = await referralService.freezeRelation({
      relationId: 'rel_1',
      reason: '异常刷单',
      adminId: 'admin_1',
    })
    const unfrozen = await referralService.unfreezeRelation('rel_1')

    expect(frozen).toMatchObject({ status: 'frozen', reason: '异常刷单' })
    expect(unfrozen).toMatchObject({ status: 'active' })
    expect(referralMocks.updateRelationStatusTx).toHaveBeenNthCalledWith(1, conn, {
      id: 'rel_1',
      from: 'active',
      to: 'frozen',
      abnormalReason: '异常刷单',
    })
    expect(referralMocks.updateRelationStatusTx).toHaveBeenNthCalledWith(2, conn, {
      id: 'rel_1',
      from: 'frozen',
      to: 'active',
      abnormalReason: '',
    })
  })
})