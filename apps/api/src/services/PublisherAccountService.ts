import { randomBytes, randomUUID } from 'node:crypto'
import type { PoolConnection } from 'mysql2/promise'
import { maskPhone, throwBadRequest, throwConflict, throwNotFound } from '@promo/shared'
import {
  countManagerProducts,
  countPublisherProfilesForAdmin,
  insertManager,
  insertManagerApplicationTx,
  insertPublisherProfile,
  listPublisherProductsByManagerIds,
  listPublisherProfilesForAdmin,
  queryOne,
  readManager,
  readManagerAccountType,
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
import { publisherChannelNameOf } from './PublisherChannelService.js'

/**
 * 团队放单账号（经理账号子类型）开通、停用与自助身份接口。
 *
 * 口径（见 docs/用户端我要放单_实现方案与分析.md §3.2 / §8 P1 / Q7 / Q11）：
 * - 开通复用既有入驻审核流：申请材料与 review 记录不变，审核通过时多建一条
 *   publisher_profiles（用户 ↔ 经理主体一对一）并把 managers.accountType 置为 publisher；
 * - 团队放单 teamName 置空（Q7 已决策），批次名回退 manager.name；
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

/** 管理端「团队放单管理」列表项：手机号已脱敏，带走名下产品及状态 */
export interface PublisherAdminListItem {
  managerId: string
  userId: string
  phoneMasked: string
  /** 用户端团队名，便于人工核对是哪一个用户 */
  userName: string
  /** apply=入驻申请 / manual=后台开通 */
  source: string
  openedAt: string
  enabledAt: string | null
  status: 'active' | 'disabled'
  products: Array<{ id: string; title: string; status: string }>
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
  /**
   * 经理端自助查询放单名额（产品管理「新建产品」按钮禁用口径）。
   *
   * 名额与已占额都以服务端落库数据为准，前端不硬编码；
   * 普通渠道经理不受名额限制，返回 canCreate=true。
   */
  async getManagerQuota(managerId: string): Promise<{
    accountType: 'manager' | 'publisher'
    quota: number
    productCount: number
    remaining: number
    canCreate: boolean
  }> {
    if (!managerId) throwBadRequest('缺少经理身份，请重新登录')
    const accountType = await readManagerAccountType(managerId)
    const productCount = await countManagerProducts(managerId)

    if (accountType !== 'publisher') {
      return { accountType, quota: 0, productCount, remaining: 0, canCreate: true }
    }

    const quota = await readPublisherQuota(managerId)
    return {
      accountType,
      quota,
      productCount,
      remaining: Math.max(quota - productCount, 0),
      canCreate: productCount < quota,
    }
  },

  /** 团队放单自助身份：状态 / 名额 / 产品数（产品列表按需带唯一一条） */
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
   * 管理端团队放单列表：档案为主表，手机号脱敏，按开通时间倒序分页。
   *
   * 状态口径与 getSelf 一致：档案 active 且 managers active 才算「已开通」，
   * 任一侧停用（含用户停用联动）都按「已停用」展示，避免运营误判入口可用性。
   */
  async listPublishers(params: { page?: number; pageSize?: number } = {}): Promise<{
    list: PublisherAdminListItem[]
    total: number
  }> {
    const page = Math.max(1, Math.floor(Number(params.page) || 1))
    const pageSize = Math.min(100, Math.max(1, Math.floor(Number(params.pageSize) || 20)))

    const [rows, total] = await Promise.all([
      listPublisherProfilesForAdmin({ limit: pageSize, offset: (page - 1) * pageSize }),
      countPublisherProfilesForAdmin(),
    ])
    const products = await listPublisherProductsByManagerIds(rows.map((row) => row.managerId))

    const productsByManager = new Map<string, PublisherAdminListItem['products']>()
    for (const product of products) {
      const bucket = productsByManager.get(product.managerId) || []
      bucket.push({ id: product.id, title: product.title, status: product.status })
      productsByManager.set(product.managerId, bucket)
    }

    return {
      total,
      list: rows.map((row) => ({
        managerId: row.managerId,
        userId: row.userId,
        phoneMasked: maskPhone(row.phone || ''),
        userName: row.userTeamName || row.managerName || '',
        source: row.source === 'apply' ? 'apply' : 'manual',
        openedAt: row.openedAt || '',
        enabledAt: row.enabledAt,
        status:
          row.profileStatus === 'active' && row.managerStatus === 'active' ? 'active' : 'disabled',
        products: productsByManager.get(row.managerId) || [],
      })),
    }
  },

  /**
   * 管理员对已有用户一键开通放单资格。
   *
   * 与入驻审核同一套留痕：同一事务内新建一条 `manager_applications`（accountType=publisher）
   * 并走 reviewManagerApplication 置为 approved（写 handledBy / handledAt / managerId）；
   * 后台开通走线下核验，不伪造证照材料，但必须落一条「核验备注」（必填，最长 200 字）。
   * 只在用户账号存在且启用时可用；重复开通直接 409。
   */
  async openForUser(input: {
    userId: string
    remark: string
    handledBy: string
  }): Promise<{ userId: string; managerId: string; applicationId: string; phone: string }> {
    const remark = String(input.remark ?? '').trim()
    if (!remark) throwBadRequest('请填写核验备注')
    if (remark.length > 200) throwBadRequest('核验备注不能超过 200 个字符')

    const user = await readUser(input.userId)
    if (!user) throwNotFound('用户账号不存在，无法开通放单资格')
    if (user.status !== 'active') throwBadRequest('该用户账号已被停用，请先恢复用户状态后再开通')

    const existingProfile = await readPublisherProfileByUserId(user.id)
    if (existingProfile) throwConflict('该用户已开通放单资格，无需重复开通')
    const existingManager = await readManagerByPhone(user.phone || '')
    if (existingManager) throwConflict('该手机号已有渠道经理账号，请核实后处理')

    const managerId = `m_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 6)}`
    // 渠道展示名直接对应用户团队标识；teamName 字段仍按团队放单口径留空
    const managerName = publisherChannelNameOf(user.teamName, user.id)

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
          {
            status: 'approved',
            reviewRemark: remark,
            handledBy: input.handledBy,
            managerId,
          },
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
      throwConflict('该账号不是团队放单账号，请在渠道经理管理中操作')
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
