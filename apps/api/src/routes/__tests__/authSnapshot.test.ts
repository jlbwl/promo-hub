import { describe, expect, it } from 'vitest'
import type { Router } from 'express'
import router from '../index.js'
import {
  attachUser,
  requireAdmin,
  requireAuth,
  requireFullManager,
  requireManager,
  requireUser,
} from '../../middleware/auth.js'

/**
 * 路由鉴权快照（D3）。
 *
 * 背景：`apps/api/src/routes/**` 不在覆盖率统计范围内，198 条路由的鉴权档位此前
 * 只能靠人工阅读 route 文件确认，漏挂一个 requireAdmin 不会有任何信号。
 * 这里遍历 Express 运行时路由表，把「哪条路由挂了哪个鉴权中间件」固化成断言：
 *
 * - 每个非公开路由必须挂至少一个鉴权中间件（requireAdmin / requireManager /
 *   requireAuth / requireUser / requireFullManager / attachUser）；
 * - 公开路由必须显式登记在白名单里，并写明为什么可以公开；
 * - 结算资金路由单独做「路由 → 档位」快照，权限档位被误改会直接失败。
 *
 * 判定依据是中间件函数的引用同一性（路由文件与这里 import 的是同一个模块实例），
 * 不依赖函数名，因此中间件内部改名不会造成假通过。
 */

interface RouteRecord {
  method: string
  path: string
  guards: string[]
}

const GUARD_LABELS = new Map<unknown, string>([
  [requireAdmin, 'requireAdmin'],
  [requireManager, 'requireManager'],
  [requireAuth, 'requireAuth'],
  [requireUser, 'requireUser'],
  [requireFullManager, 'requireFullManager'],
  [attachUser, 'attachUser'],
])

/** Express 内部结构的最小类型，避免在测试里扩散 any */
interface LayerLike {
  route?: {
    path: string
    methods: Record<string, boolean>
    stack: Array<{ handle: unknown }>
  }
  handle?: { stack?: LayerLike[] }
}

function collectRoutes(stack: LayerLike[]): RouteRecord[] {
  const routes: RouteRecord[] = []
  for (const layer of stack) {
    if (layer.route) {
      const guards = layer.route.stack
        .map((handlerLayer) => GUARD_LABELS.get(handlerLayer.handle))
        .filter((label): label is string => Boolean(label))
      for (const method of Object.keys(layer.route.methods)) {
        routes.push({ method: method.toUpperCase(), path: layer.route.path, guards })
      }
      continue
    }
    // 子路由（router.use(subRouter)）：继续下钻，不做前缀拼接——本项目全部挂在根路径
    if (layer.handle?.stack) routes.push(...collectRoutes(layer.handle.stack))
  }
  return routes
}

const routes = collectRoutes((router as Router).stack as unknown as LayerLike[])
const key = (route: RouteRecord): string => `${route.method} ${route.path}`

/**
 * 公开端点白名单：允许不挂鉴权中间件，但必须写明原因。
 * 任何新增公开端点都要在这里登记，否则「非公开路由必须挂鉴权」用例会失败。
 */
const PUBLIC_ROUTES: Record<string, string> = {
  'POST /auth/refresh': '用 refresh token 换新 access token，此时没有可用的 Bearer',
  'POST /auth/logout': '登出需要能在 access token 已过期时执行，做幂等清理',
  'POST /admin/login': '管理员密码登录入口',
  'POST /admin/sms/send': '管理员短信登录前置：发验证码',
  'POST /admin/sms/login': '管理员短信登录入口',
  'POST /managers/login': '渠道经理密码登录入口',
  'POST /managers/sms/send': '渠道经理短信登录前置：发验证码',
  'POST /managers/sms/login': '渠道经理短信登录入口',
  'POST /managers/password/set': '首次设置密码，凭短信验证码校验身份',
  'POST /managers/impersonate/exchange': '管理后台签发的一次性票据换登录态，票据不可猜测且一次性',
  'POST /users/register': '用户注册入口',
  'POST /users/login': '用户密码登录入口',
  'POST /users/sms/send': '用户短信登录前置：发验证码',
  'POST /users/sms/login': '用户短信登录入口',
  'POST /users/password/set': '用户首次设置密码，凭短信验证码校验身份',
  'POST /users/refresh': '用 refresh token 换新 access token',
  'GET /categories': '分类是下单与筛选的公共字典，只读',
  'POST /orders': '访客可凭分享链接（sharerId）下单，无归属依据时控制器返回 401',
  'GET /products': '商品目录公开只读，只返回已发布商品',
  'GET /products/:id': '商品详情公开只读，只返回已发布商品',
  'GET /share/product/:id': '分享落地页读取商品展示信息',
  'GET /promo-materials': '宣传资料公开列表，只返回已发布内容',
  'GET /promo-materials/:id': '宣传资料公开详情，只返回已发布内容',
  'GET /promo-banners': '宣传横幅公开列表，只返回已发布内容',
  'POST /feedback': '意见反馈允许未登录提交',
  'POST /manager-applications': '渠道经理入驻申请是公开表单',
  'GET /manager-applications/status': '申请进度凭手机号 + 短信验证码查询，无登录态',
}

/** 结算资金路由的鉴权档位快照：档位被改动（如误把 requireAdmin 换成 requireManager）必须显式改这里 */
const SETTLEMENT_GUARDS: Record<string, string> = {
  'GET /settlement/candidates': 'requireManager',
  'POST /settlement/batches': 'requireManager',
  'GET /settlement/batches': 'requireManager',
  'GET /settlement/batches/:id': 'requireManager',
  'GET /settlement/batches/:id/export': 'requireManager',
  'POST /settlement/batches/:id/vouchers': 'requireManager',
  'POST /settlement/batches/:id/cancel': 'requireManager',
  'PUT /settlement/batches/:id/funding': 'requireManager',
  'PUT /settlement/batches/:id/funding/confirm': 'requireAdmin',
  'GET /settlement/commission-batches': 'requireAdmin',
  'GET /settlement/commission-batches/items': 'requireAdmin',
  'GET /settlement/commission-batches/export': 'requireAdmin',
  'GET /settlement/items': 'requireManager',
  'GET /settlement/items/export': 'requireManager',
  'PUT /settlement/items/:id/pay': 'requireAdmin',
  'PUT /settlement/items/:id/confirm': 'requireAdmin',
  'GET /settlement/reconciliation': 'requireAdmin',
  'GET /settlement/ledger': 'requireAdmin',
  'GET /settlement/ledger/export': 'requireAdmin',
  'GET /settlement/vouchers/:id/download': 'requireManager',
  'GET /settlement/batches/:id/team-tail-preview': 'requireAdmin',
  'GET /settlement/batches/:id/team-tail-preview/export': 'requireAdmin',
  'GET /settlement/batches/:id/team-tail-settlements': 'requireAdmin',
  'GET /settlement/batches/:id/team-tail-settlements/export': 'requireAdmin',
  'GET /settlement/batches/:id/team-tail-settlements/backfill-preview': 'requireAdmin',
  'GET /settlement/batches/:id/team-tail-settlements/carryover-health': 'requireAdmin',
  'POST /settlement/batches/:id/team-tail-settlements': 'requireAdmin',
  'POST /settlement/batches/:id/team-tail-settlements/batch-confirm': 'requireAdmin',
  'POST /settlement/batches/:id/team-tail-settlements/batch-pay': 'requireAdmin',
  'GET /settlement/team-tail-settlements/:id': 'requireAdmin',
  'POST /settlement/team-tail-settlements/:id/recalculate': 'requireAdmin',
  'POST /settlement/team-tail-settlements/:id/confirm': 'requireAdmin',
  'POST /settlement/team-tail-settlements/:id/reopen': 'requireAdmin',
  'POST /settlement/team-tail-settlements/:id/pay': 'requireAdmin',
  'POST /settlement/team-tail-settlements/:id/adjust': 'requireAdmin',
  'POST /settlement/team-tail-settlements/:id/vouchers': 'requireAdmin',
  // 平台应收（经理 → 平台）与结算同属资金域，档位同样纳入快照
  'GET /settlement/receipts': 'requireManager',
  'GET /settlement/receipts/export': 'requireAdmin',
  'GET /settlement/receipts/vouchers/:id/download': 'requireManager',
  'GET /settlement/receipts/:id': 'requireManager',
  'POST /settlement/receipts': 'requireAdmin',
  'POST /settlement/receipts/:id/recalculate': 'requireAdmin',
  'POST /settlement/receipts/:id/vouchers': 'requireManager',
  'PUT /settlement/receipts/:id/amount': 'requireAdmin',
  'PUT /settlement/receipts/:id/pay': 'requireManager',
  'PUT /settlement/receipts/:id/confirm': 'requireAdmin',
}

describe('路由鉴权快照', () => {
  it('遍历到完整路由表，避免登记表失效造成空断言', () => {
    // 路由数量下限只是防「遍历逻辑被重构后什么都没扫到」的兜底，不是快照本身
    expect(routes.length).toBeGreaterThan(200)
    expect(new Set(routes.map(key)).size).toBe(routes.length)
  })

  it('每个非公开路由都挂了鉴权中间件', () => {
    const unprotected = routes
      .filter((route) => route.guards.length === 0)
      .map(key)
      .sort()

    expect(unprotected).toEqual(Object.keys(PUBLIC_ROUTES).sort())
  })

  it('公开端点白名单没有过期条目，且仍然确实不挂鉴权', () => {
    const guarded = new Map(routes.map((route) => [key(route), route.guards.join(',')]))

    for (const publicRoute of Object.keys(PUBLIC_ROUTES)) {
      expect(guarded.has(publicRoute), `白名单中的 ${publicRoute} 已不存在，请删除`).toBe(true)
      expect(guarded.get(publicRoute), `白名单中的 ${publicRoute} 已挂鉴权，请移出白名单`).toBe('')
    }
  })

  it('结算资金路由的鉴权档位与快照一致', () => {
    const actual = Object.fromEntries(
      routes
        .filter((route) => route.path.startsWith('/settlement/'))
        .map((route) => [key(route), route.guards.join(',')])
    )

    expect(actual).toEqual(SETTLEMENT_GUARDS)
  })

  it('鉴权档位分布与基线一致（新增受保护路由会改变分布）', () => {
    const distribution: Record<string, number> = {}
    for (const route of routes) {
      const label = route.guards.join('+') || '(none)'
      distribution[label] = (distribution[label] || 0) + 1
    }

    expect(distribution).toEqual({
      requireAdmin: 125,
      requireAuth: 41,
      requireManager: 29,
      requireFullManager: 10,
      // 我的排单队列 5 条（GET/POST/DELETE/PATCH done/PUT reorder）全部 requireUser
      requireUser: 7,
      '(none)': 27,
    })
  })
})
