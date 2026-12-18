/**
 * 收款信息接口的短信验证凭证强制校验：
 * - 未验证（无有效凭证）时上传/删除收款码直接被拒，不落任何文件或数据；
 * - 携带有效凭证才进入服务层；
 * - 短信通道未配置时明确报错，不静默放行。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const { unlinkMock } = vi.hoisted(() => ({ unlinkMock: vi.fn(async () => undefined) }))
vi.mock('fs/promises', () => ({
  unlink: unlinkMock,
  default: { unlink: unlinkMock },
}))

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), logError: vi.fn() },
}))

vi.mock('../../utils/phone.js', () => ({
  maskPhone: (phone: string) => (phone ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : ''),
}))

vi.mock('../../utils/imageProcessor.js', () => ({
  validateImageFile: vi.fn(() => ({ valid: true })),
}))

vi.mock('../../utils/sms.js', () => ({
  generateSmsCode: vi.fn(() => '123456'),
  saveSmsCode: vi.fn(),
  deleteSmsCode: vi.fn(),
  sendSmsCode: vi.fn(),
  consumeSmsCode: vi.fn(),
}))

vi.mock('../../utils/smsVerifyTicket.js', () => ({
  issueSmsVerifyTicket: vi.fn(() => ({ verifyToken: 'issued_token', expiresIn: 300 })),
  isSmsVerifyTicketValid: vi.fn(() => false),
}))

vi.mock('../../services/PaymentCardService.js', () => ({
  PAYMENT_VERIFY_REQUIRED_MESSAGE: '验证已失效，请重新验证后再提交',
  getPaymentCardOfUser: vi.fn(),
  updatePaymentCardOfUser: vi.fn(),
  attachPaymentQrFile: vi.fn(),
  removePaymentQrFile: vi.fn(),
}))

import {
  attachPaymentQrFile,
  removePaymentQrFile,
} from '../../services/PaymentCardService.js'
import {
  isSmsVerifyTicketValid,
  issueSmsVerifyTicket,
} from '../../utils/smsVerifyTicket.js'
import { consumeSmsCode, sendSmsCode } from '../../utils/sms.js'
import {
  deleteMyPaymentQrcode,
  sendMyPaymentSmsCode,
  uploadMyPaymentQrcode,
  verifyMyPaymentSmsCode,
} from '../user-payment.controller.js'

const mockAttach = vi.mocked(attachPaymentQrFile)
const mockRemove = vi.mocked(removePaymentQrFile)
const mockTicketValid = vi.mocked(isSmsVerifyTicketValid)
const mockIssueTicket = vi.mocked(issueSmsVerifyTicket)
const mockSendSms = vi.mocked(sendSmsCode)
const mockConsumeSms = vi.mocked(consumeSmsCode)

const makeReq = (overrides: Partial<Request> = {}, file?: Record<string, unknown>): Request =>
  ({
    body: {},
    query: {},
    params: {},
    user: { id: 'u1', role: 'user', phone: '15903634400' },
    file,
    ...overrides,
  }) as unknown as Request

const makeRes = (): Response =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }) as unknown as Response

const bodyOf = (res: Response) =>
  vi.mocked(res.json).mock.calls[0][0] as { code: number; message: string; data: unknown }

const uploadFile = {
  path: '/tmp/qr.png',
  filename: 'qr.png',
  mimetype: 'image/png',
  size: 1024,
}

beforeEach(() => {
  vi.resetAllMocks()
  mockTicketValid.mockReturnValue(false)
  mockSendSms.mockResolvedValue({ success: true, message: '发送成功' })
  mockConsumeSms.mockReturnValue(true)
})

describe('user-payment 控制器：短信验证强制校验', () => {
  it('上传收款码未带有效凭证时 403，不落库', async () => {
    const res = makeRes()
    await uploadMyPaymentQrcode(
      makeReq({ query: { type: 'alipay' } as never }, uploadFile),
      res,
      vi.fn()
    )

    expect(res.status).toHaveBeenCalledWith(403)
    expect(bodyOf(res).message).toBe('验证已失效，请重新验证后再提交')
    expect(mockAttach).not.toHaveBeenCalled()
  })

  it('上传收款码带有效凭证时正常挂载', async () => {
    mockTicketValid.mockReturnValue(true)
    mockAttach.mockResolvedValue({ fileId: 'file_a', url: '/uploads/qrcodes/qr.png' })
    const res = makeRes()
    await uploadMyPaymentQrcode(
      makeReq({ query: { type: 'alipay' } as never, body: { verifyToken: 'valid_token' } }, uploadFile),
      res,
      vi.fn()
    )

    expect(mockTicketValid).toHaveBeenCalledWith('valid_token', 'u1')
    expect(mockAttach).toHaveBeenCalledWith('u1', 'alipay', {
      fileName: 'qr.png',
      mime: 'image/png',
      size: 1024,
    })
    expect((bodyOf(res).data as { fileId: string }).fileId).toBe('file_a')
  })

  it('删除收款码未带有效凭证时 403，不删库', async () => {
    const res = makeRes()
    await deleteMyPaymentQrcode(
      makeReq({ params: { type: 'wechat' } as never }),
      res,
      vi.fn()
    )

    expect(res.status).toHaveBeenCalledWith(403)
    expect(mockRemove).not.toHaveBeenCalled()
  })

  it('验证码正确时签发一次性凭证', async () => {
    const res = makeRes()
    await verifyMyPaymentSmsCode(makeReq({ body: { code: '123456' } }), res, vi.fn())

    expect(mockConsumeSms).toHaveBeenCalledWith('user-payment', '15903634400', '123456')
    expect(mockIssueTicket).toHaveBeenCalledWith('u1')
    expect((bodyOf(res).data as { verifyToken: string }).verifyToken).toBe('issued_token')
  })

  it('验证码错误或过期时拒绝，不签发凭证', async () => {
    mockConsumeSms.mockReturnValue(false)
    const res = makeRes()
    await verifyMyPaymentSmsCode(makeReq({ body: { code: '000000' } }), res, vi.fn())

    expect(res.status).toHaveBeenCalledWith(400)
    expect(bodyOf(res).message).toBe('验证码错误或已过期')
    expect(mockIssueTicket).not.toHaveBeenCalled()
  })

  it('短信通道未配置时明确报错，不静默放行', async () => {
    mockSendSms.mockResolvedValue({ success: false, message: '短信服务未配置' })
    const res = makeRes()
    await sendMyPaymentSmsCode(makeReq({ body: {} }), res, vi.fn())

    expect(res.status).toHaveBeenCalledWith(500)
    expect(bodyOf(res).message).toContain('短信服务未配置')
  })
})
