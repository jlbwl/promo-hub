import { randomBytes } from 'node:crypto'
import type { PoolConnection } from 'mysql2/promise'
import { throwBadRequest, throwConflict, throwNotFound } from '@promo/shared'
import {
  countManagerProducts,
  insertPublisherProfile,
  queryOne,
  readManager,
  readPublisherProfileByManagerId,
  readPublisherProfileByUserId,
  readPublisherQuota,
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
