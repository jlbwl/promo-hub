/**
 * 一期线下结算前端实测的 API Mock
 *
 * 为什么用 Mock：本地 MySQL 与 API 服务未启动（apps/api/.env 指向 3307，3306 上是另一套库），
 * 用 Playwright 路由拦截 /api/** 可以在真实浏览器 + 真实 Vite 构建产物下覆盖主流程与 409 分支，
 * 不依赖后端与种子数据，也不会产生任何真实资金数据。
 */
import type { Page } from '@playwright/test'

export type MockState = {
  managers: Record<string, unknown>[]
  candidates: Record<string, unknown>[]
  batches: Record<string, unknown>[]
  details: Record<string, Record<string, unknown>>
  createMode: 'ok' | 'conflict' | 'fail500'
  payMode: 'ok' | 'overpay'
  createKeys: string[]
  calls: { method: string; path: string; body: Record<string, unknown> }[]
}

const now = '2026-11-15 10:00:00'

export const makeItem = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'i-1',
  batchId: 'b-1',
  orderId: 'o-1',
  userId: 'u-1',
  payeeNameSnapshot: '李推广',
  payeePhoneSnapshot: '13900001111',
  payeeAccountSnapshot: 'alipay: lisi@example.com',
  productNameSnapshot: '抖音本地生活推广',
  grossAmountCents: 20000,
  feeCents: 0,
  payableAmountCents: 10000,
  paidAmountCents: 0,
  status: 'pending',
  paymentMethod: '',
  payoutVoucherNo: '',
  paidAt: null,
  confirmedAt: null,
  active: true,
  ...overrides,
})

export const makeBatch = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'b-1',
  batchNo: 'JS20261115001',
  managerId: 'm-1',
  managerNameSnapshot: '张经理',
  status: 'pending_funding',
  // 新模型默认是「经理 → 平台交款」批次；需要平台给推广者逐单打款的历史批次要显式覆盖
  settleMode: 'manager_only',
  createdBy: 'm-1',
  // 经理端撤销入口开关：服务层按「本人创建 + 未登记付款 + 无已打款明细」计算
  canCancel: false,
  totalPayableCents: 20000,
  itemCount: 2,
  paidItemCount: 0,
  confirmedItemCount: 0,
  fundingAmountCents: null,
  fundingAccount: '',
  fundingVoucherNo: '',
  fundingRegisteredAt: null,
  fundingConfirmedAt: null,
  fundingReviewRemark: '',
  cancelReason: '',
  createdAt: now,
  completedAt: null,
  ...overrides,
})

export const makeCandidate = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'o-1',
  userId: 'u-1',
  managerId: 'm-1',
  productName: '抖音本地生活推广',
  optionLabel: '标准版',
  productPrice: 100,
  // 经理端应付金额（分）：后端按渠道价计算、驳回单为 0；勾选合计用的就是它
  payableAmountCents: 10000,
  userName: '李推广',
  userPhone: '13900001111',
  teamName: '一队',
  fundAccount: 'alipay: lisi@example.com',
  status: 'approved',
  payoutBatchId: null,
  reviewedAt: now,
  createdAt: now,
  commissionId: 'c-1',
  commissionAmount: 100,
  commissionStatus: 'pending',
  ...overrides,
})

export const makeVoucher = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'v-1',
  scope: 'batch_funding',
  batchId: 'b-1',
  itemId: '',
  fileName: 'bank-transfer.png',
  mime: 'image/png',
  size: 2048,
  uploadedAt: now,
  reviewStatus: 'pending',
  fileUrl: '/api/settlement/vouchers/v-1/download',
  ...overrides,
})

export function createState(overrides: Partial<MockState> = {}): MockState {
  const state: MockState = {
    managers: [{ id: 'm-1', name: '张经理', teamName: '一队' }],
    candidates: [
      makeCandidate(),
      makeCandidate({ id: 'o-2', productName: '美团到店推广', productPrice: 88.5, payableAmountCents: 8850 }),
    ],
    batches: [],
    details: {},
    createMode: 'ok',
    payMode: 'ok',
    createKeys: [],
    calls: [],
    ...overrides,
  }
  return state
}

/** 把某个明细/批次变化同步回列表，列表页刷新后可见 */
function syncBatch(state: MockState, batch: Record<string, unknown>) {
  const index = state.batches.findIndex((item) => item.id === batch.id)
  if (index >= 0) state.batches[index] = batch
  else state.batches.unshift(batch)
}

function summaryOf(items: Record<string, unknown>[], batch: Record<string, unknown>) {
  const paid = items.filter((item) => ['paid', 'confirmed'].includes(String(item.status))).length
  const confirmed = items.filter((item) => item.status === 'confirmed').length
  batch.paidItemCount = paid
  batch.confirmedItemCount = confirmed
  return batch
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

export async function installSettlementMocks(page: Page, state: MockState): Promise<void> {
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api/, '')
    const method = request.method()
    let body: Record<string, unknown> = {}
    const raw = request.postData()
    if (raw && !String(request.headers()['content-type'] || '').includes('multipart')) {
      try {
        body = JSON.parse(raw)
      } catch {
        body = {}
      }
    }
    state.calls.push({ method, path: `${path}${url.search}`, body })

    const ok = (data: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ code: 0, message: 'ok', data }),
      })
    const fail = (status: number, message: string, reason: string) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify({ code: status, message, data: { reason } }),
      })

    // ===== 通用 =====
    if (method === 'GET' && path === '/managers') return ok(state.managers)
    if (method === 'GET' && /^\/managers\/[^/]+$/.test(path)) return ok(state.managers[0])
    if (method === 'GET' && path === '/settlement/reconciliation') {
      return ok({
        summary: {
          batchCount: 1,
          itemCount: 2,
          totalPayableCents: 20000,
          fundingConfirmedCents: 20000,
          paidCents: 10000,
          confirmedCents: 10000,
          failedCount: 0,
          canceledCount: 0,
        },
        byManager: [
          {
            managerId: 'm-1',
            managerNameSnapshot: '张经理',
            batchCount: 1,
            itemCount: 2,
            totalPayableCents: 20000,
            fundingConfirmedCents: 20000,
            paidCents: 10000,
            confirmedCents: 10000,
          },
        ],
      })
    }

    // ===== 待结算订单 =====
    if (method === 'GET' && path === '/settlement/candidates') {
      return ok({ list: state.candidates, total: state.candidates.length })
    }

    // ===== 创建批次 =====
    if (method === 'POST' && path === '/settlement/batches') {
      state.createKeys.push(String(request.headers()['idempotency-key'] || ''))
      if (state.createMode === 'conflict') {
        return fail(409, '存在已加入其他批次的订单', 'ORDER_ALREADY_IN_BATCH')
      }
      if (state.createMode === 'fail500') {
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ code: 500, message: '服务器开小差，请稍后重试', data: null }),
        })
      }
      const orderIds = Array.isArray(body.orderIds) ? (body.orderIds as string[]) : []
      const items = orderIds.map((orderId, index) =>
        makeItem({ id: `i-${index + 1}`, orderId, payableAmountCents: index === 0 ? 10000 : 10000 })
      )
      const batch = makeBatch({
        id: 'b-created',
        batchNo: 'JS20261115002',
        itemCount: items.length,
        totalPayableCents: items.reduce((sum, item) => sum + Number(item.payableAmountCents), 0),
        status: 'pending_funding',
      })
      state.details[String(batch.id)] = { batch, items, vouchers: [] }
      syncBatch(state, batch)
      return ok({ batch, items, vouchers: [] })
    }

    // ===== 批次列表/详情 =====
    if (method === 'GET' && path === '/settlement/batches') {
      return ok({ list: state.batches, total: state.batches.length, page: 1, pageSize: 20 })
    }
    const batchMatch = path.match(/^\/settlement\/batches\/([^/]+)$/)
    if (method === 'GET' && batchMatch) {
      const id = decodeURIComponent(batchMatch[1])
      const detail = state.details[id]
      if (!detail) return fail(404, '批次不存在', 'NOT_FOUND')
      return ok(detail)
    }

    // ===== 凭证上传 / 下载 =====
    const voucherUploadMatch = path.match(/^\/settlement\/batches\/([^/]+)\/vouchers$/)
    if (method === 'POST' && voucherUploadMatch) {
      const batchId = decodeURIComponent(voucherUploadMatch[1])
      // 从 multipart 里取出真实文件名，保证列表回显的是本次上传的文件
      const body = route.request().postDataBuffer()?.toString('utf8') || request.postData() || ''
      const fileName = body.match(/filename="([^"]+)"/)?.[1]
      const voucher = makeVoucher({
        id: `v-${Date.now()}`,
        batchId,
        scope: url.searchParams.get('scope') || 'batch_funding',
        ...(fileName ? { fileName } : {}),
      })
      const detail = state.details[batchId]
      if (detail) (detail.vouchers as unknown[]).push(voucher)
      return ok(voucher)
    }
    if (method === 'GET' && /^\/settlement\/vouchers\/[^/]+\/download$/.test(path)) {
      return route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Content-Disposition': 'attachment; filename="voucher.png"',
        },
        body: PNG,
      })
    }

    // ===== 批次导出 =====
    const exportMatch = path.match(/^\/settlement\/batches\/([^/]+)\/export$/)
    if (method === 'GET' && exportMatch) {
      return route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="batch.csv"',
        },
        body: '\uFEFF批次号,明细数,应付总额\nJS20261115001,2,200.00\n',
      })
    }
    if (method === 'GET' && path === '/settlement/items/export') {
      return route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="items.csv"',
        },
        body: '\uFEFF批次号,订单号,应付\nJS20261115001,o-1,100.00\n',
      })
    }

    // ===== 登记/复核付款 =====
    const fundingMatch = path.match(/^\/settlement\/batches\/([^/]+)\/funding$/)
    if (method === 'PUT' && fundingMatch) {
      const id = decodeURIComponent(fundingMatch[1])
      const detail = state.details[id]
      if (!detail) return fail(404, '批次不存在', 'NOT_FOUND')
      const batch = detail.batch as Record<string, unknown>
      if (Number(body.amountCents) !== Number(batch.totalPayableCents)) {
        return fail(409, '付款金额与批次应付总额不一致', 'AMOUNT_MISMATCH')
      }
      batch.status = 'funded_pending_review'
      batch.fundingAmountCents = Number(body.amountCents)
      batch.fundingAccount = String(body.fundingAccount || '')
      batch.fundingVoucherNo = String(body.fundingVoucherNo || '')
      batch.fundingRegisteredAt = now
      // 已登记付款后经理端不再提供撤销入口
      batch.canCancel = false
      syncBatch(state, batch)
      return ok(detail)
    }
    const reviewMatch = path.match(/^\/settlement\/batches\/([^/]+)\/funding\/confirm$/)
    if (method === 'PUT' && reviewMatch) {
      const id = decodeURIComponent(reviewMatch[1])
      const detail = state.details[id]
      if (!detail) return fail(404, '批次不存在', 'NOT_FOUND')
      const batch = detail.batch as Record<string, unknown>
      if (body.action === 'reject') {
        batch.status = 'pending_funding'
        batch.fundingReviewRemark = String(body.remark || '')
        // 驳回等于没收到款：复核时间与完成时间一并清空，经理端重新登记付款
        batch.fundingConfirmedAt = null
        batch.completedAt = null
      } else {
        // manager_only：经理向平台交款复核通过即批次完成（不代表推广者已拿到佣金，
        // 真实发放由团队尾款打款闭环推进）；legacy_team_payout：历史批次仍需平台逐单打款，
        // 复核后停在「已收款」，与 reviewSettlementFunding 的 approvedStatus 分支一致。
        const managerOnly = batch.settleMode === 'manager_only'
        batch.status = managerOnly ? 'completed' : 'funded'
        batch.fundingConfirmedAt = now
        batch.fundingReviewRemark = ''
        batch.completedAt = managerOnly ? now : null
      }
      syncBatch(state, batch)
      return ok(detail)
    }

    // ===== 撤销批次（仅创建批次的经理本人；管理端已无取消入口）=====
    const cancelMatch = path.match(/^\/settlement\/batches\/([^/]+)\/cancel$/)
    if (method === 'POST' && cancelMatch) {
      const id = decodeURIComponent(cancelMatch[1])
      const detail = state.details[id]
      if (!detail) return fail(404, '批次不存在', 'NOT_FOUND')
      const batch = detail.batch as Record<string, unknown>
      const items = detail.items as Record<string, unknown>[]
      if (batch.settleMode === 'legacy_team_payout') {
        return fail(409, '历史团队结算批次已归档为只读，不能撤销，请联系平台处理', 'LEGACY_BATCH_READONLY')
      }
      if (batch.status !== 'pending_funding') {
        return fail(409, '当前批次状态不允许撤销', 'BATCH_NOT_CANCELABLE')
      }
      if (batch.fundingRegisteredAt || batch.fundingAmountCents !== null) {
        return fail(409, '批次已登记付款，不能撤销', 'BATCH_FUNDING_REGISTERED')
      }
      if (items.some((item) => item.status === 'confirmed')) {
        return fail(409, '批次内已有确认到账的明细，不能撤销', 'BATCH_HAS_CONFIRMED_ITEMS')
      }
      if (items.some((item) => item.status === 'paid' || Number(item.paidAmountCents) > 0)) {
        return fail(409, '批次内已有打款记录的明细，不能撤销', 'BATCH_HAS_PAID_ITEMS')
      }
      batch.status = 'canceled'
      batch.cancelReason = String(body.reason || '')
      batch.canCancel = false
      syncBatch(state, batch)
      return ok({ ...detail, releasedOrders: items.length })
    }

    // ===== 明细打款 / 到账确认 =====
    const payMatch = path.match(/^\/settlement\/items\/([^/]+)\/pay$/)
    if (method === 'PUT' && payMatch) {
      const itemId = decodeURIComponent(payMatch[1])
      for (const detail of Object.values(state.details)) {
        const items = detail.items as Record<string, unknown>[]
        const item = items.find((row) => row.id === itemId)
        if (!item) continue
        const batch = detail.batch as Record<string, unknown>
        const cents = Number(body.amountCents) || 0
        const remaining = Number(item.payableAmountCents) - Number(item.paidAmountCents)
        if (state.payMode === 'overpay' || cents > remaining) {
          return fail(409, '打款金额超过剩余应付金额', 'OVERPAY')
        }
        if (!['funded', 'paying', 'partial'].includes(String(batch.status))) {
          return fail(409, '批次尚未确认收到经理款项，不能登记打款', 'BATCH_NOT_FUNDED')
        }
        item.paidAmountCents = Number(item.paidAmountCents) + cents
        item.paidAt = String(body.paidAt || now)
        item.paymentMethod = String(body.paymentMethod || '')
        item.status = Number(item.paidAmountCents) === Number(item.payableAmountCents) ? 'paid' : 'pending'
        batch.status = 'paying'
        summaryOf(items, batch)
        syncBatch(state, batch)
        return ok({ item, batch })
      }
      return fail(404, '明细不存在', 'NOT_FOUND')
    }
    const confirmMatch = path.match(/^\/settlement\/items\/([^/]+)\/confirm$/)
    if (method === 'PUT' && confirmMatch) {
      const itemId = decodeURIComponent(confirmMatch[1])
      for (const detail of Object.values(state.details)) {
        const items = detail.items as Record<string, unknown>[]
        const item = items.find((row) => row.id === itemId)
        if (!item) continue
        if (item.status !== 'paid') {
          return fail(409, '仅已登记打款的明细可以确认到账', 'INVALID_ITEM_STATUS')
        }
        item.status = 'confirmed'
        item.confirmedAt = now
        const batch = detail.batch as Record<string, unknown>
        summaryOf(items, batch)
        const allConfirmed = items.every((row) => row.status === 'confirmed')
        batch.status = allConfirmed ? 'completed' : 'paying'
        if (allConfirmed) batch.completedAt = now
        syncBatch(state, batch)
        return ok({ item, batchStatus: batch.status, batch })
      }
      return fail(404, '明细不存在', 'NOT_FOUND')
    }

    // 其它接口（顶栏资料轮询、通知等）给空成功，避免触发 401 登出
    return ok(null)
  })
}

export function seedDetail(
  state: MockState,
  batch: Record<string, unknown>,
  items: Record<string, unknown>[],
  vouchers: Record<string, unknown>[] = []
): Record<string, unknown> {
  const detail = { batch, items, vouchers }
  state.details[String(batch.id)] = detail
  state.batches.push(batch)
  return detail
}
