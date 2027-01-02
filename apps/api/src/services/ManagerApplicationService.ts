import { randomUUID } from 'node:crypto'
import {
  PHONE_PATTERN,
  maskPhone,
  throwBadRequest,
  throwConflict,
  throwNotFound,
} from '@promo/shared'
import {
  countManagerApplications,
  countPendingManagerApplications,
  findLatestManagerApplicationByPhone,
  findManagerApplicationById,
  findPendingManagerApplicationByPhone,
  insertManager,
  insertManagerApplication,
  listManagerApplications,
  readManagerByPhone,
  readPublisherProfileByUserId,
  readUserByPhone,
  reviewManagerApplication,
  type ManagerApplicationRow,
  type ManagerApplicationStatus,
} from '../data/index.js'
import { withTransaction } from '../db.js'
import { validatePlainText } from '../utils/textInput.js'
import { ensureValidTeamName, withTeamNameReservation } from './TeamNameService.js'
import { activatePublisherProfileTx } from './PublisherAccountService.js'
import { publisherChannelNameOf } from './PublisherChannelService.js'
import logger from '../utils/logger.js'

/**
 * 渠道经理入驻审核。
 *
 * 口径（与既有能力对齐，不另起一套）：
 * - 申请人提交「营业执照 + 法人身份证头像页 + 法人实名手机号」；
 * - 审核通过后才创建 managers 账号（status=active、手机号唯一、绑定渠道名），
 *   之后走既有 /managers/sms/send + /managers/sms/login 短信验证码登录；
 * - 驳回或未审核时不存在可用账号，短信登录自然失败（既有的 active + 手机号查询口径）；
 * - 证照只落在私有目录，列表只出脱敏手机号与文件元信息。
 */

/** 证照类型：营业执照 / 法人身份证头像页 */
export type ManagerApplicationDocKind = 'license' | 'idcard'

/** 证照允许的图片类型（营业执照与身份证均为照片，不收 PDF/可执行文件） */
export const ALLOWED_MANAGER_APPLICATION_MIMES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

/** 单张证照大小上限（字节）：与上传路由的 multer 限制保持一致 */
export const MANAGER_APPLICATION_DOC_MAX_SIZE = 10 * 1024 * 1024

export interface UploadedApplicationDoc {
  storageKey: string
  fileName: string
  mime: string
  size: number
}

export interface ManagerApplicationSubmitInput {
  phone?: string
  teamName?: string
  /** 申请类型：缺省按渠道经理入驻处理 */
  accountType?: string
  license?: UploadedApplicationDoc
  idCard?: UploadedApplicationDoc
}

/** 管理端列表出参：不含手机号原值与证照存储路径 */
export interface ManagerApplicationView {
  id: string
  phoneMasked: string
  /** 申请类型：management 端据此区分「渠道入驻」与「团队放单开通」 */
  accountType: 'manager' | 'publisher'
  teamName: string
  status: ManagerApplicationStatus
  rejectReason: string
  /** 后台开通时填写的核验备注（入驻申请为空串） */
  reviewRemark: string
  handledBy: string
  handledAt: string | null
  managerId: string
  licenseFileName: string
  licenseSize: number
  idCardFileName: string
  idCardSize: number
  createdAt: string
  updatedAt: string
}

export interface ManagerApplicationReviewResult {
  application: ManagerApplicationView
  /** 审核通过时新建的渠道账号 */
  managerId: string
  /** 审核通过时实际使用的渠道名称 */
  teamName: string
}

export interface ManagerApplicationDocument {
  storageKey: string
  fileName: string
  mime: string
}

/** 公开进度查询出参：只回状态与脱敏手机号，不含证照等敏感信息 */
export interface ManagerApplicationProgressView {
  /** 是否查到入驻信息：历史由管理员直接创建的启用态渠道也算已通过 */
  found: boolean
  phoneMasked: string
  /** none 表示该手机号没有入驻申请记录 */
  status: ManagerApplicationStatus | 'none'
  teamName: string
  rejectReason: string
  createdAt: string
  handledAt: string | null
}

function isDuplicateKeyError(error: unknown): boolean {
  const e = error as { code?: string; errno?: number }
  return e?.code === 'ER_DUP_ENTRY' || e?.errno === 1062
}

/** 列表/详情统一出参：手机号脱敏，证照只出元信息 */
function toView(row: ManagerApplicationRow): ManagerApplicationView {
  return {
    id: row.id,
    phoneMasked: maskPhone(row.phone),
    accountType: row.accountType === 'publisher' ? 'publisher' : 'manager',
    teamName: row.teamName,
    status: row.status,
    rejectReason: row.rejectReason,
    reviewRemark: row.reviewRemark || '',
    handledBy: row.handledBy,
    handledAt: row.handledAt,
    managerId: row.managerId,
    licenseFileName: row.licenseFileName,
    licenseSize: Number(row.licenseSize) || 0,
    idCardFileName: row.idCardFileName,
    idCardSize: Number(row.idCardSize) || 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

const normalizePhone = (raw?: string): string => String(raw ?? '').trim()

function assertDoc(
  doc: UploadedApplicationDoc | undefined,
  label: string
): asserts doc is UploadedApplicationDoc {
  if (!doc?.storageKey) throwBadRequest(`请上传${label}`)
  if (!ALLOWED_MANAGER_APPLICATION_MIMES[doc.mime]) {
    throwBadRequest(`${label}仅支持 JPG/PNG/WEBP 格式图片`)
  }
  if (!Number.isFinite(doc.size) || doc.size <= 0) throwBadRequest(`${label}文件为空，请重新上传`)
  if (doc.size > MANAGER_APPLICATION_DOC_MAX_SIZE) {
    throwBadRequest(`${label}大小超过 10MB，请压缩后重试`)
  }
}

/** 审核通过时没有可用渠道名时的兜底名称：不含手机号等个人信息 */
function fallbackTeamName(applicationId: string): string {
  return `渠道入驻${applicationId.slice(-8)}`
}

export const managerApplicationService = {
  /** 公开提交入驻申请 */
  async submit(input: ManagerApplicationSubmitInput): Promise<{ id: string; status: ManagerApplicationStatus }> {
    const phone = normalizePhone(input.phone)
    if (!PHONE_PATTERN.test(phone)) throwBadRequest('请输入正确的法人实名手机号')

    const accountType: 'manager' | 'publisher' = input.accountType === 'publisher' ? 'publisher' : 'manager'

    assertDoc(input.license, '营业执照')
    assertDoc(input.idCard, '法人身份证头像页')

    const teamNameError = validatePlainText(input.teamName ?? '', {
      label: '渠道名称',
      maxLength: 200,
      allowEmpty: true,
    })
    if (teamNameError) throwBadRequest(teamNameError)

    // 团队放单必须能对应到一个用户端账号（publisher_profiles.userId 主键），否则审核通过时无主体可绑
    if (accountType === 'publisher') {
      const applicant = await readUserByPhone(phone)
      if (!applicant) {
        throwBadRequest('该手机号尚未注册用户端账号，请先用该手机号注册后再申请放单')
      }
    }

    // 已是渠道经理的手机号无需再走入驻审核，也避免审核通过时与唯一索引冲突
    const existingManager = await readManagerByPhone(phone)
    if (existingManager) throwConflict('该手机号已是渠道经理账号，无需重复申请')

    const pending = await findPendingManagerApplicationByPhone(phone)
    if (pending) throwConflict('该手机号已有待审核的入驻申请，请等待审核结果')

    try {
      const created = await insertManagerApplication({
        phone,
        accountType,
        licenseStorageKey: input.license.storageKey,
        licenseFileName: input.license.fileName,
        licenseMime: input.license.mime,
        licenseSize: input.license.size,
        idCardStorageKey: input.idCard.storageKey,
        idCardFileName: input.idCard.fileName,
        idCardMime: input.idCard.mime,
        idCardSize: input.idCard.size,
        // 团队放单团队名置空（Q7 已决策）
        teamName: accountType === 'publisher' ? '' : (input.teamName ?? '').trim(),
      })
      logger.info('[manager-application] 入驻申请已提交', {
        applicationId: created.id,
        phone: maskPhone(phone),
      })
      return { id: created.id, status: created.status }
    } catch (error) {
      // 并发重复提交：由 pendingPhone 唯一索引兜底
      if (isDuplicateKeyError(error)) {
        throwConflict('该手机号已有待审核的入驻申请，请等待审核结果')
      }
      throw error
    }
  },

  async list(params: {
    status?: string
    keyword?: string
    page?: number
    pageSize?: number
  }): Promise<{ list: ManagerApplicationView[]; total: number }> {
    const status = (['pending', 'approved', 'rejected'] as const).includes(
      params.status as ManagerApplicationStatus
    )
      ? (params.status as ManagerApplicationStatus)
      : 'all'
    const rows = await listManagerApplications({
      status,
      keyword: params.keyword?.trim() || undefined,
      page: params.page,
      pageSize: params.pageSize,
    })
    const total = await countManagerApplications({
      status,
      keyword: params.keyword?.trim() || undefined,
    })
    return { list: rows.map(toView), total }
  },

  async countPending(): Promise<number> {
    return countPendingManagerApplications()
  },

  /**
   * 公开入驻进度查询（按法人实名手机号）。
   *
   * 口径：最新一条申请记录决定进度；已有启用态渠道账号的手机号即使没有申请记录
   * （历史手工建号）也按「已通过」返回，避免老渠道查不到自己。
   * 出参只含脱敏手机号、状态、渠道名称、驳回原因与时间，证照信息一概不出。
   */
  async progress(rawPhone?: string): Promise<ManagerApplicationProgressView> {
    const phone = normalizePhone(rawPhone)
    if (!PHONE_PATTERN.test(phone)) throwBadRequest('请输入正确的法人实名手机号')

    const [latest, manager] = await Promise.all([
      findLatestManagerApplicationByPhone(phone),
      readManagerByPhone(phone),
    ])
    const phoneMasked = maskPhone(phone)

    if (manager && manager.status === 'active') {
      return {
        found: true,
        phoneMasked,
        status: 'approved',
        teamName: manager.teamName || latest?.teamName || '',
        rejectReason: '',
        createdAt: latest?.createdAt || '',
        handledAt: latest?.handledAt ?? null,
      }
    }

    if (!latest) {
      return {
        found: false,
        phoneMasked,
        status: 'none',
        teamName: '',
        rejectReason: '',
        createdAt: '',
        handledAt: null,
      }
    }

    return {
      found: true,
      phoneMasked,
      status: latest.status,
      teamName: latest.teamName,
      rejectReason: latest.rejectReason,
      createdAt: latest.createdAt,
      handledAt: latest.handledAt,
    }
  },

  /** 证照下载元信息：只接受本申请的两个证照文件，拒绝目录穿越 */
  async getDocument(
    applicationId: string,
    kind: ManagerApplicationDocKind
  ): Promise<ManagerApplicationDocument> {
    const application = await findManagerApplicationById(applicationId)
    if (!application) throwNotFound('入驻申请不存在')

    if (kind === 'license') {
      return {
        storageKey: application.licenseStorageKey,
        fileName: application.licenseFileName || '营业执照',
        mime: application.licenseMime,
      }
    }
    if (kind === 'idcard') {
      return {
        storageKey: application.idCardStorageKey,
        fileName: application.idCardFileName || '法人身份证头像页',
        mime: application.idCardMime,
      }
    }
    throwBadRequest('证照类型不正确')
  },

  /**
   * 审核：通过则创建启用态渠道账号并把申请标记为 approved；
   * 驳回必须填写原因，只保留申请记录，不创建账号。
   */
  async review(params: {
    id: string
    action: string
    rejectReason?: string
    teamName?: string
    handledBy: string
  }): Promise<ManagerApplicationReviewResult> {
    const { id, handledBy } = params
    const action = String(params.action || '').trim()
    const application = await findManagerApplicationById(id)
    if (!application) throwNotFound('入驻申请不存在')
    if (application.status !== 'pending') throwConflict('该申请已处理，请刷新后查看')

    if (action === 'reject') {
      const reasonError = validatePlainText(params.rejectReason ?? '', {
        label: '驳回原因',
        maxLength: 500,
      })
      if (reasonError) throwBadRequest(reasonError)

      const updated = await reviewManagerApplication(id, {
        status: 'rejected',
        rejectReason: String(params.rejectReason).trim(),
        handledBy,
      })
      if (!updated) throwConflict('该申请已处理，请刷新后查看')

      const latest = await findManagerApplicationById(id)
      if (!latest) throwNotFound('入驻申请不存在')
      return { application: toView(latest), managerId: '', teamName: '' }
    }

    if (action !== 'approve') throwBadRequest('审核动作不正确')

    // 团队放单开通：同一套材料与审核记录，通过后额外建 publisher_profiles（Q7/Q11）
    if (application.accountType === 'publisher') {
      return approvePublisherApplication(application, { handledBy })
    }

    // 手机号唯一性：沿用 managers.phone 唯一索引口径，先给出可读提示
    const existingManager = await readManagerByPhone(application.phone)
    if (existingManager) throwConflict('该手机号已是渠道经理账号，请核实后处理')

    const requestedTeamName = (params.teamName ?? '').trim() || application.teamName
    const teamName = requestedTeamName
      ? ensureValidTeamName(requestedTeamName)
      : fallbackTeamName(application.id)
    const managerId = `m_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 6)}`

    try {
      // 团队名占用与渠道账号落库同事务；申请状态更新也在同一事务内，
      // 保证「账号已建但申请仍 pending」的中间态不会出现。
      await withTeamNameReservation(teamName, 'manager', managerId, async (conn) => {
        await insertManager(
          {
            id: managerId,
            username: teamName,
            name: teamName,
            teamName,
            phone: application.phone,
            // 入驻账号只走短信验证码登录；密码留空，之后可由经理端短信改密自行设置
            password: '',
            role: 'manager',
            status: 'active',
          },
          conn
        )
        const updated = await reviewManagerApplication(
          id,
          { status: 'approved', handledBy, managerId },
          conn
        )
        if (!updated) throwConflict('该申请已处理，请刷新后查看')
      })
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throwConflict('该手机号已是渠道经理账号，请核实后处理')
      }
      throw error
    }

    const latest = await findManagerApplicationById(id)
    if (!latest) throwNotFound('入驻申请不存在')
    logger.info('[manager-application] 入驻申请审核通过', {
      applicationId: id,
      managerId,
      phone: maskPhone(application.phone),
    })
    return { application: toView(latest), managerId, teamName }
  },
}

/**
 * 团队放单开通（审核通过）。
 *
 * 与渠道经理入驻的差异只有三点：
 * 1. `managers.accountType = 'publisher'`（鉴权仍 role=manager，复用经理端页面）；
 * 2. `teamName` 置空（Q7 已决策，批次名回退 manager.name），不占用团队名注册表；
 * 3. 同一事务内写 `publisher_profiles`（userId 主键 + managerId 唯一）。
 */
async function approvePublisherApplication(
  application: ManagerApplicationRow,
  options: { handledBy: string }
): Promise<ManagerApplicationReviewResult> {
  const id = application.id
  const { handledBy } = options

  const applicant = await readUserByPhone(application.phone)
  if (!applicant) {
    throwBadRequest('该手机号尚未注册用户端账号，无法开通放单资格')
  }
  if (applicant.status !== 'active') {
    throwBadRequest('该手机号对应的用户账号已被停用，请先恢复用户状态后再审核')
  }
  const existingProfile = await readPublisherProfileByUserId(applicant.id)
  if (existingProfile) {
    throwConflict('该用户已开通放单资格，无需重复开通')
  }
  const existingManager = await readManagerByPhone(application.phone)
  if (existingManager) throwConflict('该手机号已有经理账号，请核实后处理')

  const managerId = `m_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 6)}`
  // 渠道展示名直接对应用户团队标识；teamName 字段仍按团队放单口径留空
  const managerName = publisherChannelNameOf(applicant.teamName, applicant.id)

  try {
    await withTransaction(async (conn) => {
      await insertManager(
        {
          id: managerId,
          username: managerName,
          name: managerName,
          teamName: '',
          phone: application.phone,
          password: '',
          role: 'manager',
          accountType: 'publisher',
          status: 'active',
        },
        conn
      )
      await activatePublisherProfileTx(conn, {
        userId: applicant.id,
        managerId,
        source: 'apply',
      })
      const updated = await reviewManagerApplication(
        id,
        { status: 'approved', handledBy, managerId },
        conn
      )
      if (!updated) throwConflict('该申请已处理，请刷新后查看')
    })
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throwConflict('该手机号或该用户已存在放单身份，请核实后处理')
    }
    throw error
  }

  const latest = await findManagerApplicationById(id)
  if (!latest) throwNotFound('入驻申请不存在')
  logger.info('[manager-application] 团队放单开通审核通过', {
    applicationId: id,
    managerId,
    phone: maskPhone(application.phone),
  })
  return { application: toView(latest), managerId, teamName: '' }
}

export type ManagerApplicationService = typeof managerApplicationService
