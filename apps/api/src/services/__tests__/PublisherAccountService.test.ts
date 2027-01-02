import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMock = vi.hoisted(() => ({
  readPublisherProfileByUserId: vi.fn(),
  readPublisherProfileByManagerId: vi.fn(),
  readManager: vi.fn(),
  readManagerAccountType: vi.fn(async () => 'publisher'),
  readManagerByPhone: vi.fn(),
  readUser: vi.fn(),
  readPublisherQuota: vi.fn(async () => 1),
  countManagerProducts: vi.fn(async () => 0),
  queryOne: vi.fn(async () => null),
  insertManager: vi.fn(async () => undefined),
  insertPublisherProfile: vi.fn(async () => undefined),
  insertManagerApplicationTx: vi.fn(async () => 'ma_1'),
  reviewManagerApplication: vi.fn(async () => true),
  updatePublisherProfileStatus: vi.fn(async () => undefined),
  listPublisherProfilesForAdmin: vi.fn(async () => []),
  countPublisherProfilesForAdmin: vi.fn(async () => 0),
  listPublisherProductsByManagerIds: vi.fn(async () => []),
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
  dataMock.readManagerByPhone.mockResolvedValue(null)
  dataMock.readUser.mockResolvedValue({
    id: 'u1',
    phone: '13800138000',
    status: 'active',
    teamName: '金卢比3503',
  })
  dataMock.insertManagerApplicationTx.mockResolvedValue('ma_1')
  dataMock.reviewManagerApplication.mockResolvedValue(true)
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

  it('停用后入口不可达（签票 400），恢复后重新可签票', async () => {
    dataMock.readPublisherProfileByUserId.mockResolvedValue({ ...profile, status: 'disabled' })

    await expect(publisherAccountService.issueWorkbenchTicket('u1')).rejects.toMatchObject({
      statusCode: 400,
    })

    dataMock.readPublisherProfileByUserId.mockResolvedValue(profile)
    dataMock.readManager.mockResolvedValue({ id: 'm1', status: 'active', accountType: 'publisher' })

    await expect(publisherAccountService.issueWorkbenchTicket('u1')).resolves.toMatchObject({
      expiresIn: 60,
    })
  })
})

describe('PublisherAccountService.openForUser（后台一键开通）', () => {
  it('用户不存在：404，且不写任何账号/档案/审核记录', async () => {
    dataMock.readUser.mockResolvedValue(null)

    await expect(
      publisherAccountService.openForUser({
        userId: 'u_missing',
        remark: '已核验营业执照与法人身份',
        handledBy: '管理员A',
      })
    ).rejects.toMatchObject({ statusCode: 404 })

    expect(txMock.withTransaction).not.toHaveBeenCalled()
  })

  it('用户已停用：400，不开通', async () => {
    dataMock.readUser.mockResolvedValue({ id: 'u1', phone: '13800138000', status: 'disabled' })

    await expect(
      publisherAccountService.openForUser({
        userId: 'u1',
        remark: '已核验营业执照与法人身份',
        handledBy: '管理员A',
      })
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(txMock.withTransaction).not.toHaveBeenCalled()
  })

  it('核验备注为空：400，不创建任何账号/档案/审核记录', async () => {
    await expect(
      publisherAccountService.openForUser({ userId: 'u1', remark: '   ', handledBy: '管理员A' })
    ).rejects.toMatchObject({ statusCode: 400, message: '请填写核验备注' })

    expect(txMock.withTransaction).not.toHaveBeenCalled()
  })

  it('重复开通：409，提示无需重复开通', async () => {
    dataMock.readPublisherProfileByUserId.mockResolvedValue(profile)

    await expect(
      publisherAccountService.openForUser({
        userId: 'u1',
        remark: '已核验营业执照与法人身份',
        handledBy: '管理员A',
      })
    ).rejects.toMatchObject({ statusCode: 409, message: '该用户已开通放单资格，无需重复开通' })
    expect(txMock.withTransaction).not.toHaveBeenCalled()
  })

  it('手机号已有经理账号：409，不创建第二个账号', async () => {
    dataMock.readManagerByPhone.mockResolvedValue({ id: 'm_exist' })

    await expect(
      publisherAccountService.openForUser({
        userId: 'u1',
        remark: '已核验营业执照与法人身份',
        handledBy: '管理员A',
      })
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(txMock.withTransaction).not.toHaveBeenCalled()
  })

  it('成功：账号 + 档案 + 审核记录同一事务落库，审核记录置 approved 并带审核人与核验备注', async () => {
    const result = await publisherAccountService.openForUser({
      userId: 'u1',
      remark: '已核验营业执照与法人身份',
      handledBy: '管理员A',
    })

    expect(result.userId).toBe('u1')
    expect(result.applicationId).toBe('ma_1')
    expect(result.phone).toBe('13800138000')

    // 账号：团队放单子类型、teamName 置空、手机号沿用用户账号
    expect(dataMock.insertManager).toHaveBeenCalledWith(
      expect.objectContaining({
        id: result.managerId,
        username: '团队渠道_金卢比3503',
        name: '团队渠道_金卢比3503',
        phone: '13800138000',
        teamName: '',
        password: '',
        accountType: 'publisher',
        status: 'active',
      }),
      txMock.conn
    )
    // 档案：source=manual 区分后台开通与入驻申请
    expect(dataMock.insertPublisherProfile).toHaveBeenCalledWith(
      { userId: 'u1', managerId: result.managerId, source: 'manual' },
      txMock.conn
    )
    // 审核记录：同一套入驻审核留痕（accountType=publisher、无证照）
    expect(dataMock.insertManagerApplicationTx).toHaveBeenCalledWith(
      txMock.conn,
      expect.objectContaining({
        phone: '13800138000',
        accountType: 'publisher',
        licenseStorageKey: '',
        idCardStorageKey: '',
      })
    )
    expect(dataMock.reviewManagerApplication).toHaveBeenCalledWith(
      'ma_1',
      {
        status: 'approved',
        reviewRemark: '已核验营业执照与法人身份',
        handledBy: '管理员A',
        managerId: result.managerId,
      },
      txMock.conn
    )
  })

  it('并发重复开通撞唯一键：映射为 409', async () => {
    dataMock.insertManager.mockRejectedValue(
      Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' })
    )

    await expect(
      publisherAccountService.openForUser({
        userId: 'u1',
        remark: '已核验营业执照与法人身份',
        handledBy: '管理员A',
      })
    ).rejects.toMatchObject({ statusCode: 409 })
  })

  it('审核记录更新失败（被并发处理）：409，不返回成功', async () => {
    dataMock.reviewManagerApplication.mockResolvedValue(false)

    await expect(
      publisherAccountService.openForUser({
        userId: 'u1',
        remark: '已核验营业执照与法人身份',
        handledBy: '管理员A',
      })
    ).rejects.toMatchObject({ statusCode: 409 })
  })
})

describe('PublisherAccountService.getManagerQuota（新建产品按钮禁用口径）', () => {
  it('团队放单已占满名额：canCreate=false，remaining=0（不为负）', async () => {
    dataMock.readManagerAccountType.mockResolvedValue('publisher')
    dataMock.readPublisherQuota.mockResolvedValue(1)
    dataMock.countManagerProducts.mockResolvedValue(1)

    await expect(publisherAccountService.getManagerQuota('m1')).resolves.toEqual({
      accountType: 'publisher',
      quota: 1,
      productCount: 1,
      remaining: 0,
      canCreate: false,
    })
  })

  it('团队放单名额未占满：canCreate=true，剩余名额来自服务端配额', async () => {
    dataMock.readManagerAccountType.mockResolvedValue('publisher')
    dataMock.readPublisherQuota.mockResolvedValue(2)
    dataMock.countManagerProducts.mockResolvedValue(1)

    await expect(publisherAccountService.getManagerQuota('m1')).resolves.toEqual({
      accountType: 'publisher',
      quota: 2,
      productCount: 1,
      remaining: 1,
      canCreate: true,
    })
  })

  it('普通渠道经理不受名额限制：canCreate=true，且不读放单配额', async () => {
    dataMock.readManagerAccountType.mockResolvedValue('manager')
    dataMock.countManagerProducts.mockResolvedValue(9)

    await expect(publisherAccountService.getManagerQuota('m1')).resolves.toEqual({
      accountType: 'manager',
      quota: 0,
      productCount: 9,
      remaining: 0,
      canCreate: true,
    })
    expect(dataMock.readPublisherQuota).not.toHaveBeenCalled()
  })
})

describe('PublisherAccountService.listPublishers（管理端列表）', () => {
  it('手机号脱敏、来源/开通时间/状态口径与名下产品归属', async () => {
    dataMock.listPublisherProfilesForAdmin.mockResolvedValue([
      {
        userId: 'u1',
        managerId: 'm1',
        phone: '13800138000',
        managerName: '团队放单1',
        managerStatus: 'active',
        profileStatus: 'active',
        source: 'apply',
        enabledAt: '2026-12-30 10:00:00',
        disabledAt: null,
        openedAt: '2026-12-29 09:00:00',
        userTeamName: '团队A',
      },
      {
        userId: 'u2',
        managerId: 'm2',
        phone: '13900139000',
        managerName: '团队放单2',
        managerStatus: 'inactive',
        profileStatus: 'disabled',
        source: 'manual',
        enabledAt: null,
        disabledAt: '2026-12-31 09:00:00',
        openedAt: '2026-12-31 08:00:00',
        userTeamName: '',
      },
    ])
    dataMock.countPublisherProfilesForAdmin.mockResolvedValue(2)
    dataMock.listPublisherProductsByManagerIds.mockResolvedValue([
      { id: 'p1', managerId: 'm1', title: '放单品', status: 'published' },
    ])

    const result = await publisherAccountService.listPublishers({ page: 1, pageSize: 20 })

    expect(result.total).toBe(2)
    expect(result.list[0]).toMatchObject({
      managerId: 'm1',
      userId: 'u1',
      phoneMasked: '138****8000',
      userName: '团队A',
      source: 'apply',
      openedAt: '2026-12-29 09:00:00',
      enabledAt: '2026-12-30 10:00:00',
      status: 'active',
      products: [{ id: 'p1', title: '放单品', status: 'published' }],
    })
    // 档案 disabled + 账号 inactive：任一侧停用即展示已停用；无团队名时回退经理名
    expect(result.list[1]).toMatchObject({
      managerId: 'm2',
      phoneMasked: '139****9000',
      userName: '团队放单2',
      source: 'manual',
      status: 'disabled',
      products: [],
    })
    expect(dataMock.listPublisherProductsByManagerIds).toHaveBeenCalledWith(['m1', 'm2'])
  })

  it('分页按 page/pageSize 换算成 limit/offset；空页不查产品', async () => {
    dataMock.countPublisherProfilesForAdmin.mockResolvedValue(30)
    dataMock.listPublisherProfilesForAdmin.mockResolvedValue([])

    const result = await publisherAccountService.listPublishers({ page: 3, pageSize: 10 })

    expect(dataMock.listPublisherProfilesForAdmin).toHaveBeenCalledWith({ limit: 10, offset: 20 })
    expect(result).toEqual({ list: [], total: 30 })
    expect(dataMock.listPublisherProductsByManagerIds).toHaveBeenCalledWith([])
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

  it('非团队放单账号：拒绝走放单资格启停', async () => {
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
