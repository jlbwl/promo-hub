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

beforeEach(() => {
  vi.resetAllMocks()
  mockReadUser.mockResolvedValue({ id: 'u1', teamName: '金卢比22' } as never)
  mockReadCard.mockResolvedValue(makeCard())
  mockReadQrFile.mockResolvedValue(null)
  mockUpdateCustomer.mockResolvedValue(undefined)
})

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
      alipayQr: { fileId: 'file_a', url: '/uploads/qrcodes/qr_a.png' },
      wechatQr: { fileId: 'file_w', url: '/uploads/qrcodes/qr_w.png' },
    })
  })

  it('保存时把收款人名字写入 customers.contactName，其余字段保持不变', async () => {
    await updatePaymentCardOfUser('u1', { contactName: '  李四  ' })

    expect(mockUpdateCustomer).toHaveBeenCalledTimes(1)
    expect(mockUpdateCustomer).toHaveBeenCalledWith(
      'cust_1',
      {
        contactName: '李四',
        alipayAccount: '15903634400',
        alipayQrFileId: '',
        wechatQrFileId: '',
      },
      {}
    )
  })

  it('收款人名字超过 200 字符时拒绝保存', async () => {
    await expect(
      updatePaymentCardOfUser('u1', { contactName: 'x'.repeat(201) })
    ).rejects.toThrow('收款人名字不能超过 200 个字符')
    expect(mockUpdateCustomer).not.toHaveBeenCalled()
  })
})
