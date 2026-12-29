import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMock = vi.hoisted(() => ({
  readManagerByPhone: vi.fn(),
  findPendingManagerApplicationByPhone: vi.fn(),
  findLatestManagerApplicationByPhone: vi.fn(),
  findManagerApplicationById: vi.fn(),
  insertManagerApplication: vi.fn(),
  insertManager: vi.fn(),
  reviewManagerApplication: vi.fn(),
  listManagerApplications: vi.fn(),
  countManagerApplications: vi.fn(),
  countPendingManagerApplications: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMock)

// 团队名称唯一性：单测只验证「占名 → 建号 → 改申请状态」在同一事务回调内完成
vi.mock('../TeamNameService.js', () => ({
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

import { managerApplicationService } from '../ManagerApplicationService.js'

const pendingApplication = {
  id: 'ma_1_abcd1234',
  phone: '13800138000',
  licenseStorageKey: 'license_1.jpg',
  licenseFileName: '营业执照.jpg',
  licenseMime: 'image/jpeg',
  licenseSize: 1024,
  idCardStorageKey: 'idcard_1.jpg',
  idCardFileName: '身份证.jpg',
  idCardMime: 'image/jpeg',
  idCardSize: 1024,
  teamName: '',
  status: 'pending',
  rejectReason: '',
  handledBy: '',
  handledAt: null,
  managerId: '',
  createdAt: '2026-12-29 10:00:00',
  updatedAt: '2026-12-29 10:00:00',
}

const licenseDoc = {
  storageKey: 'license_1.jpg',
  fileName: '营业执照.jpg',
  mime: 'image/jpeg',
  size: 1024,
}
const idCardDoc = {
  storageKey: 'idcard_1.jpg',
  fileName: '身份证.jpg',
  mime: 'image/jpeg',
  size: 1024,
}

const submit = (overrides: Record<string, unknown> = {}) =>
  managerApplicationService.submit({
    phone: '13800138000',
    license: licenseDoc,
    idCard: idCardDoc,
    ...overrides,
  })

beforeEach(() => {
  vi.clearAllMocks()
  dataMock.readManagerByPhone.mockResolvedValue(null)
  dataMock.findPendingManagerApplicationByPhone.mockResolvedValue(null)
  dataMock.insertManagerApplication.mockResolvedValue({ ...pendingApplication })
})

describe('ManagerApplicationService.submit', () => {
  it('手机号格式不合法时拒绝提交', async () => {
    await expect(submit({ phone: '12345' })).rejects.toMatchObject({
      message: '请输入正确的法人实名手机号',
      statusCode: 400,
    })
    expect(dataMock.insertManagerApplication).not.toHaveBeenCalled()
  })

  it('缺少营业执照时拒绝提交', async () => {
    await expect(submit({ license: undefined })).rejects.toMatchObject({
      message: '请上传营业执照',
      statusCode: 400,
    })
    expect(dataMock.insertManagerApplication).not.toHaveBeenCalled()
  })

  it('证照类型不在白名单时拒绝提交', async () => {
    await expect(
      submit({ idCard: { ...idCardDoc, mime: 'application/pdf' } })
    ).rejects.toMatchObject({
      message: '法人身份证头像页仅支持 JPG/PNG/WEBP 格式图片',
      statusCode: 400,
    })
    expect(dataMock.insertManagerApplication).not.toHaveBeenCalled()
  })

  it('该手机号已是渠道经理时拒绝申请', async () => {
    dataMock.readManagerByPhone.mockResolvedValueOnce({ id: 'm_1' })

    await expect(submit()).rejects.toMatchObject({
      message: '该手机号已是渠道经理账号，无需重复申请',
      statusCode: 409,
    })
    expect(dataMock.insertManagerApplication).not.toHaveBeenCalled()
  })

  it('已有待审核申请时拒绝重复提交', async () => {
    dataMock.findPendingManagerApplicationByPhone.mockResolvedValueOnce(pendingApplication)

    await expect(submit()).rejects.toMatchObject({
      message: '该手机号已有待审核的入驻申请，请等待审核结果',
      statusCode: 409,
    })
    expect(dataMock.insertManagerApplication).not.toHaveBeenCalled()
  })

  it('并发重复提交撞唯一索引时转成 409', async () => {
    dataMock.insertManagerApplication.mockRejectedValueOnce(
      Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY', errno: 1062 })
    )

    await expect(submit()).rejects.toMatchObject({
      message: '该手机号已有待审核的入驻申请，请等待审核结果',
      statusCode: 409,
    })
  })

  it('校验通过后落库并返回 pending', async () => {
    const result = await submit({ teamName: '  新渠道  ' })

    expect(dataMock.insertManagerApplication).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: '13800138000',
        teamName: '新渠道',
        licenseStorageKey: 'license_1.jpg',
        idCardStorageKey: 'idcard_1.jpg',
      })
    )
    expect(result).toEqual({ id: 'ma_1_abcd1234', status: 'pending' })
  })
})

describe('ManagerApplicationService.list', () => {
  it('列表出参手机号脱敏且不包含证照存储路径与手机号原值', async () => {
    dataMock.listManagerApplications.mockResolvedValue([pendingApplication])
    dataMock.countManagerApplications.mockResolvedValue(1)

    const result = await managerApplicationService.list({ status: 'pending', page: 1 })

    const [item] = result.list
    expect(item.phoneMasked).toBe('138****8000')
    expect(item).not.toHaveProperty('phone')
    expect(item).not.toHaveProperty('licenseStorageKey')
    expect(item).not.toHaveProperty('idCardStorageKey')
    expect(item.licenseFileName).toBe('营业执照.jpg')
    expect(result.total).toBe(1)
  })
})

describe('ManagerApplicationService.review', () => {
  beforeEach(() => {
    dataMock.findManagerApplicationById.mockResolvedValue(pendingApplication)
  })

  it('申请不存在时返回 404', async () => {
    dataMock.findManagerApplicationById.mockResolvedValueOnce(null)

    await expect(
      managerApplicationService.review({ id: 'missing', action: 'approve', handledBy: '管理员' })
    ).rejects.toMatchObject({ statusCode: 404, message: '入驻申请不存在' })
  })

  it('已处理的申请不能重复审核', async () => {
    dataMock.findManagerApplicationById.mockResolvedValueOnce({
      ...pendingApplication,
      status: 'approved',
    })

    await expect(
      managerApplicationService.review({ id: 'ma_1_abcd1234', action: 'approve', handledBy: '管理员' })
    ).rejects.toMatchObject({ statusCode: 409, message: '该申请已处理，请刷新后查看' })
  })

  it('驳回必须填写原因', async () => {
    await expect(
      managerApplicationService.review({
        id: 'ma_1_abcd1234',
        action: 'reject',
        rejectReason: '  ',
        handledBy: '管理员',
      })
    ).rejects.toMatchObject({ statusCode: 400, message: '请输入驳回原因' })
    expect(dataMock.reviewManagerApplication).not.toHaveBeenCalled()
    expect(dataMock.insertManager).not.toHaveBeenCalled()
  })

  it('驳回只记录原因，不创建渠道账号', async () => {
    dataMock.reviewManagerApplication.mockResolvedValue(true)
    dataMock.findManagerApplicationById
      .mockResolvedValueOnce(pendingApplication)
      .mockResolvedValueOnce({
        ...pendingApplication,
        status: 'rejected',
        rejectReason: '证照模糊',
        handledBy: '管理员',
      })

    const result = await managerApplicationService.review({
      id: 'ma_1_abcd1234',
      action: 'reject',
      rejectReason: '证照模糊',
      handledBy: '管理员',
    })

    expect(dataMock.insertManager).not.toHaveBeenCalled()
    expect(dataMock.reviewManagerApplication).toHaveBeenCalledWith('ma_1_abcd1234', {
      status: 'rejected',
      rejectReason: '证照模糊',
      handledBy: '管理员',
    })
    expect(result.application.status).toBe('rejected')
  })

  it('审核通过创建启用态渠道账号，并沿用申请手机号', async () => {
    dataMock.reviewManagerApplication.mockResolvedValue(true)
    dataMock.findManagerApplicationById
      .mockResolvedValueOnce(pendingApplication)
      .mockResolvedValueOnce({ ...pendingApplication, status: 'approved', managerId: 'm_new' })

    const result = await managerApplicationService.review({
      id: 'ma_1_abcd1234',
      action: 'approve',
      teamName: '新渠道A',
      handledBy: '管理员',
    })

    expect(dataMock.insertManager).toHaveBeenCalledWith(
      expect.objectContaining({
        username: '新渠道A',
        teamName: '新渠道A',
        phone: '13800138000',
        status: 'active',
        role: 'manager',
        password: '',
      }),
      undefined
    )
    expect(dataMock.reviewManagerApplication).toHaveBeenCalledWith(
      'ma_1_abcd1234',
      expect.objectContaining({ status: 'approved', managerId: expect.any(String) }),
      undefined
    )
    expect(result.teamName).toBe('新渠道A')
    expect(result.managerId).toMatch(/^m_/)
  })

  it('手机号已被其它渠道占用时拒绝通过', async () => {
    dataMock.readManagerByPhone.mockResolvedValueOnce({ id: 'm_exist' })

    await expect(
      managerApplicationService.review({
        id: 'ma_1_abcd1234',
        action: 'approve',
        handledBy: '管理员',
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      message: '该手机号已是渠道经理账号，请核实后处理',
    })
    expect(dataMock.insertManager).not.toHaveBeenCalled()
  })

  it('审核动作非法时返回 400', async () => {
    await expect(
      managerApplicationService.review({ id: 'ma_1_abcd1234', action: 'other', handledBy: '管理员' })
    ).rejects.toMatchObject({ statusCode: 400, message: '审核动作不正确' })
  })
})

describe('ManagerApplicationService.getDocument', () => {
  beforeEach(() => {
    dataMock.findManagerApplicationById.mockResolvedValue(pendingApplication)
  })

  it('按类型返回证照元信息', async () => {
    await expect(
      managerApplicationService.getDocument('ma_1_abcd1234', 'license')
    ).resolves.toEqual({
      storageKey: 'license_1.jpg',
      fileName: '营业执照.jpg',
      mime: 'image/jpeg',
    })
  })

  it('证照类型非法时返回 400，不读取任何文件', async () => {
    await expect(
      managerApplicationService.getDocument(
        'ma_1_abcd1234',
        'other' as unknown as 'license'
      )
    ).rejects.toMatchObject({ statusCode: 400, message: '证照类型不正确' })
  })

  it('申请不存在时返回 404', async () => {
    dataMock.findManagerApplicationById.mockResolvedValueOnce(null)

    await expect(
      managerApplicationService.getDocument('missing', 'idcard')
    ).rejects.toMatchObject({ statusCode: 404, message: '入驻申请不存在' })
  })
})
