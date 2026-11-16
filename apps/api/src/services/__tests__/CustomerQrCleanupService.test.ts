import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  deletePaymentQrFileRecord,
  isPaymentQrFileReferencedByOtherCard,
  isQrCodeUrlReferencedByOtherCard,
  readPaymentQrFile,
} from '../../data/index.js'
import logger from '../../utils/logger.js'
import { QRCODE_DIR } from '../../utils/qrcodeStorage.js'
import { cleanupCustomerQrFiles } from '../CustomerQrCleanupService.js'
import type { CustomerRecord } from '../../data/index.js'

vi.mock('../../data/index.js', () => ({
  readPaymentQrFile: vi.fn(),
  isPaymentQrFileReferencedByOtherCard: vi.fn(),
  isQrCodeUrlReferencedByOtherCard: vi.fn(),
  deletePaymentQrFileRecord: vi.fn(),
}))

vi.mock('../../utils/qrcodeStorage.js', () => ({ QRCODE_DIR: '/tmp/promo-qr-cleanup-test' }))

vi.mock('../../utils/logger.js', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

const mockReadPaymentQrFile = vi.mocked(readPaymentQrFile)
const mockIsFileReferenced = vi.mocked(isPaymentQrFileReferencedByOtherCard)
const mockIsUrlReferenced = vi.mocked(isQrCodeUrlReferencedByOtherCard)
const mockDeleteRecord = vi.mocked(deletePaymentQrFileRecord)
const mockWarn = vi.mocked(logger.warn)

const makeCard = (overrides: Partial<CustomerRecord> = {}): CustomerRecord =>
  ({
    id: 'cust_1',
    groupName: '测试团队',
    alipayQrFileId: 'file_a',
    wechatQrFileId: 'file_w',
    qrCodeUrl: '/uploads/qrcodes/qr_old.png',
    ...overrides,
  }) as CustomerRecord

const touch = (fileName: string) => writeFileSync(join(QRCODE_DIR, fileName), 'png')

beforeEach(() => {
  vi.clearAllMocks()
  rmSync(QRCODE_DIR, { recursive: true, force: true })
  mkdirSync(QRCODE_DIR, { recursive: true })
  mockIsFileReferenced.mockResolvedValue(false)
  mockIsUrlReferenced.mockResolvedValue(false)
  mockReadPaymentQrFile.mockImplementation(async (id: string) => ({
    id,
    cardId: 'cust_1',
    type: id === 'file_a' ? 'alipay' : 'wechat',
    fileName: `${id}.png`,
    mime: 'image/png',
    size: 1024,
    uploadedBy: 'admin',
    createdAt: '2026-11-01 00:00:00',
    deletedAt: null,
  }))
})

afterEach(() => {
  rmSync(QRCODE_DIR, { recursive: true, force: true })
})

describe('cleanupCustomerQrFiles', () => {
  it('删除卡片时清理支付宝码、微信码与历史公开收款码文件', async () => {
    touch('file_a.png')
    touch('file_w.png')
    touch('qr_old.png')

    await cleanupCustomerQrFiles(makeCard())

    expect(mockDeleteRecord).toHaveBeenCalledWith('file_a')
    expect(mockDeleteRecord).toHaveBeenCalledWith('file_w')
    expect(existsSync(join(QRCODE_DIR, 'file_a.png'))).toBe(false)
    expect(existsSync(join(QRCODE_DIR, 'file_w.png'))).toBe(false)
    expect(existsSync(join(QRCODE_DIR, 'qr_old.png'))).toBe(false)
  })

  it('文件仍被其他卡片引用时跳过删除', async () => {
    touch('file_a.png')
    touch('file_w.png')
    touch('qr_old.png')
    mockIsFileReferenced.mockImplementation(async (fileId: string) => fileId === 'file_a')
    mockIsUrlReferenced.mockResolvedValue(true)

    await cleanupCustomerQrFiles(makeCard())

    expect(mockDeleteRecord).toHaveBeenCalledTimes(1)
    expect(mockDeleteRecord).toHaveBeenCalledWith('file_w')
    expect(existsSync(join(QRCODE_DIR, 'file_a.png'))).toBe(true)
    expect(existsSync(join(QRCODE_DIR, 'qr_old.png'))).toBe(true)
    expect(existsSync(join(QRCODE_DIR, 'file_w.png'))).toBe(false)
  })

  it('文件记录不属于该卡时不删除，避免误删他人文件', async () => {
    touch('file_a.png')
    touch('file_w.png')
    touch('qr_old.png')
    mockReadPaymentQrFile.mockImplementation(async (id: string) => ({
      id,
      cardId: 'cust_other',
      type: 'alipay',
      fileName: `${id}.png`,
      mime: 'image/png',
      size: 1024,
      uploadedBy: 'admin',
      createdAt: '2026-11-01 00:00:00',
      deletedAt: null,
    }))

    await cleanupCustomerQrFiles(makeCard())

    expect(mockDeleteRecord).not.toHaveBeenCalled()
    expect(existsSync(join(QRCODE_DIR, 'file_a.png'))).toBe(true)
    expect(existsSync(join(QRCODE_DIR, 'file_w.png'))).toBe(true)
    // 只清理属于本卡的历史公开收款码
    expect(existsSync(join(QRCODE_DIR, 'qr_old.png'))).toBe(false)
  })

  it('文件不存在时静默跳过，删除失败只记 WARN 不抛错', async () => {
    // 用目录占位，unlink 会失败（非 ENOENT），验证不影响整体清理
    mkdirSync(join(QRCODE_DIR, 'file_w.png'))

    await expect(cleanupCustomerQrFiles(makeCard())).resolves.toBeUndefined()

    expect(mockWarn).toHaveBeenCalledTimes(1)
    expect(mockWarn).toHaveBeenCalledWith(
      '[PaymentCard] 删除收款码文件失败',
      expect.objectContaining({ customerId: 'cust_1', fileName: 'file_w.png' })
    )
  })

  it('文件记录里的文件名不合法时不下发删除动作', async () => {
    mockReadPaymentQrFile.mockImplementation(async (id: string) => ({
      id,
      cardId: 'cust_1',
      type: 'alipay',
      fileName: '../secret.png',
      mime: 'image/png',
      size: 1024,
      uploadedBy: 'admin',
      createdAt: '2026-11-01 00:00:00',
      deletedAt: null,
    }))

    await cleanupCustomerQrFiles(
      makeCard({ alipayQrFileId: 'file_a', wechatQrFileId: '', qrCodeUrl: '' })
    )

    expect(mockDeleteRecord).not.toHaveBeenCalled()
    expect(mockWarn).toHaveBeenCalledWith(
      '[PaymentCard] 收款码文件名不合法，跳过删除',
      expect.objectContaining({ customerId: 'cust_1', fileName: '../secret.png' })
    )
  })
})
