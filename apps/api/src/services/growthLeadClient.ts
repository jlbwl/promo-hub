import { callGrowth } from '../internal/growthClient.js'

/**
 * promo → growth 线索内部接口（撤回/删除 + 跟进闭环）。
 *
 * 为什么由 promo 管理端发起：线索明细页在 promo 后台，管理员在这里收到"删除我的信息"
 * 的请求；promo 先调 growth 完成墓碑 + PII 清理，成功后再清自己的 lead_source，
 * 两侧任一失败都不做本地撤回（避免"一边清了一边没清"）。
 *
 * 跟进状态与跟进记录的事实源在 growth：promo 只转发，不落本地副本，
 * 避免出现"一边跟进中、一边已撤回"的双写分歧。
 */

export interface RevokeGrowthLeadInput {
  leadId: string
  phoneHash?: string
  operator: string
  reason: string
}

export interface RevokeGrowthLeadResult {
  leadId: string
  revoked: boolean
  alreadyRevoked: boolean
  piiCleared: boolean
  clearedFields: string[]
  auditId: string
  revokedAt: string
}

export function revokeLeadInGrowth(input: RevokeGrowthLeadInput): Promise<RevokeGrowthLeadResult> {
  return callGrowth<RevokeGrowthLeadResult>('POST', '/internal/v1/leads/revoke', {
    body: {
      leadId: input.leadId,
      phoneHash: input.phoneHash || undefined,
      source: 'promo_admin',
      operator: input.operator,
      reason: input.reason,
    },
  })
}

/** 跟进状态：0 待跟进 / 1 跟进中 / 2 已转化 / 3 已流失（与 growth 枚举一致） */
export interface GrowthLeadFollowState {
  leadId: string
  followStatus: number
  /** 北京时间墙钟 YYYY-MM-DD HH:mm:ss；从未跟进为空串 */
  lastFollowTime: string
  revoked: boolean
}

export interface GrowthLeadFollowLog {
  id: string
  leadId: string
  followType: string
  content: string
  nextFollowTime: string
  createdBy: string
  createdAt: string
}

export interface GrowthLeadFollowLogsResult extends GrowthLeadFollowState {
  logs: GrowthLeadFollowLog[]
}

export interface GrowthAddLeadFollowInput {
  leadId: string
  followType: string
  content: string
  nextFollowTime?: string
  operator: string
}

export interface GrowthAddLeadFollowResult extends GrowthLeadFollowState {
  log: GrowthLeadFollowLog
}

export interface GrowthLeadFollowIdsInput {
  from: string
  to: string
  followStatus: number
  channel?: string
  page: number
  pageSize: number
}

export interface GrowthLeadFollowIdsResult {
  items: Array<Pick<GrowthLeadFollowState, 'leadId' | 'followStatus' | 'lastFollowTime'>>
  total: number
}

function leadPath(leadId: string, action: string): string {
  return `/internal/v1/leads/${encodeURIComponent(leadId)}/${action}`
}

export function listLeadFollowLogs(leadId: string): Promise<GrowthLeadFollowLogsResult> {
  return callGrowth<GrowthLeadFollowLogsResult>('GET', leadPath(leadId, 'follow-logs'))
}

export function addLeadFollow(input: GrowthAddLeadFollowInput): Promise<GrowthAddLeadFollowResult> {
  return callGrowth<GrowthAddLeadFollowResult>('POST', leadPath(input.leadId, 'follow'), {
    body: {
      followType: input.followType,
      content: input.content,
      nextFollowTime: input.nextFollowTime || undefined,
      operator: input.operator,
    },
  })
}

export function updateLeadFollowStatus(
  leadId: string,
  followStatus: number
): Promise<GrowthLeadFollowState> {
  return callGrowth<GrowthLeadFollowState>('PUT', leadPath(leadId, 'status'), {
    body: { followStatus },
  })
}

/** 批量读取跟进状态（列表当前页回填；不返回手机号） */
export function listLeadFollowStates(leadIds: string[]): Promise<{ items: GrowthLeadFollowState[] }> {
  return callGrowth<{ items: GrowthLeadFollowState[] }>('POST', '/internal/v1/leads/follow-states', {
    body: { leadIds },
  })
}

/** 按跟进状态筛选线索 ID（列表筛选；保证总数与分页正确） */
export function listLeadFollowIds(
  input: GrowthLeadFollowIdsInput
): Promise<GrowthLeadFollowIdsResult> {
  return callGrowth<GrowthLeadFollowIdsResult>('GET', '/internal/v1/leads/follow-ids', {
    query: {
      from: input.from,
      to: input.to,
      followStatus: input.followStatus,
      channel: input.channel ?? '',
      page: input.page,
      pageSize: input.pageSize,
    },
  })
}
