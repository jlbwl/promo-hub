/**
 * PaymentCardService - 团队收款信息卡
 *
 * 口径：
 * - 一团队一张卡：customers.teamUserId 唯一（users.id），groupName 仍为对外团队名称；
 * - 新用户注册/短信建号时与用户写入同事务建卡，默认名冲突自动加后缀；
 * - 三字段：支付宝号码、支付宝收款码、微信收款码，至少保留一项；
 * - 阶段 2 只记录文件归属并返回现有 /uploads 地址；阶段 3 切换私有目录与签名 URL 时
 *   只需改 resolveQrUrl，卡片与文件表结构不用再动。
 */
import type { PoolConnection } from 'mysql2/promise'
import {
  AppError,
  ErrorCode,
  HttpStatus,
  getErrorMessage,
  throwBadRequest,
  throwConflict,
  throwNotFound,
} from '@promo/shared'
import {
  insertCustomer,
  insertPaymentQrFile,
  insertUser,
  isDuplicateKeyError,
  queryOne,
  readCustomerByGroupName,
  readCustomerByTeamUserId,
  readPaymentQrFile,
  readUser,
  softDeletePaymentQrFile,
  updateCustomer,
  withTransaction,
  type CustomerRecord,
  type PaymentQrType,
  type UserRow,
} from '../data/index.js'
import logger from '../utils/logger.js'
import { maskPhone } from '../utils/phone.js'
import { consumeSmsVerifyTicket } from '../utils/smsVerifyTicket.js'
import {
  TEAM_NAME_CARD_TAKEN_MESSAGE,
  TEAM_NAME_RACE_MESSAGE,
  assertTeamNameAvailable,
  normalizeTeamName,
  reserveTeamName,
  teamNameKeyOf,
  withTeamNameReservation,
} from './TeamNameService.js'

/** 默认团队名（手机号）后缀上限 */
export const DEFAULT_TEAM_NAME_MAX_SUFFIX = 20

/** 阶段 2 的公开取图前缀；阶段 3 改为签名地址 */
const QRCODE_URL_PREFIX = '/uploads/qrcodes'

const PHONE_PATTERN = /^1[3-9]\d{9}$/
const EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/

export const ALIPAY_ACCOUNT_INVALID_MESSAGE = '请输入正确的支付宝账号（手机号或邮箱）'
export const PAYMENT_CARD_EMPTY_MESSAGE = '请至少填写一项收款信息'
export const PAYMENT_VERIFY_REQUIRED_MESSAGE = '验证已失效，请重新验证后再提交'

export interface PaymentQrView {
  fileId: string
  url: string
}

export interface PaymentCardView {
  teamName: string
  contactName: string
  alipayAccount: string
  /** 其他收款方式信息（姓名/银行/卡号），与后台卡片「备注/卡号」同一字段 */
  cardNo: string
  /** 脱敏手机号，仅供用户端「验证提交」弹窗展示，不下发完整号码 */
  phoneMasked: string
  alipayQr: PaymentQrView | null
  wechatQr: PaymentQrView | null
}

/** 默认团队名候选：手机号、手机号-1 … 手机号-20 */
export function listDefaultTeamNameCandidates(phone: string): string[] {
  const base = normalizeTeamName(phone)
  const candidates = [base]
  for (let i = 1; i <= DEFAULT_TEAM_NAME_MAX_SUFFIX; i += 1) {
    candidates.push(`${base}-${i}`)
  }
  return candidates
}

/** 归一化后是否已被 users / managers / 收款卡占用（不查注册表，注册表由事务占用兜底） */
async function isTeamNameTakenLocally(name: string): Promise<boolean> {
  const key = teamNameKeyOf(name)
  if (!key) return true
  const userHit = await queryOne<{ id: string }>(
    'SELECT id FROM users WHERE LOWER(TRIM(teamName)) = ? LIMIT 1',
    [key]
  )
  if (userHit) return true
  const managerHit = await queryOne<{ id: string }>(
    'SELECT id FROM managers WHERE LOWER(TRIM(teamName)) = ? LIMIT 1',
    [key]
  )
  if (managerHit) return true
  const cardHit = await queryOne<{ id: string }>(
    'SELECT id FROM customers WHERE LOWER(TRIM(groupName)) = ? LIMIT 1',
    [key]
  )
  return !!cardHit
}

/** 手填名：跨表 + 注册表 + 历史卡片全部校验，冲突直接 409 */
export async function assertTeamNameFreeForCard(
  rawName: string,
  options: { conn?: PoolConnection; excludeOwnerId?: string } = {}
): Promise<string> {
  const name = await assertTeamNameAvailable(rawName, options)
  const key = teamNameKeyOf(name)
  const sql = 'SELECT id FROM customers WHERE LOWER(TRIM(groupName)) = ? LIMIT 1'
  let cardHit = false
  if (options.conn) {
    const [rows] = await options.conn.query(sql, [key])
    cardHit = (rows as Array<{ id: string }>).length > 0
  } else {
    cardHit = !!(await queryOne<{ id: string }>(sql, [key]))
  }
  if (cardHit) throwConflict(TEAM_NAME_CARD_TAKEN_MESSAGE)
  return name
}

/** 团队名称占用只在事务内发生，未拿到连接说明调用方破坏了前提 */
function requireConn(conn?: PoolConnection): PoolConnection {
  if (!conn) throw new Error('[PaymentCard] 团队名称占用未开启事务')
  return conn
}

function isConflictError(error: unknown): boolean {
  return error instanceof AppError && error.statusCode === 409
}

async function readCardByGroupNameKey(
  conn: PoolConnection,
  name: string
): Promise<CustomerRecord | null> {
  const [rows] = await conn.query(
    'SELECT * FROM customers WHERE LOWER(TRIM(groupName)) = ? LIMIT 1',
    [teamNameKeyOf(name)]
  )
  const row = (rows as CustomerRecord[])[0]
  return row || null
}

/**
 * 事务内建卡（幂等）：
 * - teamUserId 已有卡 → 直接返回；
 * - 同名历史卡未绑定 → 回填 teamUserId 绑定，不重复建卡；
 * - 同名卡已绑定其他团队 → 409；
 * - 唯一键冲突（并发重复提交）→ 绑定已有卡。
 */
export async function ensureTeamCard(
  conn: PoolConnection,
  input: { teamUserId: string; groupName: string; contactName: string }
): Promise<void> {
  const existingByTeam = await readCustomerByTeamUserId(input.teamUserId, conn)
  if (existingByTeam) return

  const existingByName = await readCardByGroupNameKey(conn, input.groupName)
  if (existingByName) {
    if (existingByName.teamUserId && existingByName.teamUserId !== input.teamUserId) {
      throwConflict(TEAM_NAME_CARD_TAKEN_MESSAGE)
    }
    await conn.query(
      'UPDATE customers SET teamUserId = ?, updatedAt = NOW() WHERE id = ? AND (teamUserId IS NULL OR teamUserId = ?)',
      [input.teamUserId, existingByName.id, input.teamUserId]
    )
    return
  }

  try {
    await insertCustomer(
      {
        groupName: input.groupName,
        contactName: input.contactName,
        payMethod: 'alipay',
        teamUserId: input.teamUserId,
        source: 'auto',
        createdBy: input.teamUserId,
      },
      conn
    )
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error
    const bound = await readCustomerByTeamUserId(input.teamUserId, conn)
    if (bound) return
    throwConflict(TEAM_NAME_CARD_TAKEN_MESSAGE)
  }
}

export interface CreateUserWithCardInput {
  user: UserRow
  /** 注册时手填的团队名称；为空则用手机号生成默认名 */
  rawTeamName?: string | null
  /** 用户与卡写入成功后的同事务钩子（邀请码/归因），抛错则整单回滚 */
  onCreated?: (conn: PoolConnection) => Promise<void>
}

/**
 * 创建用户并在同一事务内建卡。
 * - 手填名冲突：409，不建团队也不建卡；
 * - 未填名：手机号候选名自动加后缀，不打断注册；
 * - 数据库异常：整单回滚（withTransaction 保证），不出现「注册成功但无卡」。
 * @returns 最终落库的团队名称
 */
export async function createUserWithTeamCard(
  input: CreateUserWithCardInput
): Promise<string> {
  const { user } = input
  const phone = user.phone || ''
  const contactName = user.nickname || phone
  const create = async (teamName: string) => {
    await withTeamNameReservation(teamName, 'user', user.id, async (conn) => {
      const tx = requireConn(conn)
      // 默认名（手机号/后缀）也要写入 users.teamName，保证名称关联口径一致
      user.teamName = teamName
      await insertUser(user, tx)
      await ensureTeamCard(tx, {
        teamUserId: user.id,
        groupName: teamName,
        contactName,
      })
      await input.onCreated?.(tx)
    })
  }

  const provided = normalizeTeamName(input.rawTeamName)
  if (provided) {
    const teamName = await assertTeamNameFreeForCard(provided)
    await create(teamName)
    return teamName
  }

  if (!phone) throwBadRequest('手机号不能为空')
  for (const candidate of listDefaultTeamNameCandidates(phone)) {
    if (await isTeamNameTakenLocally(candidate)) continue
    try {
      await create(candidate)
      return candidate
    } catch (error) {
      // 并发下名称被抢占：换下一个后缀重试；其它异常（数据库/事务）直接整单回滚
      if (!isConflictError(error)) throw error
      logger.warn('[PaymentCard] 默认团队名被占用，尝试下一个后缀', {
        userId: user.id,
        candidate,
        error: getErrorMessage(error),
      })
    }
  }
  throwConflict(TEAM_NAME_RACE_MESSAGE)
}

/** 文件是否属于该卡：防止用户提交他人 fileId */
async function resolveQrView(
  card: CustomerRecord,
  fileId?: string | null
): Promise<PaymentQrView | null> {
  if (!fileId) return null
  const file = await readPaymentQrFile(fileId)
  if (!file || file.cardId !== card.id) return null
  return { fileId: file.id, url: `${QRCODE_URL_PREFIX}/${file.fileName}` }
}

/** 读取当前用户的卡（优先 teamUserId，兼容仅有名称的历史卡） */
export async function loadCardOfUser(userId: string): Promise<CustomerRecord> {
  const user = await readUser(userId)
  if (!user) throwNotFound('用户不存在')
  const card =
    (await readCustomerByTeamUserId(userId)) ||
    (user.teamName ? await readCustomerByGroupName(user.teamName) : null)
  if (!card) throwNotFound('团队收款信息尚未创建，请联系管理员')
  return card
}

export async function getPaymentCardOfUser(userId: string): Promise<PaymentCardView> {
  const user = await readUser(userId)
  if (!user) throwNotFound('用户不存在')
  const card = await loadCardOfUser(userId)
  return {
    teamName: user.teamName || card.groupName,
    contactName: card.contactName || '',
    alipayAccount: card.alipayAccount || '',
    cardNo: card.cardNo || '',
    phoneMasked: maskPhone(user.phone),
    alipayQr: await resolveQrView(card, card.alipayQrFileId),
    wechatQr: await resolveQrView(card, card.wechatQrFileId),
  }
}

const CONTACT_NAME_MAX_LENGTH = 200

/** 收款人名字复用 customers.contactName，空值允许（前端回退「未填写」） */
function normalizeContactName(raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string') throwBadRequest('收款人名字格式不正确')
  const value = raw.trim()
  if (value.length > CONTACT_NAME_MAX_LENGTH) {
    throwBadRequest(`收款人名字不能超过 ${CONTACT_NAME_MAX_LENGTH} 个字符`)
  }
  return value
}

const CARD_NO_MAX_LENGTH = 500

/** 备注/卡号：多行文本，允许留空，长度与 customers.cardNo 列保持一致 */
function normalizeCardNo(raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string') throwBadRequest('备注/卡号格式不正确')
  const value = raw.trim()
  if (value.length > CARD_NO_MAX_LENGTH) {
    throwBadRequest(`备注/卡号不能超过 ${CARD_NO_MAX_LENGTH} 个字符`)
  }
  return value
}

function normalizeAlipayAccount(raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string') throwBadRequest(ALIPAY_ACCOUNT_INVALID_MESSAGE)
  const value = raw.trim()
  if (!value) return ''
  if (value.length > 200) throwBadRequest(ALIPAY_ACCOUNT_INVALID_MESSAGE)
  if (!PHONE_PATTERN.test(value) && !EMAIL_PATTERN.test(value)) {
    throwBadRequest(ALIPAY_ACCOUNT_INVALID_MESSAGE)
  }
  return value
}

async function assertFileOwnedByCard(
  cardId: string,
  fileId: string,
  type: PaymentQrType
): Promise<void> {
  const file = await readPaymentQrFile(fileId)
  if (!file || file.cardId !== cardId || file.type !== type) {
    throwBadRequest('收款码无效，请重新上传')
  }
}

export interface UpdatePaymentCardInput {
  contactName?: unknown
  alipayAccount?: unknown
  cardNo?: unknown
  alipayQrFileId?: unknown
  wechatQrFileId?: unknown
  /** 短信验证通过后签发的一次性凭证，提交时消费 */
  verifyToken?: unknown
}

/** 保存卡片：号码格式校验 + 文件归属校验 + 三字段至少一项 */
export async function updatePaymentCardOfUser(
  userId: string,
  input: UpdatePaymentCardInput
): Promise<PaymentCardView> {
  const card = await loadCardOfUser(userId)

  const nextContactName =
    input.contactName === undefined
      ? card.contactName || ''
      : normalizeContactName(input.contactName)

  const nextAccount =
    input.alipayAccount === undefined
      ? card.alipayAccount || ''
      : normalizeAlipayAccount(input.alipayAccount)

  const nextCardNo =
    input.cardNo === undefined ? card.cardNo || '' : normalizeCardNo(input.cardNo)

  const nextAlipayQr =
    input.alipayQrFileId === undefined
      ? card.alipayQrFileId || ''
      : String(input.alipayQrFileId || '')
  const nextWechatQr =
    input.wechatQrFileId === undefined
      ? card.wechatQrFileId || ''
      : String(input.wechatQrFileId || '')

  if (nextAlipayQr) await assertFileOwnedByCard(card.id, nextAlipayQr, 'alipay')
  if (nextWechatQr) await assertFileOwnedByCard(card.id, nextWechatQr, 'wechat')

  if (!nextAccount && !nextAlipayQr && !nextWechatQr) {
    throwBadRequest(PAYMENT_CARD_EMPTY_MESSAGE)
  }

  // 所有字段校验通过后再消费一次性验证凭证：校验失败不浪费用户的验证码
  if (!(await consumeSmsVerifyTicket(input.verifyToken, userId))) {
    throw new AppError(
      PAYMENT_VERIFY_REQUIRED_MESSAGE,
      ErrorCode.FORBIDDEN,
      HttpStatus.FORBIDDEN
    )
  }

  const replaced: string[] = []
  if (card.alipayQrFileId && card.alipayQrFileId !== nextAlipayQr) replaced.push(card.alipayQrFileId)
  if (card.wechatQrFileId && card.wechatQrFileId !== nextWechatQr) replaced.push(card.wechatQrFileId)

  await withTransaction(async (conn) => {
    await updateCustomer(
      card.id,
      {
        contactName: nextContactName,
        alipayAccount: nextAccount,
        cardNo: nextCardNo,
        alipayQrFileId: nextAlipayQr,
        wechatQrFileId: nextWechatQr,
      },
      conn
    )
    for (const fileId of replaced) {
      await softDeletePaymentQrFile(fileId, conn)
    }
  })

  return getPaymentCardOfUser(userId)
}

export interface PaymentQrFileMeta {
  fileName: string
  mime: string
  size: number
}

/** 上传后立即挂载到卡片；旧码软删，保存时无需再次提交 */
export async function attachPaymentQrFile(
  userId: string,
  type: PaymentQrType,
  meta: PaymentQrFileMeta
): Promise<PaymentQrView> {
  const card = await loadCardOfUser(userId)
  const field = type === 'alipay' ? 'alipayQrFileId' : 'wechatQrFileId'
  const oldFileId = (type === 'alipay' ? card.alipayQrFileId : card.wechatQrFileId) || ''

  const fileId = await withTransaction(async (conn) => {
    const id = await insertPaymentQrFile(
      {
        cardId: card.id,
        type,
        fileName: meta.fileName,
        mime: meta.mime,
        size: meta.size,
        uploadedBy: userId,
      },
      conn
    )
    await updateCustomer(card.id, { [field]: id }, conn)
    if (oldFileId) await softDeletePaymentQrFile(oldFileId, conn)
    return id
  })

  return { fileId, url: `${QRCODE_URL_PREFIX}/${meta.fileName}` }
}

/** 删除单张收款码；删除后三字段不能全空 */
export async function removePaymentQrFile(
  userId: string,
  type: PaymentQrType
): Promise<PaymentCardView> {
  const card = await loadCardOfUser(userId)
  const field = type === 'alipay' ? 'alipayQrFileId' : 'wechatQrFileId'
  const current = (type === 'alipay' ? card.alipayQrFileId : card.wechatQrFileId) || ''
  if (!current) return getPaymentCardOfUser(userId)

  const nextAccount = card.alipayAccount || ''
  const nextAlipay = type === 'alipay' ? '' : card.alipayQrFileId || ''
  const nextWechat = type === 'wechat' ? '' : card.wechatQrFileId || ''
  if (!nextAccount && !nextAlipay && !nextWechat) {
    throwBadRequest('请至少保留一项收款信息')
  }

  await withTransaction(async (conn) => {
    await updateCustomer(card.id, { [field]: '' }, conn)
    await softDeletePaymentQrFile(current, conn)
  })
  return getPaymentCardOfUser(userId)
}

/** 仅用于补建脚本：为已有用户建卡（teamName 可同时回填），幂等可重跑 */
export async function createCardForExistingUser(
  userId: string,
  teamName: string,
  contactName: string
): Promise<void> {
  const name = await assertTeamNameFreeForCard(teamName, { excludeOwnerId: userId })
  await withTransaction(async (conn) => {
    await reserveTeamName(conn, name, 'user', userId)
    await conn.query('UPDATE users SET teamName = ?, updatedAt = NOW() WHERE id = ?', [name, userId])
    await ensureTeamCard(conn, {
      teamUserId: userId,
      groupName: name,
      contactName,
    })
  })
}
