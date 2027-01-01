import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import jwt from 'jsonwebtoken'

/**
 * 团队放单白名单「入口矩阵」路由级回归（方案 §3.2 / 附录 A）。
 *
 * 这里不绕过鉴权链路：真实挂载路由与鉴权中间件，只把各 controller 换成桩。
 * 越权入口（AI 工作台、批量下架、线索/ROI、收藏等）逐条 403；
 * 手动审单与 AI 一键审单完整链路则向团队放单开放，同时验证普通经理不受影响。
 */

vi.mock('../../data/index.js', () => ({
  readUser: vi.fn(),
  readManager: vi.fn(),
  readAdminById: vi.fn(),
}))

vi.mock('../../services/cache/index.js', () => ({
  getCacheService: () => ({
    isRedisAvailable: () => false,
    get: async () => null,
    set: async () => undefined,
    delete: async () => undefined,
  }),
}))

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
    logRejection: vi.fn(),
  },
}))

vi.mock('../../middleware/rateLimit.js', () => {
  const passthrough = (_req: unknown, _res: unknown, next: () => void) => next()
  return {
    aiWorkbenchLimiter: passthrough,
    ocrLimiter: passthrough,
    orderCreateLimiter: passthrough,
  }
})

// controller 全部替换为桩：本测试只关心「路由是否挂了白名单中间件」
const stub = vi.hoisted(() => {
  const handler = (_req: unknown, res: { json: (body: unknown) => void }) =>
    res.json({ code: 200, message: 'stub', data: null })
  const build = (names: string[]) =>
    Object.fromEntries(names.map((name) => [name, handler])) as Record<string, unknown>
  return build
})

vi.mock('../../controllers/product.controller.js', () =>
  stub([
    'maskProductPriceForGuest',
    'hideChannelPriceForUser',
    'getProducts',
    'getPriceMeta',
    'getProductById',
    'createProduct',
    'updateProductById',
    'offlineAllProducts',
    'deleteProductById',
  ])
)
vi.mock('../../controllers/aiWorkbench.controller.js', () =>
  stub(['analyzeAiWorkbench', 'commitAiWorkbench'])
)
vi.mock('../../controllers/order.controller.js', () =>
  stub([
    'createOrder',
    'getOrders',
    'getMergedOrders',
    'getOrderUserOptions',
    'adminDeleteOrder',
    'deleteUserOrder',
    'submitMyOrders',
    'saveMyOrderRemark',
    'unsubmitMyOrders',
    'revokeMyOrders',
    'getMySubmissionSummary',
    'getMySubmissionCalendar',
    'getDeletedOrders',
    'restoreUserOrder',
    'purgeUserOrder',
    'submitFundAccount',
    'reviewOrder',
    'updateOrderTeamName',
  ])
)
vi.mock('../../controllers/cart.controller.js', () =>
  stub([
    'getCartItems',
    'getManagerCart',
    'addItemToCart',
    'removeItemFromCart',
    'removeItemsFromCart',
    'checkProductInCart',
  ])
)
vi.mock('../../controllers/leadSource.controller.js', () =>
  stub([
    'listLeadSourceHandler',
    'revealLeadPhoneHandler',
    'revokeLeadHandler',
    'listLeadFollowLogsHandler',
    'addLeadFollowHandler',
    'updateLeadFollowStatusHandler',
  ])
)
vi.mock('../../controllers/leadRoi.controller.js', () =>
  stub(['readLeadRoiScope', 'maskLeadId', 'getLeadRoiSummary', 'listLeadRoiLeads'])
)
vi.mock('../../controllers/commissionAudit.controller.js', () =>
  stub(['analyzeCommissionAudit', 'importCommissionAudit', 'commitCommissionAudit'])
)

import { readAdminById, readManager, readUser } from '../../data/index.js'
import productRoutes from '../product.routes.js'
import aiWorkbenchRoutes from '../aiWorkbench.routes.js'
import orderRoutes from '../order.routes.js'
import cartRoutes from '../cart.routes.js'
import leadSourceRoutes from '../leadSource.routes.js'
import leadRoiRoutes from '../leadRoi.routes.js'
import commissionAuditRoutes from '../commissionAudit.routes.js'

const JWT_SECRET = process.env.JWT_SECRET as string

function accessToken(
  id: string,
  accountType: 'manager' | 'publisher' | null,
  role: 'admin' | 'manager' = 'manager'
): string {
  return jwt.sign(
    {
      id,
      phone: '13800000000',
      role,
      ...(accountType ? { accountType } : {}),
      type: 'access',
    },
    JWT_SECRET,
    { expiresIn: '1h' }
  )
}

let server: http.Server
let baseUrl = ''

async function request(
  method: string,
  path: string,
  token: string
): Promise<{ status: number; body: { code?: number; message?: string } }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${baseUrl}${path}`,
      { method, headers: { authorization: `Bearer ${token}` } },
      (res) => {
        let raw = ''
        res.on('data', (chunk) => (raw += chunk))
        res.on('end', () => {
          resolve({ status: res.statusCode || 0, body: raw ? JSON.parse(raw) : {} })
        })
      }
    )
    req.on('error', reject)
    req.end()
  })
}

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use(productRoutes)
  app.use(aiWorkbenchRoutes)
  app.use(orderRoutes)
  app.use(cartRoutes)
  app.use(leadSourceRoutes)
  app.use(leadRoiRoutes)
  app.use(commissionAuditRoutes)
  server = http.createServer(app)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  )
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(readManager).mockResolvedValue({
    id: 'm_pub',
    phone: '13800000000',
    name: '团队放单',
    teamName: '',
    status: 'active',
    role: 'manager',
    accountType: 'publisher',
  } as never)
  vi.mocked(readUser).mockResolvedValue({
    id: 'u1',
    phone: '13800000000',
    nickname: '用户',
    status: 'active',
  } as never)
  vi.mocked(readAdminById).mockResolvedValue({
    id: 'a1',
    phone: '13900000000',
    name: '管理员',
    role: 'admin',
    status: 'active',
  } as never)
})

const REVIEW_ROUTES: Array<{ method: string; path: string; label: string }> = [
  { method: 'PUT', path: '/orders/o1/review', label: '手动订单审核' },
  { method: 'POST', path: '/commission-audit/analyze', label: 'AI 一键审单截图分析' },
  { method: 'POST', path: '/commission-audit/import', label: 'AI 一键审单导入' },
  { method: 'POST', path: '/commission-audit/commit', label: 'AI 一键审单提交' },
]

const GUARDED: Array<{ method: string; path: string; label: string }> = [
  { method: 'PUT', path: '/products/offline-all', label: '批量下架' },
  { method: 'POST', path: '/ai-workbench/analyze', label: 'AI 工作台分析' },
  { method: 'POST', path: '/ai-workbench/commit', label: 'AI 工作台批量建品' },
  { method: 'GET', path: '/manager/cart', label: '经理端收藏' },
  { method: 'GET', path: '/admin/leads', label: '线索列表' },
  { method: 'GET', path: '/admin/leads/l1/follow-logs', label: '线索跟进记录' },
  { method: 'POST', path: '/admin/leads/l1/follow', label: '线索跟进' },
  { method: 'PUT', path: '/admin/leads/l1/status', label: '线索状态' },
  { method: 'GET', path: '/admin/lead-roi/summary', label: '线索 ROI 汇总' },
  { method: 'GET', path: '/admin/lead-roi/leads', label: '线索 ROI 明细' },
]

describe('团队放单审单入口：手动审核与 AI 一键审单均放行', () => {
  it.each(REVIEW_ROUTES)('$label → 200', async ({ method, path }) => {
    const result = await request(method, path, accessToken('m_pub', 'publisher'))
    expect(result.status).toBe(200)
  })
})

describe('团队放单其余入口矩阵：全部 403', () => {
  it.each(GUARDED)('$label → 403', async ({ method, path }) => {
    const result = await request(method, path, accessToken('m_pub', 'publisher'))
    expect(result.status).toBe(403)
    expect(result.body.message).toBe('团队放单账号不支持该操作')
  })
})

describe('普通渠道经理：同一批入口不被白名单拦截', () => {
  it.each([...GUARDED, ...REVIEW_ROUTES])('$label → 非 403', async ({ method, path }) => {
    vi.mocked(readManager).mockResolvedValue({
      id: 'm1',
      phone: '13800000000',
      name: '经理A',
      teamName: '华东一区',
      status: 'active',
      role: 'manager',
      accountType: 'manager',
    } as never)
    const result = await request(method, path, accessToken('m1', 'manager'))
    expect(result.status).not.toBe(403)
  })
})
