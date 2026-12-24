/**
 * ProductTeamScopeService - 订单资源分配（产品可见团队）
 *
 * 口径：
 * - 默认「全部团队可见」，存量产品（teamScope 空/all）等价于全部团队；
 * - 「指定团队」时只有 product_team_scopes 中列出的团队可见；
 * - 团队标识沿用系统既有口径：团队 = users.teamName，比较键 = 归一化 + 小写
 *   （与 TeamNameService.teamNameKeyOf 完全一致），不引入新的团队主数据。
 *
 * 可见性过滤的下发位置见 ProductController（列表 / 详情）与 OrderService（下单），
 * 本服务只负责数据读取、入参校验与写入。
 */
import { getErrorMessage, throwBadRequest, type ProductTeamScopeMode } from '@promo/shared'
import {
  hasProductTeamScopeColumn,
  readDistinctUserTeamNames,
  readProductTeamScopes,
  readUser,
  replaceProductTeamScope,
  type ProductTeamScope,
  type ProductTeamScopeEntry,
} from '../data/index.js'
import { normalizeTeamName, teamNameKeyOf } from './TeamNameService.js'
import { CacheKeys, getCacheService } from './cache/index.js'
import logger from '../utils/logger.js'

/** 单个产品的可见团队上限：防止误操作把全量团队刷进关联表 */
export const TEAM_SCOPE_MAX_TEAMS = 500

const SCOPE_MODES: ProductTeamScopeMode[] = ['all', 'specified']

export interface ProductTeamScopeInput {
  mode?: unknown
  teamNames?: unknown
}

export interface NormalizedProductTeamScope {
  mode: ProductTeamScopeMode
  teams: ProductTeamScopeEntry[]
}

/** 模式校验：缺省视为 all（保持存量与「不传即全部可见」的口径） */
export function normalizeTeamScopeMode(raw: unknown): ProductTeamScopeMode {
  if (raw === undefined || raw === null || raw === '') return 'all'
  const mode = String(raw).trim().toLowerCase()
  if (!SCOPE_MODES.includes(mode as ProductTeamScopeMode)) {
    throwBadRequest('订单资源分配方式取值不正确')
  }
  return mode as ProductTeamScopeMode
}

/**
 * 入参归一化：
 * - 团队名按 TeamNameService 口径收敛空白，比较键小写；
 * - 按比较键去重（同名不同大小写视为同一团队）；
 * - 指定团队时不允许空集合，避免误操作把产品对所有团队隐藏。
 */
export function normalizeProductTeamScopeInput(
  input: ProductTeamScopeInput
): NormalizedProductTeamScope {
  const mode = normalizeTeamScopeMode(input.mode)
  if (mode === 'all') return { mode, teams: [] }

  if (!Array.isArray(input.teamNames)) {
    throwBadRequest('请选择可见团队')
  }

  const byKey = new Map<string, ProductTeamScopeEntry>()
  for (const raw of input.teamNames) {
    if (typeof raw !== 'string') throwBadRequest('团队名称格式不正确')
    const teamName = normalizeTeamName(raw)
    const teamKey = teamNameKeyOf(teamName)
    if (!teamKey) continue
    if (teamName.length > 200) throwBadRequest('团队名称不能超过 200 个字符')
    if (!byKey.has(teamKey)) byKey.set(teamKey, { teamKey, teamName })
  }

  if (byKey.size === 0) {
    throwBadRequest('请至少选择一个可见团队')
  }
  if (byKey.size > TEAM_SCOPE_MAX_TEAMS) {
    throwBadRequest(`可见团队最多 ${TEAM_SCOPE_MAX_TEAMS} 个`)
  }

  return { mode, teams: Array.from(byKey.values()) }
}

/**
 * 可见性判定（纯函数，便于单测）：
 * - all / 未知模式（含列未迁移）→ 全可见；
 * - specified → 必须命中团队比较键；无团队（访客 / 未设置团队的用户）不可见。
 */
export function isProductVisibleToTeam(params: {
  mode?: string | null
  teamKeys: Iterable<string>
  teamKey: string
}): boolean {
  const mode = String(params.mode || 'all').trim().toLowerCase()
  if (mode !== 'specified') return true
  if (!params.teamKey) return false
  for (const key of params.teamKeys) {
    if (key === params.teamKey) return true
  }
  return false
}

/** 是否为「需要按团队过滤」的读请求身份：仅普通用户与访客；管理员/经理不受限 */
export function shouldApplyTeamScope(role?: string | null): boolean {
  return !role || role === 'user'
}

export class ProductTeamScopeService {
  async getScope(productId: string): Promise<ProductTeamScope> {
    const scopes = await readProductTeamScopes([productId])
    return scopes.get(productId) || { mode: 'all', teams: [] }
  }

  /** 批量读取（后台列表展示用），返回以 productId 为键的普通对象 */
  async getScopes(productIds: string[]): Promise<Record<string, ProductTeamScope>> {
    const scopes = await readProductTeamScopes(productIds)
    const result: Record<string, ProductTeamScope> = {}
    scopes.forEach((scope, id) => {
      result[id] = scope
    })
    return result
  }

  /**
   * 迁移就绪校验：新结构未迁移时明确报错。
   * 审核通过场景在改动任何数据之前调用，避免「产品已上架、分配没落库」的半成品状态。
   */
  async ensureReady(): Promise<void> {
    if (!(await hasProductTeamScopeColumn())) {
      throwBadRequest('订单资源分配尚未启用（数据库迁移未执行），请先执行迁移后重试')
    }
  }

  /** 覆盖写入分配结果；mode=all 时清空指定团队明细 */
  async setScope(productId: string, input: ProductTeamScopeInput): Promise<NormalizedProductTeamScope> {
    const normalized = normalizeProductTeamScopeInput(input)
    await this.ensureReady()
    await replaceProductTeamScope(productId, normalized.mode, normalized.teams)
    await this.invalidateProductCache(productId)
    return normalized
  }

  /** 产品是否对该团队可见（详情 / 下单二次校验） */
  async isVisibleToTeam(productId: string, teamName?: string | null): Promise<boolean> {
    const scope = await this.getScope(productId)
    return isProductVisibleToTeam({
      mode: scope.mode,
      teamKeys: scope.teams.map((team) => team.teamKey),
      teamKey: teamNameKeyOf(teamName),
    })
  }

  /**
   * 批量筛出对该团队可见的产品ID（收藏列表等按产品集合过滤的场景）。
   * 与产品大厅同口径：默认全部团队可见，指定团队时只看命中集合的产品。
   */
  async visibleProductIds(
    productIds: string[],
    teamName?: string | null
  ): Promise<Set<string>> {
    const ids = Array.from(new Set(productIds.filter(Boolean)))
    const visible = new Set<string>()
    if (ids.length === 0) return visible

    const scopes = await readProductTeamScopes(ids)
    const teamKey = teamNameKeyOf(teamName)
    ids.forEach((id) => {
      const scope = scopes.get(id) || { mode: 'all' as const, teams: [] }
      const allowed = isProductVisibleToTeam({
        mode: scope.mode,
        teamKeys: scope.teams.map((team) => team.teamKey),
        teamKey,
      })
      if (allowed) visible.add(id)
    })
    return visible
  }

  /** 团队下拉选项：用户端团队名称去重 */
  async listTeamOptions(): Promise<string[]> {
    return readDistinctUserTeamNames()
  }

  /**
   * 解析当前请求身份所属团队名：
   * 优先用令牌里已带上的团队名（refresh 时回填），否则回查 users.teamName。
   * 查不到（访客 / 未设置团队 / 查询异常）返回空串 —— 按「不属于任何团队」处理，
   * 即只能看到全部团队可见的产品（fail-closed，不因依赖异常放大可见范围）。
   */
  async resolveActorTeamName(actor?: { id?: string; teamName?: string | null }): Promise<string> {
    const fromToken = normalizeTeamName(actor?.teamName)
    if (fromToken) return fromToken
    if (!actor?.id) return ''
    try {
      const user = await readUser(actor.id)
      return normalizeTeamName(user?.teamName)
    } catch (error) {
      logger.warn('[订单资源分配] 读取用户团队失败，按无团队处理', {
        userId: actor.id,
        error: getErrorMessage(error),
      })
      return ''
    }
  }

  /** 分配变更后精准失效产品缓存：详情缓存含 teamScope，列表缓存按团队范围返回 */
  private async invalidateProductCache(productId: string): Promise<void> {
    try {
      const cache = getCacheService()
      await cache.delete(CacheKeys.PRODUCT_DETAIL(productId))
      await cache.deletePattern('product:list:*')
    } catch (error) {
      logger.warn('[订单资源分配] 缓存清理失败', {
        productId,
        error: getErrorMessage(error),
      })
    }
  }
}

export const productTeamScopeService = new ProductTeamScopeService()
