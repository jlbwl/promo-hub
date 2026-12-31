import { randomBytes, randomUUID } from 'node:crypto'
import type { PoolConnection } from 'mysql2/promise'
import { throwBadRequest, throwConflict, throwNotFound } from '@promo/shared'
import {
  countManagerProducts,
  insertManager,
  insertManagerApplicationTx,
  insertPublisherProfile,
  queryOne,
  readManager,
  readManagerByPhone,
  readPublisherProfileByManagerId,
  readPublisherProfileByUserId,
  readPublisherQuota,
  readUser,
  reviewManagerApplication,
  updatePublisherProfileStatus,
} from '../data/index.js'
import { withTransaction } from '../db.js'
import { getCacheService } from './cache/index.js'

/**
 * 放单者账号（经理账号子类型）开通、停用与自助身份接口。
 *
 * 口径（见 docs/用户端我要放单_实现方案与分析.md §3.2 / §8 P1 / Q7 / Q11）：
 * - 开通复用既有入驻审核流：申请材料与 review 记录不变，审核通过时多建一条
 *   publisher_profiles（用户 ↔ 经理主体一对一）并把 managers.accountType 置为 publisher；
 * - 放单者 teamName 置空（Q7 已决策），批次名回退 manager.name；
 * - 停用 = 经理账号 inactive + 产品下架 + 档案 disabled，三者同一事务；
 * - 用户被停用时联动停用放单身份；用户恢复启用不自动恢复放单资格（需运营重新开通）。
 */

/** 工作台票据与「代维护票据」共用同一缓存前缀与换取接口，用 scope 区分来源 */
const WORKBENCH_TICKET_PREFIX = 'manager_impersonate:'
const WORKBENCH_TICKET_TTL = 60

export interface PublisherSelfStatus {
  /** none=未开通 / active=已开通 / disabled=已停用 */
  status: 'none' | 'active' | 'disabled'
  accountType: 'publisher'
  managerId: string
  /** 放单名额（固定 1，落库可扩展） */
  quota: number
  /** 已占额产品数（行存在即占额） */
  productCount: number
  product: { id: string; title: string; status: string } | null
  enabledAt: string | null
  disabledAt: string | null
}

/**
 * 开通放单身份（入驻审核通过时调用，必须在调用方事务内执行）。
 * 只写档案行：managers 行由调用方用同一 conn 先落库，保证「账号 + 档案」原子。
 */
export async function activatePublisherProfileTx(
  conn: PoolConnection,
  input: { userId: string; managerId: string; source?: string }
): Promise<void> {
  await insertPublisherProfile(
    { userId: input.userId, managerId: input.managerId, source: input.source || 'apply' },
    conn
  )
}

function isDuplicateKeyError(error: unknown): boolean {
  const e = error as { code?: string; errno?: number }
  return e?.code === 'ER_DUP_ENTRY' || e?.errno === 1062
}

export const publisherAccountService = {
  /** 放单者自助身份：状态 / 名额 / 产品数（产品列表按需带唯一一条） */
  async getSelf(userId: string): Promise<PublisherSelfStatus> {
    const profile = await readPublisherProfileByUserId(userId)
    if (!profile) {
      return {
        status: 'none',
        accountType: 'publisher',
        managerId: '',
        quota: 1,
        productCount: 0,
        product: null,
        enabledAt: null,
        disabledAt: null,
      }
    }

    const [manager, quota, productCount, product] = await Promise.all([
      readManager(profile.managerId),
      readPublisherQuota(profile.managerId),
      countManagerProducts(profile.managerId),
      queryOne<{ id: string; title: string; status: string }>(
        'SELECT id, title, status FROM products WHERE managerId = ? ORDER BY createdAt DESC LIMIT 1',
        [profile.managerId]
      ),
    ])

    const status: PublisherSelfStatus['status'] =
      profile.status === 'active' && manager?.status === 'active' ? 'active' : 'disabled'

    return {
      status,
      accountType: 'publisher',
      managerId: profile.managerId,
      quota,
      productCount,
      product: product ? { id: product.id, title: product.title, status: product.status } : null,
      enabledAt: profile.enabledAt,
      disabledAt: profile.disabledAt,
    }
  },

  /**
   * 签发一次性工作台票据（60 秒、换即删）。
   * 只允许由用户端本人接口签发，载荷含 userId + managerId，换取时二次校验归属。
   */
  async issueWorkbenchTicket(userId: string): Promise<{ ticket: string; expiresIn: number }> {
    const profile = await readPublisherProfileByUserId(userId)
    if (!profile || profile.status !== 'active') {
      throwBadRequest('放单资格未开通或已停用，暂无法进入放单工作台')
    }
    const manager = await readManager(profile.managerId)
    if (!manager || manager.status !== 'active' || manager.accountType !== 'publisher') {
      throwBadRequest('放单账号状态异常，请联系运营处理')
    }

    const ticket = randomBytes(24).toString('hex')
    await getCacheService().set(
      `${WORKBENCH_TICKET_PREFIX}${ticket}`,
      { managerId: profile.managerId, userId, scope: 'publisher' },
      WORKBENCH_TICKET_TTL
    )
    return { ticket, expiresIn: WORKBENCH_TICKET_TTL }
  },

  /**
   * 管理员对已有用户一键开通放单资格。
   *
   * 与入驻审核同一套留痕：同一事务内新建一条 `manager_applications`（accountType=publisher）
   * 并走 reviewManagerApplication 置为 approved（写 handledBy / handledAt / managerId）；
   * 后台开通走线下核验，证照字段留空，不伪造材料。
   * 只在用户账号存在且启用时可用；重复开通直接 409。
   */
  async openForUser(input: {
    userId: string
    handledBy: string
  }): Promise<{ userId: string; managerId: string; applicationId: string; phone: string }> {
    const user = await readUser(input.userId)
    if (!user) throwNotFound('用户账号不存在，无法开通放单资格')
    if (user.status !== 'active') throwBadRequest('该用户账号已被停用，请先恢复用户状态后再开通')

    const existingProfile = await readPublisherProfileByUserId(user.id)
    if (existingProfile) throwConflict('该用户已开通放单资格，无需重复开通')
    const existingManager = await readManagerByPhone(user.phone || '')
    if (existingManager) throwConflict('该手机号已有渠道经理账号，请核实后处理')

    const managerId = `m_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 6)}`
    // 不含手机号等个人信息；管理端与批次名都能识别这是放单者主体
    const managerName = `放单者${user.id.slice(-6)}`

    let applicationId = ''
    try {
      applicationId = await withTransaction(async (conn) => {
        await insertManager(
          {
            id: managerId,
            username: managerName,
            name: managerName,
            teamName: '',
            phone: user.phone || '',
            password: '',
            role: 'manager',
            accountType: 'publisher',
            status: 'active',
          },
          conn
        )
        await activatePublisherProfileTx(conn, {
          userId: user.id,
          managerId,
          source: 'manual',
        })
        const appId = await insertManagerApplicationTx(conn, {
          phone: user.phone || '',
          accountType: 'publisher',
          licenseStorageKey: '',
          licenseFileName: '',
          licenseMime: '',
          licenseSize: 0,
          idCardStorageKey: '',
          idCardFileName: '',
          idCardMime: '',
          idCardSize: 0,
          teamName: '',
        })
        const updated = await reviewManagerApplication(
          appId,
          { status: 'approved', handledBy: input.handledBy, managerId },
          conn
        )
        if (!updated) throwConflict('审核记录写入失败，请重试')
        return appId
      })
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throwConflict('该用户或该手机号已存在放单身份，请核实后处理')
      }
      throw error
    }

    return { userId: user.id, managerId, applicationId, phone: user.phone || '' }
  },

  /**
   * 管理员启停放单资格：停用联动下架已上架产品（同一事务）。
   * 停用后旧票据换取会被换取接口的二次校验拒绝。
   */
  async setStatusByManagerId(
    managerId: string,
    status: 'active' | 'disabled'
  ): Promise<{ managerId: string; status: 'active' | 'disabled' }> {
    const profile = await readPublisherProfileByManagerId(managerId)
    if (!profile) throwNotFound('该账号未开通放单资格')
    const manager = await readManager(managerId)
    if (!manager) throwNotFound('经理账号不存在')
    if (manager.accountType !== 'publisher') {
      throwConflict('该账号不是放单者账号，请在渠道经理管理中操作')
    }

    await withTransaction(async (conn) => {
      await conn.query('UPDATE managers SET status = ?, updatedAt = NOW() WHERE id = ?', [
        status === 'active' ? 'active' : 'inactive',
        managerId,
      ])
      if (status !== 'active') {
        await conn.query(
          "UPDATE products SET status = 'offline', updatedAt = NOW() WHERE managerId = ? AND status = 'published'",
          [managerId]
        )
      }
      await updatePublisherProfileStatus(managerId, status, conn)
    })

    return { managerId, status }
  },

  /**
   * 用户状态变更联动（Q11）：仅处理「停用」方向，恢复启用需运营重新开通放单资格。
   * 用户不存在放单档案时静默返回，不影响用户管理主流程。
   */
  async syncUserStatus(userId: string, userStatus: string): Promise<boolean> {
    if (userStatus === 'active') return false
    const profile = await readPublisherProfileByUserId(userId)
    if (!profile || profile.status !== 'active') return false

    await withTransaction(async (conn) => {
      await conn.query("UPDATE managers SET status = 'inactive', updatedAt = NOW() WHERE id = ?", [
        profile.managerId,
      ])
      await conn.query(
        "UPDATE products SET status = 'offline', updatedAt = NOW() WHERE managerId = ? AND status = 'published'",
        [profile.managerId]
      )
      await updatePublisherProfileStatus(profile.managerId, 'disabled', conn)
    })
    return true
  },
}

export type PublisherAccountService = typeof publisherAccountService
