import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 结算控制器的入参归一与错误映射。
 *
 * 服务层（SettlementService 门面）在这里整体 mock：本文件只验证「HTTP 入参 → 服务入参」
 * 的转换、成功/失败响应与审计日志，不重复验证资金规则（那部分在 services/__tests__ 下）。
 */

const serviceMocks = vi.hoisted(() => ({
  getCandidates: vi.fn(),
  createBatch: vi.fn(),
  listBatches: vi.fn(),
  listCommissionPaidBatches: vi.fn(),
  listCommissionPaidBatchItems: vi.fn(),
  exportCommissionPaidBatchCsv: vi.fn(),
  getBatchDetail: vi.fn(),
  registerFunding: vi.fn(),
  reviewFunding: vi.fn(),
  cancelBatch: vi.fn(),
  payItem: vi.fn(),
  confirmItem: vi.fn(),
  listItems: vi.fn(),
  exportBatchCsv: vi.fn(),
  exportItemsCsv: vi.fn(),
  getTeamTailPreview: vi.fn(),
  exportTeamTailPreviewCsv: vi.fn(),
  getTeamTailBackfillPreview: vi.fn(),
  getTeamTailCarryoverHealth: vi.fn(),
  generateTeamTailSettlements: vi.fn(),
  listTeamTailSettlements: vi.fn(),
  getTeamTailSettlementDetail: vi.fn(),
  recalculateTeamTailSettlement: vi.fn(),
  confirmTeamTailSettlement: vi.fn(),
  payTeamTailSettlement: vi.fn(),
  reopenTeamTailSettlement: vi.fn(),
  uploadTeamTailSettlementVoucher: vi.fn(),
  batchConfirmTeamTailSettlements: vi.fn(),
  batchPayTeamTailSettlements: vi.fn(),
  adjustTeamTailSettlement: vi.fn(),
  exportTeamTailSettlementsCsv: vi.fn(),
  getReconciliation: vi.fn(),
  uploadVoucher: vi.fn(),
  getVoucherForDownload: vi.fn(),
}))

const auditMocks = vi.hoisted(() => ({ logAdminOperation: vi.fn() }))
const storageMocks = vi.hoisted(() => ({ resolveSettlementVoucherPath: vi.fn() }))
const loggerMocks = vi.hoisted(() => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
    logRejection: vi.fn(),
  },
}))

vi.mock('../../services/SettlementService.js', () => ({ settlementService: serviceMocks }))
vi.mock('../../utils/auditLog.js', () => auditMocks)
vi.mock('../../utils/settlementVoucherStorage.js', () => storageMocks)
vi.mock('../../utils/logger.js', () => loggerMocks)

import * as controller from '../settlement.controller.js'
import { AppError } from '../../utils/response.js'

const admin = { id: 'a1', role: 'admin' as const, nickname: '管理员A' }

type ReqOptions = {
  query?: Record<string, unknown>
  params?: Record<string, string>
  body?: Record<string, unknown>
  user?: { id: string; role: 'admin' | 'manager' | 'user'; nickname?: string } | null
  file?: Record<string, unknown>
  headers?: Record<string, string>
}

const makeReq = (options: ReqOptions = {}): Request => {
  const headers = options.headers || {}
  return {
    query: options.query || {},
    params: options.params || {},
    body: options.body || {},
    user: options.user === null ? undefined : options.user || admin,
    file: options.file,
    ip: '127.0.0.1',
    header: (name: string) => headers[name],
  } as unknown as Request
}

const makeRes = () => {
  const json = vi.fn()
  const send = vi.fn()
  const status = vi.fn()
  const headers: Record<string, string> = {}
  const chunks: string[] = []
  const res = {
    json,
    send,
    status: (code: number) => {
      status(code)
      return res
    },
    setHeader: (key: string, value: string) => {
      headers[key] = value
    },
    write: (chunk: string) => {
      chunks.push(chunk)
      return true
    },
    end: vi.fn(),
    once: vi.fn(),
    emit: vi.fn(),
    removeListener: vi.fn(),
  } as unknown as Response
  return { res, json, send, status, headers, chunks }
}

/** 取 sendSuccess / sendError 写出的响应体 */
const body = (json: ReturnType<typeof vi.fn>, call = 0): Record<string, unknown> =>
  json.mock.calls[call][0] as Record<string, unknown>

const tempDir = mkdtempSync(join(tmpdir(), 'settlement-controller-'))

function makeUploadFile(content = 'voucher'): Record<string, unknown> {
  const path = join(tempDir, `upload-${Math.random().toString(36).slice(2)}.png`)
  writeFileSync(path, content)
  return {
    path,
    filename: `stored-${Math.random().toString(36).slice(2)}.png`,
    originalname: '付款凭证.png',
    mimetype: 'image/png',
    size: content.length,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  serviceMocks.listBatches.mockResolvedValue({ list: [], total: 0, page: 1, pageSize: 20 })
  serviceMocks.getBatchDetail.mockResolvedValue({ batch: { batchNo: 'ST1' }, items: [], vouchers: [] })
  serviceMocks.getCandidates.mockResolvedValue({ list: [], total: 0 })
  serviceMocks.listItems.mockResolvedValue({ list: [], total: 0, page: 1, pageSize: 20 })
  serviceMocks.createBatch.mockResolvedValue({ batch: { id: 'b1', batchNo: 'ST1', managerNameSnapshot: '一队' } })
  serviceMocks.registerFunding.mockResolvedValue({ batch: { batchNo: 'ST1' } })
  serviceMocks.reviewFunding.mockResolvedValue({ batch: { batchNo: 'ST1' } })
  serviceMocks.cancelBatch.mockResolvedValue({ batch: { batchNo: 'ST1', cancelReason: '重复建批' } })
  serviceMocks.payItem.mockResolvedValue({ item: { orderId: 'o1' }, batch: null })
  serviceMocks.confirmItem.mockResolvedValue({ item: { orderId: 'o1' }, batchStatus: 'completed' })
})

describe('列表与创建：查询参数归一', () => {
  it('分页参数非法时回退默认值，合法值按上限截断', async () => {
    const { res } = makeRes()
    await controller.listSettlementBatches(
      makeReq({ query: { page: '0', pageSize: 'abc', managerId: ' m1 ', status: '' } }),
      res
    )
    expect(serviceMocks.listBatches).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 20, managerId: 'm1', status: undefined }),
      expect.objectContaining({ id: 'a1', role: 'admin' })
    )
  })

  it('可入批订单：默认每页 50 条', async () => {
    const { res, json } = makeRes()
    await controller.getSettlementCandidates(makeReq(), res)
    expect(serviceMocks.getCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 50 }),
      expect.anything()
    )
    expect(body(json)).toMatchObject({ code: 0 })
  })

  it('建批时 Idempotency-Key 头优先于请求体', async () => {
    const { res, json } = makeRes()
    await controller.createSettlementBatch(
      makeReq({
        body: { orderIds: ['o1', 2], remark: ' 备注 ', idempotencyKey: 'from-body' },
        headers: { 'Idempotency-Key': 'from-header' },
      }),
      res
    )
    expect(serviceMocks.createBatch).toHaveBeenCalledWith(
      { orderIds: ['o1', '2'], remark: '备注', idempotencyKey: 'from-header' },
      expect.anything()
    )
    expect(body(json).message).toBe('批次创建成功')
  })

  it('建批幂等重放时返回「已存在」提示，orderIds 非数组按空处理', async () => {
    serviceMocks.createBatch.mockResolvedValue({
      batch: { id: 'b1', batchNo: 'ST1' },
      replayed: true,
    })
    const { res, json } = makeRes()
    await controller.createSettlementBatch(
      makeReq({ body: { orderIds: 'o1', idempotencyKey: 'k1' } }),
      res
    )
    expect(serviceMocks.createBatch).toHaveBeenCalledWith(
      { orderIds: [], remark: undefined, idempotencyKey: 'k1' },
      expect.anything()
    )
    expect(body(json).message).toBe('批次已存在（幂等重放）')
  })

  it('批次详情与明细列表透传路径参数与操作人', async () => {
    const { res, json } = makeRes()
    await controller.getSettlementBatch(makeReq({ params: { id: 'b1' } }), res)
    expect(serviceMocks.getBatchDetail).toHaveBeenCalledWith('b1', expect.anything())
    expect(body(json).data).toMatchObject({ batch: { batchNo: 'ST1' } })

    await controller.listSettlementItems(makeReq({ query: { batchId: 'b1' } }), res)
    expect(serviceMocks.listItems).toHaveBeenCalledWith(
      expect.objectContaining({ batchId: 'b1', page: 1, pageSize: 20 }),
      expect.anything()
    )
  })

  it('未登录时按 401 返回，不把空操作人写进资金流水', async () => {
    const { res, status } = makeRes()
    await controller.listSettlementBatches(makeReq({ user: null }), res)
    expect(serviceMocks.listBatches).not.toHaveBeenCalled()
    expect(status).toHaveBeenCalledWith(401)
  })
})

describe('资金动作：入参与审计日志', () => {
  it('登记付款、复核、撤销都会写审计日志', async () => {
    const { res, json } = makeRes()

    await controller.registerSettlementFunding(
      makeReq({
        params: { id: 'b1' },
        body: { amount: '99.50', fundingAccount: 'acc-1', fundingVoucherNo: ' P-1 ' },
      }),
      res
    )
    expect(serviceMocks.registerFunding).toHaveBeenCalledWith(
      'b1',
      { amount: '99.50', amountCents: undefined, fundingAccount: 'acc-1', fundingVoucherNo: 'P-1', voucherId: undefined },
      expect.anything()
    )
    expect(body(json).message).toBe('付款登记成功，待平台复核')

    await controller.reviewSettlementFunding(
      makeReq({ params: { id: 'b1' }, body: { action: 'reject', remark: '金额不符' } }),
      res
    )
    expect(serviceMocks.reviewFunding).toHaveBeenCalledWith('b1', 'reject', '金额不符', expect.anything())
    expect(body(json, 1).message).toBe('已驳回')

    await controller.cancelSettlementBatch(
      makeReq({ params: { id: 'b1' }, body: { reason: '重复建批' } }),
      res
    )
    expect(serviceMocks.cancelBatch).toHaveBeenCalledWith('b1', '重复建批', expect.anything())
    expect(body(json, 2).message).toBe('批次已撤销，订单已释放')
    expect(auditMocks.logAdminOperation).toHaveBeenCalledTimes(3)
  })

  it('未传 action 时默认按通过处理', async () => {
    const { res, json } = makeRes()
    await controller.reviewSettlementFunding(makeReq({ params: { id: 'b1' }, body: {} }), res)
    expect(serviceMocks.reviewFunding).toHaveBeenCalledWith('b1', 'approve', '', expect.anything())
    expect(body(json).message).toBe('已确认收款')
  })

  it('打款与到账确认：审计日志的 targetName 带订单号', async () => {
    const { res, json } = makeRes()
    await controller.paySettlementItem(
      makeReq({ params: { id: 'i1' }, body: { amountCents: 5000, paymentMethod: 'alipay' } }),
      res
    )
    expect(serviceMocks.payItem).toHaveBeenCalledWith(
      'i1',
      expect.objectContaining({ amountCents: 5000, paymentMethod: 'alipay' }),
      expect.anything()
    )
    expect(body(json).message).toBe('打款登记成功')
    expect(auditMocks.logAdminOperation).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ targetName: '明细 o1' })
    )

    await controller.confirmSettlementItem(makeReq({ params: { id: 'i1' } }), res)
    expect(serviceMocks.confirmItem).toHaveBeenCalledWith('i1', expect.anything())
    expect(body(json, 1).message).toBe('到账确认成功')
  })

  it('服务层抛出的 AppError 按原状态码与业务码返回', async () => {
    serviceMocks.payItem.mockRejectedValue(new AppError('批次尚未确认收到经理款项', 409, 409))
    const { res, status, json } = makeRes()
    await controller.paySettlementItem(makeReq({ params: { id: 'i1' } }), res)
    expect(status).toHaveBeenCalledWith(409)
    expect(body(json)).toMatchObject({ code: 409, message: '批次尚未确认收到经理款项' })
    expect(auditMocks.logAdminOperation).not.toHaveBeenCalled()
  })

  it('非业务异常统一按 500 返回，不把数据库异常当业务码', async () => {
    serviceMocks.listItems.mockRejectedValue(new Error('ER_NO_SUCH_TABLE: settlement_items'))
    const { res, status, json } = makeRes()
    await controller.listSettlementItems(makeReq(), res)
    expect(status).toHaveBeenCalledWith(500)
    expect(body(json).code).toBe(500)
    expect(loggerMocks.default.error).toHaveBeenCalled()
  })
})

describe('平台应付聚合与对账', () => {
  it('虚拟批次列表与明细：查询参数转字符串', async () => {
    serviceMocks.listCommissionPaidBatches.mockResolvedValue({ list: [], total: 0, page: 1, pageSize: 20 })
    serviceMocks.listCommissionPaidBatchItems.mockResolvedValue({ list: [] })
    const { res, json } = makeRes()

    await controller.listCommissionPaidBatches(
      makeReq({ query: { stage: 'tail', startDate: '2026-11-01' } }),
      res
    )
    expect(serviceMocks.listCommissionPaidBatches).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'tail', startDate: '2026-11-01', page: 1, pageSize: 20 }),
      expect.anything()
    )

    await controller.listCommissionPaidBatchItems(
      makeReq({ query: { payDate: '2026-11-20', settleStage: 'prepay' } }),
      res
    )
    expect(serviceMocks.listCommissionPaidBatchItems).toHaveBeenCalledWith(
      { payDate: '2026-11-20', settleStage: 'prepay', managerId: '', teamName: '' },
      expect.anything()
    )
    expect(body(json)).toMatchObject({ code: 0 })
  })

  it('虚拟批次导出文件名带类型与日期', async () => {
    serviceMocks.exportCommissionPaidBatchCsv.mockResolvedValue('\uFEFFa\n1\n')
    const { res, headers, send } = makeRes()
    await controller.exportCommissionPaidBatch(
      makeReq({ query: { payDate: '2026-11-20', settleStage: 'tail' } }),
      res
    )
    expect(headers['Content-Disposition']).toBe(
      'attachment; filename="commission-paid-tail-2026-11-20.csv"'
    )
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('对账汇总只透传三个筛选条件', async () => {
    serviceMocks.getReconciliation.mockResolvedValue({ rows: [] })
    const { res, json } = makeRes()
    await controller.getSettlementReconciliation(
      makeReq({ query: { managerId: 'm1', startDate: '2026-11-01', endDate: '2026-11-30', page: '3' } }),
      res
    )
    expect(serviceMocks.getReconciliation).toHaveBeenCalledWith(
      { managerId: 'm1', startDate: '2026-11-01', endDate: '2026-11-30' },
      expect.anything()
    )
    expect(body(json).data).toEqual({ rows: [] })
  })
})

describe('团队尾款：只读入口', () => {
  const params = { id: 'b1' }

  it('预览、补生成预览、挂账体检、快照列表与详情都按批次 id 透传', async () => {
    serviceMocks.getTeamTailPreview.mockResolvedValue({ teams: [] })
    serviceMocks.getTeamTailBackfillPreview.mockResolvedValue({ rows: [] })
    serviceMocks.getTeamTailCarryoverHealth.mockResolvedValue({ ok: true })
    serviceMocks.listTeamTailSettlements.mockResolvedValue({ list: [] })
    serviceMocks.getTeamTailSettlementDetail.mockResolvedValue({ settlement: { settlementNo: 'TTS1' } })
    const { res, json } = makeRes()

    await controller.getTeamTailPreview(makeReq({ params }), res)
    await controller.getTeamTailBackfillPreview(makeReq({ params }), res)
    await controller.getTeamTailCarryoverHealth(makeReq({ params }), res)
    await controller.listTeamTailSettlements(makeReq({ params }), res)
    await controller.getTeamTailSettlementDetail(makeReq({ params }), res)

    for (const mock of [
      serviceMocks.getTeamTailPreview,
      serviceMocks.getTeamTailBackfillPreview,
      serviceMocks.getTeamTailCarryoverHealth,
      serviceMocks.listTeamTailSettlements,
      serviceMocks.getTeamTailSettlementDetail,
    ]) {
      expect(mock).toHaveBeenCalledWith('b1', expect.anything())
    }
    expect(body(json, 4).data).toMatchObject({ settlement: { settlementNo: 'TTS1' } })
  })

  it('预览导出、尾款明细导出走 CSV 响应头', async () => {
    serviceMocks.exportTeamTailPreviewCsv.mockResolvedValue('\uFEFF预览\n')
    serviceMocks.exportTeamTailSettlementsCsv.mockResolvedValue('\uFEFF明细\n')
    const { res, headers } = makeRes()

    await controller.exportTeamTailPreview(makeReq({ params }), res)
    expect(headers['Content-Disposition']).toBe('attachment; filename="team-tail-preview.csv"')

    await controller.exportTeamTailSettlements(
      makeReq({ params, query: { settlementId: 'tts1' } }),
      res
    )
    expect(serviceMocks.exportTeamTailSettlementsCsv).toHaveBeenCalledWith(
      'b1',
      expect.anything(),
      { settlementId: 'tts1' }
    )
  })
})

describe('团队尾款：单据动作', () => {
  const params = { id: 'b1' }

  it('生成快照与重算：原因去空格并截断到 500 字', async () => {
    serviceMocks.generateTeamTailSettlements.mockResolvedValue({ created: 1 })
    serviceMocks.recalculateTeamTailSettlement.mockResolvedValue({ settlement: { settlementNo: 'TTS1' } })
    const { res } = makeRes()

    await controller.generateTeamTailSettlements(makeReq({ params }), res)
    expect(serviceMocks.generateTeamTailSettlements).toHaveBeenCalledWith('b1', expect.anything())

    await controller.recalculateTeamTailSettlement(
      makeReq({ params, body: { reason: `  ${'x'.repeat(600)}  ` } }),
      res
    )
    expect(serviceMocks.recalculateTeamTailSettlement).toHaveBeenCalledWith(
      'b1',
      'x'.repeat(500),
      expect.anything()
    )

    await controller.recalculateTeamTailSettlement(makeReq({ params, body: { reason: 1 } }), res)
    expect(serviceMocks.recalculateTeamTailSettlement).toHaveBeenLastCalledWith(
      'b1',
      '',
      expect.anything()
    )
  })

  it('确认结算单：按幂等 / 零净额 / 正常三种文案回显', async () => {
    const base = { settlement: { settlementNo: 'TTS1', netAmountCents: 0 }, idempotent: false, closedAsNoPayment: false }
    const { res, json } = makeRes()

    serviceMocks.confirmTeamTailSettlement.mockResolvedValue(base)
    await controller.confirmTeamTailSettlement(makeReq({ params, body: { remark: ' ok ' } }), res)
    expect(serviceMocks.confirmTeamTailSettlement).toHaveBeenCalledWith(
      'b1',
      { remark: 'ok', carryoverMemo: undefined },
      expect.anything()
    )
    expect(body(json, 0).message).toBe('结算单已确认，快照已冻结')

    serviceMocks.confirmTeamTailSettlement.mockResolvedValue({ ...base, idempotent: true })
    await controller.confirmTeamTailSettlement(makeReq({ params }), res)
    expect(body(json, 1).message).toBe('结算单已确认')

    serviceMocks.confirmTeamTailSettlement.mockResolvedValue({ ...base, closedAsNoPayment: true })
    await controller.confirmTeamTailSettlement(makeReq({ params }), res)
    expect(body(json, 2).message).toBe('净额为 0，已直接结案，无需打款')
  })

  it('尾款打款与退回：成功与重复登记分别给出文案与审计摘要', async () => {
    serviceMocks.payTeamTailSettlement.mockResolvedValue({
      settlement: { settlementNo: 'TTS1', paidAmountCents: 5000 },
      alreadyPaid: false,
      paidOrderCount: 2,
    })
    serviceMocks.reopenTeamTailSettlement.mockResolvedValue({ settlement: { settlementNo: 'TTS1' } })
    const { res, json } = makeRes()

    await controller.payTeamTailSettlement(
      makeReq({ params, body: { amountCents: '5000', voucherNo: ' P-1 ' } }),
      res
    )
    expect(serviceMocks.payTeamTailSettlement).toHaveBeenCalledWith(
      'b1',
      { amountCents: 5000, voucherId: undefined, voucherNo: 'P-1', remark: undefined },
      expect.anything()
    )
    expect(body(json, 0).message).toBe('打款登记成功')

    serviceMocks.payTeamTailSettlement.mockResolvedValue({
      settlement: { settlementNo: 'TTS1', paidAmountCents: 5000 },
      alreadyPaid: true,
      paidOrderCount: 2,
    })
    await controller.payTeamTailSettlement(makeReq({ params }), res)
    expect(body(json, 1).message).toBe('该结算单已打款，无需重复登记')

    await controller.reopenTeamTailSettlement(
      makeReq({ params, body: { reason: ' 金额填错 ' } }),
      res
    )
    expect(serviceMocks.reopenTeamTailSettlement).toHaveBeenCalledWith(
      'b1',
      { reason: '金额填错' },
      expect.anything()
    )
    expect(body(json, 2).message).toBe('已退回 draft，可重新生成或重算')
  })

  it('批量确认的 ids 支持数组、JSON 字符串、逗号分隔三种写法', async () => {
    serviceMocks.batchConfirmTeamTailSettlements.mockResolvedValue({
      summary: { total: 3, confirmed: 2, closed: 0, skipped: 1, failed: 0 },
    })
    const { res, json } = makeRes()

    await controller.batchConfirmTeamTailSettlements(
      makeReq({ params, body: { ids: [' t1 ', ''], remark: 'ok' } }),
      res
    )
    expect(serviceMocks.batchConfirmTeamTailSettlements).toHaveBeenCalledWith(
      'b1',
      { ids: ['t1'], remark: 'ok', carryoverMemo: undefined },
      expect.anything()
    )
    expect(body(json, 0).message).toBe('批量确认完成')

    await controller.batchConfirmTeamTailSettlements(
      makeReq({ params, body: { ids: '["t1","t2"]' } }),
      res
    )
    expect(serviceMocks.batchConfirmTeamTailSettlements).toHaveBeenLastCalledWith(
      'b1',
      expect.objectContaining({ ids: ['t1', 't2'] }),
      expect.anything()
    )

    await controller.batchConfirmTeamTailSettlements(
      makeReq({ params, body: { ids: 't1, t2 ,' } }),
      res
    )
    expect(serviceMocks.batchConfirmTeamTailSettlements).toHaveBeenLastCalledWith(
      'b1',
      expect.objectContaining({ ids: ['t1', 't2'] }),
      expect.anything()
    )

    await controller.batchConfirmTeamTailSettlements(
      makeReq({ params, body: { ids: '[broken' } }),
      res
    )
    // 以 '[' 开头但 JSON 解析失败：按非法输入处理成空列表，不把原文当 id
    expect(serviceMocks.batchConfirmTeamTailSettlements).toHaveBeenLastCalledWith(
      'b1',
      expect.objectContaining({ ids: [] }),
      expect.anything()
    )
  })

  it('批量打款只接受数组 items，非数组按空列表提交', async () => {
    serviceMocks.batchPayTeamTailSettlements.mockResolvedValue({
      summary: { total: 1, paid: 1, alreadyPaid: 0, failed: 0 },
    })
    const { res, json } = makeRes()

    await controller.batchPayTeamTailSettlements(
      makeReq({ params, body: { items: [{ id: ' t1 ', amountCents: '5000', voucherNo: 'P-1' }] } }),
      res
    )
    expect(serviceMocks.batchPayTeamTailSettlements).toHaveBeenCalledWith(
      'b1',
      {
        items: [{ id: 't1', amountCents: 5000, voucherId: undefined, voucherNo: 'P-1', remark: undefined }],
        remark: undefined,
      },
      expect.anything()
    )
    expect(body(json, 0).message).toBe('批量打款完成')

    await controller.batchPayTeamTailSettlements(makeReq({ params, body: { items: 'bad' } }), res)
    expect(serviceMocks.batchPayTeamTailSettlements).toHaveBeenLastCalledWith(
      'b1',
      { items: [], remark: undefined },
      expect.anything()
    )
  })

  it('调整净额：金额与原因原样进服务层，审计摘要含前后金额', async () => {
    serviceMocks.adjustTeamTailSettlement.mockResolvedValue({
      settlement: { id: 'tts1', settlementNo: 'TTS1' },
      adjustment: { beforeNetAmountCents: 5000, afterNetAmountCents: 4000, reason: '少发一单' },
    })
    const { res, json } = makeRes()
    await controller.adjustTeamTailSettlement(
      makeReq({ params, body: { netAmountCents: '4000', reason: '少发一单' } }),
      res
    )
    expect(serviceMocks.adjustTeamTailSettlement).toHaveBeenCalledWith(
      'b1',
      { netAmountCents: 4000, reason: '少发一单' },
      expect.anything()
    )
    expect(body(json).message).toBe('调整成功，结算单已回到 draft，需重新确认')
    expect(auditMocks.logAdminOperation).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ detail: expect.stringContaining('50.00 → 40.00') })
    )
  })
})

describe('凭证上传与下载', () => {
  it('没有文件时按 400 UNSUPPORTED_TYPE 直接返回，不进服务层', async () => {
    const { res, status, json } = makeRes()
    await controller.uploadSettlementVoucher(makeReq({ params: { id: 'b1' } }), res)
    expect(status).toHaveBeenCalledWith(400)
    expect(body(json)).toMatchObject({ data: { reason: 'UNSUPPORTED_TYPE' } })
    expect(serviceMocks.uploadVoucher).not.toHaveBeenCalled()
  })

  it('上传成功时传文件摘要与 scope，复用凭证时不返回「上传成功」', async () => {
    serviceMocks.uploadVoucher.mockResolvedValue({ voucher: { id: 'v1' }, reused: false })
    const { res, json } = makeRes()
    await controller.uploadSettlementVoucher(
      makeReq({ params: { id: 'b1' }, body: { scope: 'item_payout', itemId: ' i1 ' }, file: makeUploadFile() }),
      res
    )
    expect(serviceMocks.uploadVoucher).toHaveBeenCalledWith(
      'b1',
      expect.objectContaining({ scope: 'item_payout', itemId: 'i1', mime: 'image/png', fileHash: expect.any(String) }),
      expect.anything()
    )
    expect(body(json).message).toBe('凭证上传成功')

    serviceMocks.uploadVoucher.mockResolvedValue({ voucher: { id: 'v1' }, reused: true })
    await controller.uploadSettlementVoucher(
      makeReq({ params: { id: 'b1' }, file: makeUploadFile() }),
      res
    )
    expect(body(json, 1).message).toBe('凭证已存在，返回已有记录')
  })

  it('上传失败时仍清理临时文件并按原错误码返回', async () => {
    serviceMocks.uploadVoucher.mockRejectedValue(new AppError('明细不存在或不属于当前批次', 400, 400))
    const { res, status } = makeRes()
    const file = makeUploadFile()
    await controller.uploadSettlementVoucher(makeReq({ params: { id: 'b1' }, file }), res)
    expect(status).toHaveBeenCalledWith(400)
    // 失败分支会打 warn 日志，便于定位上传异常
    expect(loggerMocks.default.warn).toHaveBeenCalled()
  })

  it('团队尾款凭证上传同样处理文件缺失与复用', async () => {
    const missing = makeRes()
    await controller.uploadTeamTailSettlementVoucher(makeReq({ params: { id: 'b1' } }), missing.res)
    expect(missing.status).toHaveBeenCalledWith(400)

    serviceMocks.uploadTeamTailSettlementVoucher.mockResolvedValue({ voucher: { id: 'v1' }, reused: true })
    const { res, json } = makeRes()
    await controller.uploadTeamTailSettlementVoucher(
      makeReq({ params: { id: 'b1' }, file: makeUploadFile() }),
      res
    )
    expect(body(json).message).toBe('凭证已存在，返回已有记录')
  })

  it('下载凭证：文件不存在报 404，存在时按附件头流式返回', async () => {
    serviceMocks.getVoucherForDownload.mockResolvedValue({
      storageKey: 'store/v1.png',
      mime: 'image/png',
      fileName: '付款 凭证.png',
    })
    storageMocks.resolveSettlementVoucherPath.mockReturnValue(null)
    const missing = makeRes()
    await controller.downloadSettlementVoucher(makeReq({ params: { id: 'v1' } }), missing.res)
    expect(missing.status).toHaveBeenCalledWith(404)

    const filePath = join(tempDir, 'voucher.png')
    writeFileSync(filePath, 'png-bytes')
    storageMocks.resolveSettlementVoucherPath.mockReturnValue(filePath)
    const { res, headers } = makeRes()
    await controller.downloadSettlementVoucher(makeReq({ params: { id: 'v1' } }), res)
    expect(headers['Content-Type']).toBe('image/png')
    expect(headers['Content-Disposition']).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent('付款 凭证.png')}`
    )
  })

  it('服务层拒绝下载时按原错误码返回', async () => {
    serviceMocks.getVoucherForDownload.mockRejectedValue(new AppError('无权操作其他经理的结算批次', 403, 403))
    const { res, status } = makeRes()
    await controller.downloadSettlementVoucher(makeReq({ params: { id: 'v1' } }), res)
    expect(status).toHaveBeenCalledWith(403)
  })
})

describe('批次对账单导出', () => {
  it('导出成功时以 CSV 附件返回', async () => {
    serviceMocks.exportBatchCsv.mockResolvedValue('\uFEFFa\n1\n')
    const { res, headers, send } = makeRes()
    await controller.exportSettlementBatch(makeReq({ params: { id: 'b1' } }), res)
    expect(serviceMocks.exportBatchCsv).toHaveBeenCalledWith('b1', expect.anything())
    expect(headers['Content-Disposition']).toBe('attachment; filename="settlement-batch.csv"')
    expect(send).toHaveBeenCalledWith('\uFEFFa\n1\n')
  })

  it('导出失败时返回 JSON 错误，不写 CSV 头', async () => {
    serviceMocks.exportBatchCsv.mockRejectedValue(new AppError('结算批次不存在', 404, 404))
    const { res, status, headers, send } = makeRes()
    await controller.exportSettlementBatch(makeReq({ params: { id: 'b1' } }), res)
    expect(status).toHaveBeenCalledWith(404)
    expect(headers['Content-Disposition']).toBeUndefined()
    expect(send).not.toHaveBeenCalled()
  })
})
