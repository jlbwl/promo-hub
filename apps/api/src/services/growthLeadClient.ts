import { callGrowth } from '../internal/growthClient.js'

/**
 * promo → growth 线索内部接口（撤回/删除）。
 *
 * 为什么由 promo 管理端发起：线索明细页在 promo 后台，管理员在这里收到"删除我的信息"
 * 的请求；promo 先调 growth 完成墓碑 + PII 清理，成功后再清自己的 lead_source，
 * 两侧任一失败都不做本地撤回（避免"一边清了一边没清"）。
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
