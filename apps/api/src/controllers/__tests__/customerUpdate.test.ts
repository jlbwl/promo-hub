/**
 * 收款卡更新接口：已绑定团队的卡仅允许修改收款人姓名与支付宝号码，其余字段变更直接拒绝（403）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextFunction, Request, Response } from 'express'

vi.mock('../../data/index.js', () => ({
  readCustomersPaged: vi.fn(),
  readCustomersForExport: vi.fn(),
  readCustomerById: vi.fn(),
  readCustomerByGroupName: vi.fn(),
  readCustomerByGroupNameKey: vi.fn(),
  readCustomerByTeamUserId: vi.fn(),
  readCustomersByGroupNames: vi.fn(),
  readUser: vi.fn(),
  insertCustomer: vi.fn(),
  updateCustomer: vi.fn(),
  deleteCustomer: vi.fn(),
  applyCustomerImport: vi.fn(),
  readTeamNamesByIds: vi.fn(),
  readPaymentQrFilesByIds: vi.fn(),
}))
vi.mock('../../utils/imageProcessor.js', () => ({
  validateImageFile: vi.fn(),
  UPLOAD_DIR: '/tmp/promo-upload-test',
}))
vi.mock('../../utils/auditLog.js', () => ({ logAdminOperation: vi.fn() }))
vi.mock('../../utils/auditDetail.js', () => ({ buildAuditDetail: vi.fn(() => ({})) }))
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), logError: vi.fn() },
}))

import {
  readCustomerById,
  readTeamNamesByIds,
  updateCustomer,
} from '../../data/index.js'
import { updateCustomerById } from '../customer.controller.js'

const mockReadCustomerById = vi.mocked(readCustomerById)
const mockReadTeamNamesByIds = vi.mocked(readTeamNamesByIds)
const mockUpdateCustomer = vi.mocked(updateCustomer)

const makeRes = () => {
  const res = { status: vi.fn(), json: vi.fn() }
  res.status.mockReturnValue(res)
  return res as unknown as Response & typeof res
}

const makeReq = (body: Record<string, unknown>, id = 'cust_1'): Request =>
  ({ params: { id }, body, query: {} }) as unknown as Request

const boundCard = {
  id: 'cust_1',
  groupName: '10302032云帆科技',
  contactName: '张三',
  payMethod: 'alipay',
  cardNo: '备注A',
  alipayAccount: 'zhangsan@alipay.com',
  searchCount: 8,
  status: 'active',
  source: 'manual',
  teamUserId: 'u_team_1',
  createdAt: '2026-11-01 10:00:00',
  updatedAt: '2026-11-02 10:00:00',
}

/** 执行控制器并返回交给 next 的错误（无错误则为 undefined） */
const run = async (body: Record<string, unknown>) => {
  const next = vi.fn() as unknown as NextFunction
  const res = makeRes()
  await updateCustomerById(makeReq(body), res, next)
  return { next, res }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockReadCustomerById.mockResolvedValue(boundCard as never)
  // 团队名与卡片 groupName 一致 → 非临时卡
  mockReadTeamNamesByIds.mockResolvedValue(
    new Map([['u_team_1', '10302032云帆科技']]) as never
  )
  mockUpdateCustomer.mockResolvedValue(undefined as never)
})

describe('updateCustomerById · 非临时卡字段边界', () => {
  it('修改收款人姓名与支付宝号码时更新成功', async () => {
    const { next, res } = await run({
      contactName: '李四',
      alipayAccount: 'lisi@alipay.com',
    })

    expect(next).not.toHaveBeenCalled()
    expect(mockUpdateCustomer).toHaveBeenCalledWith(
      'cust_1',
      expect.objectContaining({
        contactName: '李四',
        alipayAccount: 'lisi@alipay.com',
        // 未传的字段沿用库中原值
        groupName: '10302032云帆科技',
        payMethod: 'alipay',
        cardNo: '备注A',
      })
    )
    expect(res.json).toHaveBeenCalled()
  })

  it('只传相同值（缺省字段沿用原值）不会被误判', async () => {
    const { next } = await run({
      groupName: '10302032云帆科技',
      contactName: '张三',
      alipayAccount: 'zhangsan@alipay.com',
    })

    expect(next).not.toHaveBeenCalled()
    expect(mockUpdateCustomer).toHaveBeenCalled()
  })

  it.each([
    ['groupName', { groupName: '另一个团队' }],
    ['payMethod', { payMethod: 'wechat' }],
    ['cardNo', { cardNo: '新备注' }],
    ['status', { status: 'disabled' }],
    ['searchCount', { searchCount: 99 }],
  ])('非临时卡修改 %s 被拒绝（403）', async (_field, body) => {
    const { next } = await run(body)

    expect(mockUpdateCustomer).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    const err = (next as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0] as {
      message: string
      statusCode: number
    }
    expect(err.message).toBe('已绑定团队的收款卡仅支持修改收款人姓名与支付宝号码')
    expect(err.statusCode).toBe(403)
  })

  it('支付宝号码超过 100 字被拒绝（400）', async () => {
    const { next } = await run({ alipayAccount: 'a'.repeat(101) })

    expect(mockUpdateCustomer).not.toHaveBeenCalled()
    const err = (next as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0] as {
      message: string
      statusCode: number
    }
    expect(err.message).toBe('支付宝号码最多 100 字')
    expect(err.statusCode).toBe(400)
  })

  it('临时卡（未绑定团队）仍可修改其它字段', async () => {
    mockReadCustomerById.mockResolvedValue({ ...boundCard, teamUserId: '' } as never)

    const { next } = await run({ contactName: '李四' })

    expect(next).not.toHaveBeenCalled()
    expect(mockUpdateCustomer).toHaveBeenCalledWith(
      'cust_1',
      expect.objectContaining({ contactName: '李四' })
    )
  })
})
