/**
 * GET /admin/customers/by-team/:userId：只读按团队查卡。
 * 验证绑定优先、团队名兜底、无卡提示与用户不存在时的拒绝。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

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
vi.mock('../../utils/auditDetail.js', () => ({ buildAuditDetail: vi.fn() }))
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), logError: vi.fn() },
}))

import {
  readCustomerByGroupNameKey,
  readCustomerByTeamUserId,
  readPaymentQrFilesByIds,
  readUser,
} from '../../data/index.js'
import { getCustomerByTeam } from '../customer.controller.js'

const mockReadUser = vi.mocked(readUser)
const mockReadByTeam = vi.mocked(readCustomerByTeamUserId)
const mockReadByNameKey = vi.mocked(readCustomerByGroupNameKey)
const mockReadQrFiles = vi.mocked(readPaymentQrFilesByIds)

const makeRes = () => {
  const res = { status: vi.fn(), json: vi.fn() }
  res.status.mockReturnValue(res)
  return res as unknown as Response & typeof res
}

const makeReq = (userId: string): Request =>
  ({ query: {}, body: {}, params: { userId } }) as unknown as Request

const makeUser = (patch: Record<string, unknown> = {}) => ({
  id: 'u1',
  teamName: '云帆科技',
  ...patch,
})

const cardRecord = {
  id: 'cust_1',
  groupName: '云帆科技',
  teamUserId: 'u1',
  contactName: '张三',
  payMethod: 'alipay',
  cardNo: '工商银行 6222',
  alipayAccount: '15903634400',
  qrCodeUrl: '',
  alipayQrFileId: 'pqf_a',
  wechatQrFileId: '',
  searchCount: 3,
  status: 'active',
  source: 'manual',
  createdAt: '2026-11-01 10:00:00',
  updatedAt: '2026-11-02 10:00:00',
}

beforeEach(() => {
  vi.clearAllMocks()
  mockReadUser.mockResolvedValue(makeUser() as never)
  mockReadByTeam.mockResolvedValue(null)
  mockReadByNameKey.mockResolvedValue(null)
  mockReadQrFiles.mockResolvedValue([])
})

describe('GET /admin/customers/by-team/:userId', () => {
  it('绑定关系命中：返回该团队的卡与收款码地址，非临时数据', async () => {
    mockReadByTeam.mockResolvedValue(cardRecord as never)
    mockReadQrFiles.mockResolvedValue([
      { id: 'pqf_a', cardId: 'cust_1', type: 'alipay', fileName: 'qr_a.png', mime: 'image/png', size: 1, uploadedBy: '' },
    ] as never)

    const res = makeRes()
    await getCustomerByTeam(makeReq('u1'), res, vi.fn())

    const body = res.json.mock.calls[0][0]
    expect(body.message).toBe('获取成功')
    expect(body.data.card).toMatchObject({
      id: 'cust_1',
      groupName: '云帆科技',
      contactName: '张三',
      alipayAccount: '15903634400',
      cardNo: '工商银行 6222',
      alipayQrUrl: '/uploads/qrcodes/qr_a.png',
      wechatQrUrl: '',
      isTemporary: false,
    })
    // 只按当前团队取码，不读取无关数据
    expect(mockReadQrFiles).toHaveBeenCalledWith(['pqf_a'])
    expect(mockReadByNameKey).not.toHaveBeenCalled()
  })

  it('未绑定别名卡：用团队名比较键兜底并标记为临时数据', async () => {
    mockReadUser.mockResolvedValue(makeUser({ teamName: '  云帆科技  ' }) as never)
    mockReadByTeam.mockResolvedValue(null)
    mockReadByNameKey.mockResolvedValue({ ...cardRecord, teamUserId: '' } as never)

    const res = makeRes()
    await getCustomerByTeam(makeReq('u1'), res, vi.fn())

    expect(mockReadByNameKey).toHaveBeenCalledWith('云帆科技')
    const card = res.json.mock.calls[0][0].data.card
    expect(card.id).toBe('cust_1')
    expect(card.isTemporary).toBe(true)
  })

  it('没有卡：返回 card=null 与明确提示', async () => {
    const res = makeRes()
    await getCustomerByTeam(makeReq('u1'), res, vi.fn())

    const body = res.json.mock.calls[0][0]
    expect(body.data.card).toBeNull()
    expect(body.message).toBe('该团队尚未创建收款信息')
  })

  it('团队不存在：走错误处理，不返回任何卡数据', async () => {
    mockReadUser.mockResolvedValue(null as never)
    const res = makeRes()
    const next = vi.fn()

    await getCustomerByTeam(makeReq('u_missing'), res, next)

    expect(res.json).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalled()
    expect((next.mock.calls[0][0] as { statusCode?: number }).statusCode).toBe(404)
  })
})
