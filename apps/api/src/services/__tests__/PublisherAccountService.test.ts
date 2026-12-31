import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMock = vi.hoisted(() => ({
  readPublisherProfileByUserId: vi.fn(),
  readPublisherProfileByManagerId: vi.fn(),
  readManager: vi.fn(),
  readPublisherQuota: vi.fn(async () => 1),
  countManagerProducts: vi.fn(async () => 0),
  queryOne: vi.fn(async () => null),
  insertPublisherProfile: vi.fn(async () => undefined),
  updatePublisherProfileStatus: vi.fn(async () => undefined),
}))

const txMock = vi.hoisted(() => ({
  queries: [] as Array<{ sql: string; params: unknown[] }>,
  conn: { query: vi.fn() },
  withTransaction: vi.fn(),
}))

const cacheMock = vi.hoisted(() => ({
  set: vi.fn(async () => undefined),
  get: vi.fn(async () => null),
  delete: vi.fn(async () => undefined),
}))

vi.mock('../../data/index.js', () => dataMock)
vi.mock('../../db.js', () => ({ withTransaction: txMock.withTransaction }))
vi.mock('../cache/index.js', () => ({ getCacheService: vi.fn(() => cacheMock) }))
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { publisherAccountService } from '../PublisherAccountService.js'

const profile = {
  userId: 'u1',
  managerId: 'm1',
  status: 'active',
  quota: 1,
  source: 'apply',
  enabledAt: '2026-12-31 10:00:00',
  disabledAt: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  txMock.queries = []
  txMock.conn.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    txMock.queries.push({ sql: String(sql), params })
    return [{ affectedRows: 1 }]
  })
  txMock.withTransaction.mockImplementation(async (fn: (conn: unknown) => unknown) => fn(txMock.conn))
  dataMock.readPublisherProfileByUserId.mockResolvedValue(null)
  dataMock.readPublisherProfileByManagerId.mockResolvedValue(null)
  dataMock.readManager.mockResolvedValue({ id: 'm1', status: 'active', accountType: 'publisher' })
  dataMock.readPublisherQuota.mockResolvedValue(1)
  dataMock.countManagerProducts.mockResolvedValue(0)
  dataMock.queryOne.mockResolvedValue(null)
})

describe('PublisherAccountService.getSelf', () => {
  it('未开通：返回 none，不暴露任何 managerId', async () => {
    const result = await publisherAccountService.getSelf('u1')

    expect(result).toMatchObject({ status: 'none', managerId: '', quota: 1, productCount: 0 })
  })

  it('已开通：返回名额、产品数与唯一产品', async () => {
    dataMock.readPublisherProfileByUserId.mockResolvedValue(profile)
    dataMock.countManagerProducts.mockResolvedValue(1)
    dataMock.queryOne.mockResolvedValue({ id: 'p1', title: '放单品', status: 'draft' })

    const result = await publisherAccountService.getSelf('u1')

    expect(result).toMatchObject({
      status: 'active',
      managerId: 'm1',
      quota: 1,
      productCount: 1,
      product: { id: 'p1', title: '放单品', status: 'draft' },
    })
  })

  it('账号被停用：档案 active 但 manager 非 active 也返回 disabled', async () => {
    dataMock.readPublisherProfileByUserId.mockResolvedValue(profile)
    dataMock.readManager.mockResolvedValue({ id: 'm1', status: 'inactive', accountType: 'publisher' })

    const result = await publisherAccountService.getSelf('u1')

    expect(result.status).toBe('disabled')
  })
})

describe('PublisherAccountService.issueWorkbenchTicket', () => {
  it('未开通或已停用：直接 400，不签发票据', async () => {
    await expect(publisherAccountService.issueWorkbenchTicket('u1')).rejects.toMatchObject({
      statusCode: 400,
    })
    expect(cacheMock.set).not.toHaveBeenCalled()
  })

  it('已开通：签发 60 秒一次性票据，载荷带 userId/managerId/scope=publisher', async () => {
    dataMock.readPublisherProfileByUserId.mockResolvedValue(profile)

    const result = await publisherAccountService.issueWorkbenchTicket('u1')

    expect(result.expiresIn).toBe(60)
    expect(result.ticket).toMatch(/^[a-f0-9]{48}$/)
    expect(cacheMock.set).toHaveBeenCalledWith(
      `manager_impersonate:${result.ticket}`,
      expect.objectContaining({ managerId: 'm1', userId: 'u1', scope: 'publisher' }),
      60
    )
  })

  it('账号类型不是 publisher：拒绝签发', async () => {
    dataMock.readPublisherProfileByUserId.mockResolvedValue(profile)
    dataMock.readManager.mockResolvedValue({ id: 'm1', status: 'active', accountType: 'manager' })

    await expect(publisherAccountService.issueWorkbenchTicket('u1')).rejects.toMatchObject({
      statusCode: 400,
    })
  })
})

describe('PublisherAccountService 停用联动', () => {
  it('停用：manager 置 inactive + 产品下架 + 档案 disabled（同一事务）', async () => {
    dataMock.readPublisherProfileByManagerId.mockResolvedValue(profile)

    const result = await publisherAccountService.setStatusByManagerId('m1', 'disabled')

    expect(result).toEqual({ managerId: 'm1', status: 'disabled' })
    const sqls = txMock.queries.map((item) => item.sql)
    expect(sqls.some((sql) => sql.includes('UPDATE managers SET status'))).toBe(true)
    expect(sqls.some((sql) => sql.includes("status = 'offline'"))).toBe(true)
    expect(dataMock.updatePublisherProfileStatus).toHaveBeenCalledWith('m1', 'disabled', txMock.conn)
  })

  it('非放单者账号：拒绝走放单资格启停', async () => {
    dataMock.readPublisherProfileByManagerId.mockResolvedValue(profile)
    dataMock.readManager.mockResolvedValue({ id: 'm1', status: 'active', accountType: 'manager' })

    await expect(
      publisherAccountService.setStatusByManagerId('m1', 'disabled')
    ).rejects.toMatchObject({ statusCode: 409 })
  })

  it('用户停用联动：档案 active 时停用并返回 true；用户恢复不自动恢复放单资格', async () => {
    dataMock.readPublisherProfileByUserId.mockResolvedValue(profile)

    await expect(publisherAccountService.syncUserStatus('u1', 'disabled')).resolves.toBe(true)
    expect(dataMock.updatePublisherProfileStatus).toHaveBeenCalledWith('m1', 'disabled', txMock.conn)

    await expect(publisherAccountService.syncUserStatus('u1', 'active')).resolves.toBe(false)
  })

  it('用户无放单档案：联动静默跳过', async () => {
    await expect(publisherAccountService.syncUserStatus('u1', 'disabled')).resolves.toBe(false)
    expect(txMock.withTransaction).not.toHaveBeenCalled()
  })
})
