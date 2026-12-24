/**
 * 结算凭证上传：multipart 中文文件名解码回归
 *
 * busboy 默认按 latin1 解码 multipart filename，5 个凭证上传入口都必须把
 * originalname 还原为 UTF-8 后再入库（fileName 字段会展示给管理员与经理）。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Request, Response } from 'express'

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), logError: vi.fn() }
}))
vi.mock('../../utils/auditLog.js', () => ({ logAdminOperation: vi.fn() }))
vi.mock('../../data/index.js', () => ({
  readAdminById: vi.fn(async () => ({ id: 'a1', name: '管理员甲', status: 'active' }))
}))
vi.mock('../../utils/settlementVoucherStorage.js', () => ({
  resolveSettlementVoucherPath: vi.fn(() => '')
}))
vi.mock('../../services/SettlementService.js', () => ({
  settlementService: {
    uploadTeamTailSettlementVoucher: vi.fn(),
    uploadTeamTailSharedVoucher: vi.fn(),
    uploadVoucher: vi.fn()
  }
}))
vi.mock('../../services/index.js', () => ({
  commissionSettlementService: { uploadSettlementVoucher: vi.fn() }
}))
vi.mock('../../services/PlatformReceiptService.js', () => ({
  platformReceiptService: { uploadVoucher: vi.fn() }
}))

import { settlementService } from '../../services/SettlementService.js'
import { commissionSettlementService } from '../../services/index.js'
import { platformReceiptService } from '../../services/PlatformReceiptService.js'
import {
  uploadSettlementVoucher,
  uploadTeamTailSettlementVoucher,
  uploadTeamTailSharedVoucher
} from '../settlement.controller.js'
import { uploadCommissionVoucher } from '../commissionSettlement.controller.js'
import { uploadPlatformReceiptVoucher } from '../platformReceipt.controller.js'

/** 浏览器侧真实中文文件名 */
const REAL_NAME = '结算凭证-张三-2026年12月.pdf'
/** busboy 按 latin1 解码后的乱码（线上现象） */
const MANGLED_NAME = Buffer.from(REAL_NAME, 'utf8').toString('latin1')

const workDir = mkdtempSync(join(tmpdir(), 'voucher-name-'))
let sequence = 0

function makeFile() {
  const filePath = join(workDir, `voucher-${sequence += 1}.pdf`)
  writeFileSync(filePath, '%PDF-1.4')
  return {
    path: filePath,
    filename: `voucher-${sequence}.pdf`,
    originalname: MANGLED_NAME,
    mimetype: 'application/pdf',
    size: 8
  }
}

function makeReq(body: Record<string, unknown> = {}): Request {
  return {
    params: { id: 's_1' },
    body,
    user: { id: 'a1', role: 'admin', nickname: '管理员甲' },
    ip: '127.0.0.1',
    headers: { 'user-agent': 'vitest' },
    file: makeFile()
  } as unknown as Request
}

function makeRes(): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    setHeader: vi.fn()
  } as unknown as Response
}

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true })
})

describe('结算凭证上传：中文文件名解码', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(settlementService.uploadTeamTailSettlementVoucher).mockResolvedValue({
      reused: false,
      voucher: { id: 'v1' }
    } as never)
    vi.mocked(settlementService.uploadVoucher).mockResolvedValue({
      reused: false,
      voucher: { id: 'v1' }
    } as never)
    vi.mocked(settlementService.uploadTeamTailSharedVoucher).mockResolvedValue({
      insertedCount: 1,
      items: [{ id: 'v1' }]
    } as never)
    vi.mocked(commissionSettlementService.uploadSettlementVoucher).mockResolvedValue({
      reused: false,
      voucher: { id: 'v1' }
    } as never)
    vi.mocked(platformReceiptService.uploadVoucher).mockResolvedValue({
      reused: false,
      voucher: { id: 'v1' }
    } as never)
  })

  it('原始 originalname 是 latin1 乱码（根因证据）', () => {
    const req = makeReq()
    expect(req.file?.originalname).toBe(MANGLED_NAME)
    expect(req.file?.originalname).not.toBe(REAL_NAME)
  })

  it('团队尾款结算单凭证入库文件名为正确中文', async () => {
    await uploadTeamTailSettlementVoucher(makeReq(), makeRes())
    expect(settlementService.uploadTeamTailSettlementVoucher).toHaveBeenCalledWith(
      's_1',
      expect.objectContaining({ fileName: REAL_NAME }),
      expect.anything()
    )
  })

  it('团队尾款批量共用凭证入库文件名为正确中文', async () => {
    await uploadTeamTailSharedVoucher(makeReq({ ids: ['s_1'] }), makeRes())
    expect(settlementService.uploadTeamTailSharedVoucher).toHaveBeenCalledWith(
      's_1',
      ['s_1'],
      expect.objectContaining({ fileName: REAL_NAME }),
      expect.anything()
    )
  })

  it('订单结算凭证入库文件名为正确中文', async () => {
    await uploadSettlementVoucher(makeReq(), makeRes())
    expect(settlementService.uploadVoucher).toHaveBeenCalledWith(
      's_1',
      expect.objectContaining({ fileName: REAL_NAME }),
      expect.anything()
    )
  })

  it('佣金结算凭证入库文件名为正确中文', async () => {
    await uploadCommissionVoucher(makeReq(), makeRes())
    expect(commissionSettlementService.uploadSettlementVoucher).toHaveBeenCalledWith(
      's_1',
      expect.objectContaining({ fileName: REAL_NAME }),
      expect.anything()
    )
  })

  it('平台收款凭证入库文件名为正确中文', async () => {
    await uploadPlatformReceiptVoucher(makeReq(), makeRes())
    expect(platformReceiptService.uploadVoucher).toHaveBeenCalledWith(
      's_1',
      expect.objectContaining({ fileName: REAL_NAME }),
      expect.anything()
    )
  })
})
