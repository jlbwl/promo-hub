/**
 * 收款信息卡服务：字段映射与「收款人名字」复用 contactName 的保存口径。
 * 数据层整体 mock，只验证服务层行为。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../data/index.js', () => ({
  readUser: vi.fn(),
  readCustomerByTeamUserId: vi.fn(),
  readCustomerByGroupName: vi.fn(),
  readPaymentQrFile: vi.fn(),
  updateCustomer: vi.fn(),
  insertCustomer: vi.fn(),
  insertPaymentQrFile: vi.fn(),
  insertUser: vi.fn(),
  isDuplicateKeyError: vi.fn(),
  queryOne: vi.fn(),
  softDeletePaymentQrFile: vi.fn(),
  withTransaction: vi.fn(async (fn: (conn: unknown) => Promise<unknown>) => fn({})),
}))

vi.mock('../../utils/logger.js', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

import {
  readCustomerByTeamUserId,
  readPaymentQrFile,
  readUser,
  updateCustomer,
} from '../../data/index.js'
import {
  clearSmsVerifyTickets,
  issueSmsVerifyTicket,
} from '../../utils/smsVerifyTicket.js'
import { getPaymentCardOfUser, updatePaymentCardOfUser } from '../PaymentCardService.js'

const mockReadUser = vi.mocked(readUser)
const mockReadCard = vi.mocked(readCustomerByTeamUserId)
const mockReadQrFile = vi.mocked(readPaymentQrFile)
const mockUpdateCustomer = vi.mocked(updateCustomer)

const makeCard = (patch: Record<string, unknown> = {}) =>
  ({
    id: 'cust_1',
    groupName: '金卢比22',
    teamUserId: 'u1',
    contactName: '张三',
    alipayAccount: '15903634400',
    alipayQrFileId: '',
    wechatQrFileId: '',
    qrCodeUrl: '',
    payMethod: 'alipay',
    cardNo: '',
    ...patch,
  }) as never

beforeEach(async () => {
  vi.resetAllMocks()
  await clearSmsVerifyTickets()
  mockReadUser.mockResolvedValue({ id: 'u1', teamName: '金卢比22' } as never)
  mockReadCard.mockResolvedValue(makeCard())
  mockReadQrFile.mockResolvedValue(null)
  mockUpdateCustomer.mockResolvedValue(undefined)
})

/** 每次提交都需要一枚短信验证通过后签发的一次性凭证 */
const ticket = async (userId = 'u1') => (await issueSmsVerifyTicket(userId)).verifyToken

describe('PaymentCardService', () => {
  it('读取卡片：contactName 映射为收款人名字，支付宝号码与双码一并返回', async () => {
    mockReadCard.mockResolvedValue(
      makeCard({ alipayQrFileId: 'file_a', wechatQrFileId: 'file_w' })
    )
    mockReadQrFile.mockImplementation(async (fileId: string) => {
      const fileName = fileId === 'file_a' ? 'qr_a.png' : 'qr_w.png'
      return { id: fileId, cardId: 'cust_1', fileName } as never
    })

    const view = await getPaymentCardOfUser('u1')

    expect(view).toMatchObject({
      teamName: '金卢比22',
      contactName: '张三',
      alipayAccount: '15903634400',
      cardNo: '',
      alipayQr: { fileId: 'file_a', url: '/uploads/qrcodes/qr_a.png' },
      wechatQr: { fileId: 'file_w', url: '/uploads/qrcodes/qr_w.png' },
    })
  })

  it('备注/卡号映射到 customers.cardNo，多行内容原样返回', async () => {
    mockReadCard.mockResolvedValue(makeCard({ cardNo: '张三\n工商银行\n6222 0000 1111 2222' }))

    const view = await getPaymentCardOfUser('u1')

    expect(view.cardNo).toBe('张三\n工商银行\n6222 0000 1111 2222')
  })

  it('保存时把收款人名字写入 customers.contactName，其余字段保持不变', async () => {
    await updatePaymentCardOfUser('u1', { contactName: '  李四  ', verifyToken: await ticket() })

    expect(mockUpdateCustomer).toHaveBeenCalledTimes(1)
    expect(mockUpdateCustomer).toHaveBeenCalledWith(
      'cust_1',
      {
        contactName: '李四',
        alipayAccount: '15903634400',
        cardNo: '',
        alipayQrFileId: '',
        wechatQrFileId: '',
      },
      {}
    )
  })

  it('保存时把备注/卡号写入 customers.cardNo，留空也能保存', async () => {
    await updatePaymentCardOfUser('u1', {
      cardNo: '张三\n工商银行\n6222 0000 1111 2222',
      verifyToken: await ticket(),
    })
    expect(mockUpdateCustomer).toHaveBeenLastCalledWith(
      'cust_1',
      expect.objectContaining({ cardNo: '张三\n工商银行\n6222 0000 1111 2222' }),
      {}
    )

    await updatePaymentCardOfUser('u1', { cardNo: '   ', verifyToken: await ticket() })
    expect(mockUpdateCustomer).toHaveBeenLastCalledWith(
      'cust_1',
      expect.objectContaining({ cardNo: '' }),
      {}
    )
  })

  it('备注/卡号超过 500 字符时拒绝保存', async () => {
    await expect(
      updatePaymentCardOfUser('u1', { cardNo: 'x'.repeat(501), verifyToken: await ticket() })
    ).rejects.toThrow('备注/卡号不能超过 500 个字符')
  })

  it('收款人名字超过 200 字符时拒绝保存', async () => {
    await expect(
      updatePaymentCardOfUser('u1', { contactName: 'x'.repeat(201), verifyToken: await ticket() })
    ).rejects.toThrow('收款人名字不能超过 200 个字符')
    expect(mockUpdateCustomer).not.toHaveBeenCalled()
  })

  it('未携带短信验证凭证时拒绝提交，不写库', async () => {
    await expect(
      updatePaymentCardOfUser('u1', { contactName: '李四' })
    ).rejects.toThrow('验证已失效，请重新验证后再提交')
    expect(mockUpdateCustomer).not.toHaveBeenCalled()
  })

  it('凭证只能使用一次，重复提交被拒', async () => {
    const token = await ticket()
    await updatePaymentCardOfUser('u1', { contactName: '李四', verifyToken: token })
    await expect(
      updatePaymentCardOfUser('u1', { contactName: '王五', verifyToken: token })
    ).rejects.toThrow('验证已失效，请重新验证后再提交')
    expect(mockUpdateCustomer).toHaveBeenCalledTimes(1)
  })

  it('凭证必须属于当前用户，他人凭证无效', async () => {
    await expect(
      updatePaymentCardOfUser('u1', { contactName: '李四', verifyToken: await ticket('u2') })
    ).rejects.toThrow('验证已失效，请重新验证后再提交')
    expect(mockUpdateCustomer).not.toHaveBeenCalled()
  })

  it('字段校验失败时不消费凭证，用户可修正后继续使用同一凭证提交', async () => {
    const token = await ticket()
    await expect(
      updatePaymentCardOfUser('u1', { alipayAccount: 'not-an-account', verifyToken: token })
    ).rejects.toThrow('请输入正确的支付宝账号（手机号或邮箱）')

    await updatePaymentCardOfUser('u1', { alipayAccount: 'lisi@example.com', verifyToken: token })
    expect(mockUpdateCustomer).toHaveBeenCalledTimes(1)
  })
})
