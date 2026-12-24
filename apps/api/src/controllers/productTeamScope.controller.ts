import type { Request, Response } from 'express'
import { ErrorCode, throwBadRequest, throwNotFound } from '@promo/shared'
import { queryOne } from '../data/index.js'
import { productTeamScopeService } from '../services/ProductTeamScopeService.js'
import { formatTeamScopeLabel } from '../utils/teamScopeLabel.js'
import { buildAuditDetail } from '../utils/auditDetail.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { sendSuccess } from '../utils/response.js'

/**
 * 订单资源分配（产品可见团队）管理端接口。
 *
 * 入口：
 * - 上架审核弹窗：审核通过时随 review 请求一起写入（见 productListingRequest.controller）；
 * - 已上架产品调整：本文件的 PUT 接口，单独变更分配并落操作日志。
 */

interface ProductRowForScope {
  id: string
  title: string
}

/** 读取 body 中的分配入参；两个字段都没传时返回 undefined（表示「不修改」） */
function readTeamScopeInput(body: unknown): { mode: unknown; teamNames: unknown } | undefined {
  const payload = (body || {}) as { teamScope?: unknown; teamNames?: unknown }
  if (payload.teamScope === undefined && payload.teamNames === undefined) return undefined
  return { mode: payload.teamScope, teamNames: payload.teamNames }
}

/** GET /admin/team-options：团队下拉选项（用户端团队名称去重） */
export async function adminListTeamOptions(_req: Request, res: Response): Promise<void> {
  const teams = await productTeamScopeService.listTeamOptions()
  sendSuccess(res, { teams })
}

/** GET /admin/product-team-scopes?ids=a,b：批量读取产品当前分配（后台列表回显） */
export async function adminGetProductTeamScopes(req: Request, res: Response): Promise<void> {
  const raw = typeof req.query.ids === 'string' ? req.query.ids : ''
  const ids = Array.from(
    new Set(
      raw
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    )
  ).slice(0, 100)
  if (ids.length === 0) {
    throwBadRequest('请提供产品ID')
  }

  const scopes = await productTeamScopeService.getScopes(ids)
  const result: Record<string, { mode: string; teamNames: string[] }> = {}
  for (const id of ids) {
    const scope = scopes[id] || { mode: 'all' as const, teams: [] }
    result[id] = {
      mode: scope.mode,
      teamNames: scope.teams.map((team) => team.teamName),
    }
  }
  sendSuccess(res, { scopes: result })
}

/** PUT /admin/products/:id/team-scope：已上架产品调整可见团队 */
export async function adminUpdateProductTeamScope(req: Request, res: Response): Promise<void> {
  const productId = req.params.id as string
  const input = readTeamScopeInput(req.body)
  if (!input) {
    throwBadRequest('请提交订单资源分配')
  }

  const product = await queryOne<ProductRowForScope>(
    'SELECT id, title FROM products WHERE id = ?',
    [productId]
  )
  if (!product) {
    throwNotFound('商品不存在', ErrorCode.PRODUCT_NOT_FOUND)
  }

  // 变更前后都取一次，日志里能看出「全部团队 → 指定团队：A、B」的差异
  const before = await productTeamScopeService.getScope(productId)
  const saved = await productTeamScopeService.setScope(productId, input)

  const beforeLabel = formatTeamScopeLabel({
    mode: before.mode,
    teamNames: before.teams.map((team) => team.teamName),
  })
  const afterLabel = formatTeamScopeLabel({
    mode: saved.mode,
    teamNames: saved.teams.map((team) => team.teamName),
  })

  await logAdminOperation(req, {
    operationType: 'update',
    targetType: 'product',
    targetId: productId,
    targetName: product.title || productId,
    detail: buildAuditDetail({
      summary: `调整产品「${product.title || productId}」订单资源分配`,
      changes: [{ field: 'teamScope', label: '订单资源分配', from: beforeLabel, to: afterLabel }],
    }),
  })

  sendSuccess(
    res,
    { mode: saved.mode, teamNames: saved.teams.map((team) => team.teamName) },
    '订单资源分配已更新'
  )
}
