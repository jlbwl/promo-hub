/**
 * 渠道经理入驻申请控制器：
 * 公开提交（校验 + 失败清盘）、管理端列表（手机号脱敏）、审核留痕、证照鉴权下载。
 *
 * 说明：Vitest 只会 mock 测试文件直接 import 的 node 内置模块，
 * 源码里的 fs 调用拿到的是真实实现，因此这里用真实临时目录验证清盘与证照流式下载。
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { once } from 'node:events'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const fixture = vi.hoisted(() => ({
  dir: '',
  applications: [] as Record<string, unknown>[],
  managers: [] as Record<string, unknown>[],
}))

vi.mock('../../data/index.js', () => ({
  readManagerByPhone: vi.fn(
    async (phone: string) => fixture.managers.find((m) => m.phone === phone) || null
  ),
  findPendingManagerApplicationByPhone: vi.fn(
    async (phone: string) =>
      fixture.applications.find(
        (item) => item.phone === phone && item.status === 'pending'
      ) || null
  ),
  findManagerApplicationById: vi.fn(
    async (id: string) => fixture.applications.find((item) => item.id === id) || null
  ),
  // 进度查询取同一手机号最新一条申请
  findLatestManagerApplicationByPhone: vi.fn(async (phone: string) => {
    const matched = fixture.applications.filter((item) => item.phone === phone)
    return matched[matched.length - 1] || null
  }),
  insertManagerApplication: vi.fn(async (input: Record<string, unknown>) => {
    const row = {
      id: `ma_${fixture.applications.length + 1}`,
      ...input,
      teamName: String(input.teamName || ''),
      status: 'pending',
      rejectReason: '',
      handledBy: '',
      handledAt: null,
      managerId: '',
      createdAt: '2026-12-29 10:00:00',
      updatedAt: '2026-12-29 10:00:00',
    }
    fixture.applications.push(row)
    return row
  }),
  insertManager: vi.fn(),
  reviewManagerApplication: vi.fn(async (id: string, input: Record<string, unknown>) => {
    const row = fixture.applications.find((item) => item.id === id)
    if (!row || row.status !== 'pending') return false
    Object.assign(row, {
      status: input.status,
      rejectReason: input.rejectReason || '',
      handledBy: input.handledBy,
      managerId: input.managerId || '',
      handledAt: '2026-12-29 11:00:00',
    })
    return true
  }),
  listManagerApplications: vi.fn(async () => fixture.applications),
  countManagerApplications: vi.fn(async () => fixture.applications.length),
  countPendingManagerApplications: vi.fn(
    async () => fixture.applications.filter((item) => item.status === 'pending').length
  ),
}))

vi.mock('../../services/TeamNameService.js', () => ({
  ensureValidTeamName: (name: string) => String(name).trim(),
  withTeamNameReservation: async (
    _name: string,
    _ownerType: string,
    _ownerId: string,
    fn: (conn?: unknown) => Promise<unknown>
  ) => fn(undefined),
}))

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// 证照目录改用临时目录，避免单测在仓库里创建私有目录
vi.mock('../../utils/managerApplicationStorage.js', () => ({
  getManagerApplicationDocDir: () => fixture.dir,
  resolveManagerApplicationDocPath: (key: string) =>
    key && !key.includes('/') && !key.includes('..') ? join(fixture.dir, key) : null,
}))

vi.mock('../../utils/auditLog.js', () => ({ logAdminOperation: vi.fn() }))

import { logAdminOperation } from '../../utils/auditLog.js'
import {
  adminDownloadManagerApplicationDocument,
  adminListManagerApplications,
  adminReviewManagerApplication,
  publicManagerApplicationStatus,
  submitManagerApplication,
} from '../managerApplication.controller.js'

const mockLogAdminOperation = vi.mocked(logAdminOperation)

fixture.dir = mkdtempSync(join(tmpdir(), 'ma-controller-'))

afterAll(() => {
  rmSync(fixture.dir, { recursive: true, force: true })
})

const makeRes = () => {
  const res = {
    status: vi.fn(),
    json: vi.fn(),
    setHeader: vi.fn(),
    headersSent: false,
    end: vi.fn(),
  }
  res.status.mockReturnValue(res)
  return res as unknown as Response & typeof res
}

/** 下载走真实流：用 Writable 承接 pipe，可直接校验文件内容 */
const makeStreamRes = () => {
  const chunks: Buffer[] = []
  const writable = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(Buffer.from(chunk))
      callback()
    },
  })
  const res = writable as unknown as Writable & {
    status: ReturnType<typeof vi.fn>
    json: ReturnType<typeof vi.fn>
    setHeader: ReturnType<typeof vi.fn>
    headersSent: boolean
    chunks: Buffer[]
  }
  res.status = vi.fn(() => res)
  res.json = vi.fn()
  res.setHeader = vi.fn()
  res.headersSent = false
  res.chunks = chunks
  return res
}

const bodyOf = (res: { json: ReturnType<typeof vi.fn> }) =>
  res.json.mock.calls[0]?.[0] as {
    code?: number
    message?: string
    data?: Record<string, unknown> & { list?: Record<string, unknown>[]; total?: number }
  }

const uploadFile = (field: string) => ({
  fieldname: field,
  originalname: '营业执照.jpg',
  filename: 'stored_1.jpg',
  path: join(fixture.dir, 'stored_1.jpg'),
  mimetype: 'image/jpeg',
  size: 2048,
})

const seedUploadedFiles = (): void => {
  writeFileSync(join(fixture.dir, 'stored_1.jpg'), 'fake-image')
}

const submitReq = (options: { phone?: string; license?: boolean; idCard?: boolean } = {}): Request => {
  const files: Record<string, unknown[]> = {}
  if (options.license !== false) files.license = [uploadFile('license')]
  if (options.idCard !== false) files.idCard = [uploadFile('idCard')]
  return {
    body: { phone: options.phone ?? '13800138000', teamName: '' },
    files,
    params: {},
    query: {},
  } as unknown as Request
}

const adminReq = (overrides: Record<string, unknown> = {}): Request =>
  ({
    body: {},
    params: {},
    query: {},
    user: { id: 'admin_1', role: 'admin', phone: '13700137000', nickname: '审核员' },
    ...overrides,
  }) as unknown as Request

const seedApplication = (overrides: Record<string, unknown> = {}) => {
  const row = {
    id: 'ma_1',
    phone: '13800138000',
    licenseStorageKey: 'license.jpg',
    licenseFileName: '营业执照.jpg',
    licenseMime: 'image/jpeg',
    licenseSize: 1024,
    idCardStorageKey: 'idcard.jpg',
    idCardFileName: '身份证.jpg',
    idCardMime: 'image/jpeg',
    idCardSize: 1024,
    teamName: '新渠道',
    status: 'pending',
    rejectReason: '',
    handledBy: '',
    handledAt: null,
    managerId: '',
    createdAt: '2026-12-29 10:00:00',
    updatedAt: '2026-12-29 10:00:00',
    ...overrides,
  }
  fixture.applications.push(row)
  return row
}

beforeEach(() => {
  fixture.applications = []
  fixture.managers = []
  vi.clearAllMocks()
})

describe('submitManagerApplication', () => {
  it('手机号不合法时返回 400，并清理已落盘证照', async () => {
    seedUploadedFiles()
    const res = makeRes()
    await submitManagerApplication(submitReq({ phone: '123' }), res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(bodyOf(res).message).toBe('请输入正确的法人实名手机号')
    // 营业执照与身份证两个字段共用同一落盘路径，清理两次后文件不再存在
    expect(existsSync(join(fixture.dir, 'stored_1.jpg'))).toBe(false)
    expect(fixture.applications).toHaveLength(0)
  })

  it('缺少法人身份证头像页时返回 400 并清理已上传文件', async () => {
    seedUploadedFiles()
    const res = makeRes()
    await submitManagerApplication(submitReq({ idCard: false }), res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(bodyOf(res).message).toBe('请上传法人身份证头像页')
    expect(existsSync(join(fixture.dir, 'stored_1.jpg'))).toBe(false)
    expect(fixture.applications).toHaveLength(0)
  })

  it('重复提交同一手机号的待审核申请时返回 409 并清盘', async () => {
    seedApplication()
    seedUploadedFiles()
    const res = makeRes()
    await submitManagerApplication(submitReq(), res)

    expect(res.status).toHaveBeenCalledWith(409)
    expect(bodyOf(res).message).toBe('该手机号已有待审核的入驻申请，请等待审核结果')
    expect(existsSync(join(fixture.dir, 'stored_1.jpg'))).toBe(false)
    expect(fixture.applications).toHaveLength(1)
  })

  it('提交成功时保留证照且只写入存储文件名', async () => {
    seedUploadedFiles()
    const res = makeRes()
    await submitManagerApplication(submitReq(), res)

    expect(res.status).not.toHaveBeenCalled()
    expect(bodyOf(res).message).toBe('入驻申请已提交，请等待审核')
    expect(existsSync(join(fixture.dir, 'stored_1.jpg'))).toBe(true)
    expect(fixture.applications).toHaveLength(1)
    expect(fixture.applications[0]).toMatchObject({
      phone: '13800138000',
      licenseStorageKey: 'stored_1.jpg',
      status: 'pending',
    })
    // 不把磁盘路径写进数据库
    expect(String(fixture.applications[0].licenseStorageKey)).not.toContain('/')
  })
})

describe('publicManagerApplicationStatus', () => {
  const progressReq = (phone: string): Request =>
    ({ body: {}, params: {}, query: { phone } }) as unknown as Request

  it('手机号不合法时返回 400', async () => {
    const res = makeRes()
    await publicManagerApplicationStatus(progressReq('123'), res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(bodyOf(res).message).toBe('请输入正确的法人实名手机号')
  })

  it('无申请记录时返回 found=false，不泄露任何证照字段', async () => {
    const res = makeRes()
    await publicManagerApplicationStatus(progressReq('13900139000'), res)

    const data = bodyOf(res).data as Record<string, unknown>
    expect(data).toMatchObject({ found: false, status: 'none', phoneMasked: '139****9000' })
    expect(data).not.toHaveProperty('licenseStorageKey')
    expect(data).not.toHaveProperty('idCardStorageKey')
  })

  it('待审核与已驳回分别返回状态与驳回原因', async () => {
    seedApplication()
    const pending = makeRes()
    await publicManagerApplicationStatus(progressReq('13800138000'), pending)
    expect((bodyOf(pending).data as Record<string, unknown>).status).toBe('pending')

    seedApplication({
      id: 'ma_2',
      status: 'rejected',
      rejectReason: '证照不清晰',
      createdAt: '2026-12-29 12:00:00',
    })
    const rejected = makeRes()
    await publicManagerApplicationStatus(progressReq('13800138000'), rejected)
    expect(bodyOf(rejected).data).toMatchObject({ status: 'rejected', rejectReason: '证照不清晰' })
  })

  it('已有启用态渠道账号时返回已通过', async () => {
    fixture.managers.push({ id: 'm_1', phone: '13800138000', status: 'active', teamName: '新渠道' })
    const res = makeRes()
    await publicManagerApplicationStatus(progressReq('13800138000'), res)

    expect(bodyOf(res).data).toMatchObject({ found: true, status: 'approved', teamName: '新渠道' })
  })
})

describe('adminListManagerApplications', () => {
  it('列表只出脱敏手机号，不返回手机号原值与证照存储路径', async () => {
    seedApplication()
    seedApplication({ id: 'ma_2', phone: '13900139000', status: 'rejected' })

    const res = makeRes()
    await adminListManagerApplications(adminReq({ query: { page: '1', pageSize: '20' } }), res)

    const data = bodyOf(res).data as { list: Record<string, unknown>[]; total: number }
    expect(data.total).toBe(2)
    expect(data.list[0].phoneMasked).toBe('138****8000')
    expect(data.list[0]).not.toHaveProperty('phone')
    expect(data.list[0]).not.toHaveProperty('licenseStorageKey')
    expect(data.list[0]).not.toHaveProperty('idCardStorageKey')
  })
})

describe('adminReviewManagerApplication', () => {
  it('驳回未填原因时返回 400，申请保持待审核', async () => {
    seedApplication()
    const res = makeRes()
    await adminReviewManagerApplication(
      adminReq({ params: { id: 'ma_1' }, body: { action: 'reject', reason: '  ' } }),
      res
    )

    expect(res.status).toHaveBeenCalledWith(400)
    expect(bodyOf(res).message).toBe('请输入驳回原因')
    expect(fixture.applications[0].status).toBe('pending')
    expect(mockLogAdminOperation).not.toHaveBeenCalled()
  })

  it('驳回成功后记录原因，审计日志中的手机号已脱敏', async () => {
    seedApplication()
    const res = makeRes()
    await adminReviewManagerApplication(
      adminReq({ params: { id: 'ma_1' }, body: { action: 'reject', reason: '证照模糊' } }),
      res
    )

    expect(res.status).not.toHaveBeenCalled()
    expect(fixture.applications[0]).toMatchObject({
      status: 'rejected',
      rejectReason: '证照模糊',
    })

    const audit = mockLogAdminOperation.mock.calls[0]?.[1] as {
      detail?: string
      targetName?: string
    }
    expect(audit.detail).toContain('138****8000')
    expect(audit.detail).not.toContain('13800138000')
  })
})

describe('adminDownloadManagerApplicationDocument', () => {
  it('证照类型非法时返回 400，不读取文件', async () => {
    seedApplication()
    const res = makeRes()
    await adminDownloadManagerApplicationDocument(
      adminReq({ params: { id: 'ma_1', kind: 'other' } }),
      res
    )

    expect(res.status).toHaveBeenCalledWith(400)
  })

  it('申请不存在时返回 404', async () => {
    const res = makeRes()
    await adminDownloadManagerApplicationDocument(
      adminReq({ params: { id: 'missing', kind: 'license' } }),
      res
    )

    expect(res.status).toHaveBeenCalledWith(404)
    expect(bodyOf(res).message).toBe('入驻申请不存在')
  })

  it('文件缺失时返回 404，不暴露存储路径', async () => {
    seedApplication({ idCardStorageKey: 'not-exist.jpg' })
    const res = makeRes()
    await adminDownloadManagerApplicationDocument(
      adminReq({ params: { id: 'ma_1', kind: 'idcard' } }),
      res
    )

    expect(res.status).toHaveBeenCalledWith(404)
    expect(bodyOf(res).message).toBe('证照文件不存在')
    expect(JSON.stringify(bodyOf(res))).not.toContain(fixture.dir)
  })

  it('校验通过后以附件流式下载，响应头不包含磁盘路径', async () => {
    seedApplication()
    writeFileSync(join(fixture.dir, 'idcard.jpg'), 'idcard-bytes')

    const res = makeStreamRes()
    const finished = once(res, 'finish')
    await adminDownloadManagerApplicationDocument(
      adminReq({ params: { id: 'ma_1', kind: 'idcard' } }),
      res
    )
    await finished

    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/jpeg')
    const disposition = res.setHeader.mock.calls.find(
      (call) => call[0] === 'Content-Disposition'
    )?.[1] as string
    expect(disposition).toContain('attachment')
    expect(disposition).not.toContain(fixture.dir)
    expect(Buffer.concat(res.chunks).toString()).toBe('idcard-bytes')
  })
})
