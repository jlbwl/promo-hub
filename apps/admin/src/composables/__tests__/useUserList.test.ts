/**
 * useUserList 单元测试：列表加载、筛选参数拼装、分页、状态启停、删除短信确认、团队名编辑
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useUserList, type UserItem } from '../useUserList'

const { get, post, put, del, msgSuccess, msgError, msgWarning, boxConfirm, boxPrompt } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
  msgSuccess: vi.fn(),
  msgError: vi.fn(),
  msgWarning: vi.fn(),
  boxConfirm: vi.fn(),
  boxPrompt: vi.fn(),
}))

vi.mock('@promo/shared/utils/request', () => ({ get, post, put, del }))
vi.mock('@promo/shared/utils/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('element-plus', () => ({
  ElMessage: { success: msgSuccess, error: msgError, warning: msgWarning },
  ElMessageBox: { confirm: boxConfirm, prompt: boxPrompt },
}))

const makeUser = (overrides: Partial<UserItem> = {}): UserItem => ({
  id: 'u1',
  name: '张三',
  phone: '13800138000',
  teamName: '团队A',
  status: 1,
  createdAt: '2026-01-01T00:00:00Z',
  ...overrides,
})

const okPage = (list: UserItem[], total = list.length) => ({
  code: 0,
  message: 'ok',
  data: { list, total, page: 1, pageSize: 10 },
})

beforeEach(() => {
  localStorage.clear()
  vi.resetAllMocks()
  vi.useRealTimers()
})

describe('useUserList - loadData', () => {
  it('加载成功：填充列表与分页总数并关闭 loading', async () => {
    get.mockResolvedValue(okPage([makeUser(), makeUser({ id: 'u2' })], 25))
    const { loadData, tableData, pagination, loading } = useUserList()

    await loadData()

    expect(tableData.value).toHaveLength(2)
    expect(pagination.total).toBe(25)
    expect(get).toHaveBeenCalledWith('/users', {
      page: 1,
      pageSize: 10,
      keyword: undefined,
    })
    expect(loading.value).toBe(false)
  })

  it('加载失败：提示错误且不抛出未捕获异常', async () => {
    get.mockRejectedValue(new Error('网络错误'))
    const { loadData, tableData } = useUserList()

    await expect(loadData()).resolves.toBeUndefined()

    expect(msgError).toHaveBeenCalledWith('网络错误')
    expect(tableData.value).toEqual([])
  })
})

describe('筛选与分页参数拼装', () => {
  it('关键词拼进请求参数', async () => {
    get.mockResolvedValue(okPage([]))
    const { loadData, searchKeyword, pagination } = useUserList()
    searchKeyword.value = 'abc'
    pagination.page = 2

    await loadData()

    expect(get).toHaveBeenCalledWith('/users', {
      page: 2,
      pageSize: 10,
      keyword: 'abc',
    })
  })

  it('handleSearch 重置到第 1 页再请求', async () => {
    get.mockResolvedValue(okPage([]))
    const { handleSearch, pagination } = useUserList()
    pagination.page = 5

    await handleSearch()

    expect(pagination.page).toBe(1)
    expect(get).toHaveBeenCalledWith('/users', {
      page: 1,
      pageSize: 10,
      keyword: undefined,
    })
  })
})

describe('状态启停', () => {
  it('状态相同：不弹确认不发请求', async () => {
    const { handleToggleUserStatus } = useUserList()

    await handleToggleUserStatus(makeUser({ status: 1 }), 1)

    expect(boxConfirm).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })

  it('确认禁用：调用 put 修改状态并刷新列表', async () => {
    get.mockResolvedValue(okPage([]))
    boxConfirm.mockResolvedValue('confirm')
    const { handleToggleUserStatus } = useUserList()

    await handleToggleUserStatus(makeUser({ id: 'u1', status: 1 }), 0)

    expect(put).toHaveBeenCalledWith('/users/u1/status', { status: 0 })
    expect(msgSuccess).toHaveBeenCalledWith('禁用成功')
    expect(get).toHaveBeenCalled()
  })

  it('请求失败：提示错误信息', async () => {
    boxConfirm.mockResolvedValue('confirm')
    put.mockRejectedValue(new Error('服务器错误'))
    const { handleToggleUserStatus } = useUserList()

    await handleToggleUserStatus(makeUser({ status: 1 }), 0)

    expect(msgError).toHaveBeenCalledWith('服务器错误')
  })
})

describe('删除（短信确认）', () => {
  it('确认弹窗取消：不进入短信验证步骤', async () => {
    boxConfirm.mockRejectedValue('cancel')
    const { handleDelete, deleteSmsDialogVisible } = useUserList()

    await expect(handleDelete(makeUser())).resolves.toBeUndefined()

    expect(deleteSmsDialogVisible.value).toBe(false)
    expect(del).not.toHaveBeenCalled()
  })

  it('确认停用：弹窗说明订单与佣金保留，并打开短信验证弹窗', async () => {
    boxConfirm.mockResolvedValue('confirm')
    const { handleDelete, deleteSmsDialogVisible } = useUserList()

    await handleDelete(makeUser({ id: 'u9' }))

    const [message, title] = boxConfirm.mock.calls[0] as [string, string]
    expect(title).toBe('停用账号')
    expect(message).toContain('订单、佣金等资金记录会保留')
    expect(message).not.toContain('数据不可找回')
    expect(deleteSmsDialogVisible.value).toBe(true)
  })

  it('验证码为空：提示警告且不请求', async () => {
    const { confirmDelete } = useUserList()

    await confirmDelete()

    expect(msgWarning).toHaveBeenCalledWith('请输入验证码')
    expect(del).not.toHaveBeenCalled()
  })

  it('验证码正确且停用成功：提示已停用并保留资金记录，清空状态并刷新列表', async () => {
    get.mockResolvedValue(okPage([]))
    del.mockResolvedValue({ code: 0, message: 'ok', data: null })
    boxConfirm.mockResolvedValue('confirm')
    const { handleDelete, confirmDelete, smsCode, deleteSmsDialogVisible } = useUserList()

    await handleDelete(makeUser({ id: 'u9' }))
    smsCode.value = '123456'
    await confirmDelete()

    // 验证码走请求体，不进 URL（避免写入访问日志/浏览器历史）
    expect(del).toHaveBeenCalledWith('/users/u9', { smsCode: '123456' })
    expect(msgSuccess).toHaveBeenCalledWith('已停用该账号，订单与佣金记录已保留')
    expect(deleteSmsDialogVisible.value).toBe(false)
    expect(smsCode.value).toBe('')
    expect(get).toHaveBeenCalled()
  })

  it('业务失败（code≠0）：提示后端 message 且弹窗保持打开', async () => {
    del.mockResolvedValue({ code: 1, message: '验证码错误', data: null })
    boxConfirm.mockResolvedValue('confirm')
    const { handleDelete, confirmDelete, smsCode, deleteSmsDialogVisible } = useUserList()

    await handleDelete(makeUser({ id: 'u9' }))
    smsCode.value = '000000'
    await confirmDelete()

    expect(msgError).toHaveBeenCalledWith('验证码错误')
    expect(deleteSmsDialogVisible.value).toBe(true)
  })

  it('服务端 400 拒绝删除：原样展示拒绝原因且弹窗保持打开', async () => {
    const blockedReason = '团队「团队A」存在 5 条关联业务数据（有效订单 3 条、佣金记录 2 条），暂不支持停用账号；如需停用，请使用列表中的「禁用」，订单与佣金等资金记录会保留'
    // 请求层把 HTTP 400 的响应体 message 包成 Error 抛给调用方
    del.mockRejectedValue(new Error(blockedReason))
    boxConfirm.mockResolvedValue('confirm')
    const { handleDelete, confirmDelete, smsCode, deleteSmsDialogVisible } = useUserList()

    await handleDelete(makeUser({ id: 'u9' }))
    smsCode.value = '123456'
    await confirmDelete()

    expect(msgError).toHaveBeenCalledWith(blockedReason)
    expect(deleteSmsDialogVisible.value).toBe(true)
    expect(smsCode.value).toBe('123456')
    expect(get).not.toHaveBeenCalled()
  })
})

describe('团队名编辑', () => {
  it('名称为空（纯空白）：提示警告且不请求', async () => {
    const { handleEditTeamName, handleSaveTeamName, teamNameForm } = useUserList()
    handleEditTeamName(makeUser({ id: 'u1', teamName: '团队A' }))
    teamNameForm.teamName = '   '

    await handleSaveTeamName()

    expect(msgWarning).toHaveBeenCalledWith('请输入团队名称')
    expect(put).not.toHaveBeenCalled()
  })

  it('保存成功：trim 后提交、关闭弹窗并刷新列表', async () => {
    get.mockResolvedValue(okPage([]))
    const { handleEditTeamName, handleSaveTeamName, teamNameForm, editRow, teamNameDialogVisible } =
      useUserList()
    handleEditTeamName(makeUser({ id: 'u1', teamName: '旧团队' }))
    expect(editRow.value?.id).toBe('u1')
    teamNameForm.teamName = '  新团队  '

    await handleSaveTeamName()

    expect(put).toHaveBeenCalledWith('/users/u1/team-name', { teamName: '新团队' })
    expect(msgSuccess).toHaveBeenCalledWith('修改成功')
    expect(teamNameDialogVisible.value).toBe(false)
    expect(get).toHaveBeenCalled()
  })
})

describe('一键开通放单资格', () => {
  it('填写核验备注后按用户 ID 开通，并提示去用户端进入', async () => {
    boxPrompt.mockResolvedValue({ value: '  已核验营业执照与法人身份  ' })
    post.mockResolvedValue({ code: 0, message: 'ok', data: null })
    const { handleOpenPublisher } = useUserList()

    await handleOpenPublisher(makeUser({ id: 'u1' }))

    expect(post).toHaveBeenCalledWith('/admin/publishers', {
      userId: 'u1',
      remark: '已核验营业执照与法人身份',
    })
    const [message, title] = boxPrompt.mock.calls[0] as [string, string]
    expect(title).toBe('开通放单资格')
    expect(message).toContain('名额 1 个')
    expect(message).toContain('订单不支持预付款')
    expect(message).toContain('核验备注')
    expect(msgSuccess).toHaveBeenCalledWith('已开通放单资格，可通知用户在「我的 - 我要放单」进入')
  })

  it('核验备注为必填：空白输入被弹窗校验拦下', async () => {
    const { handleOpenPublisher } = useUserList()

    // 弹窗参数里的 inputValidator 是唯一的前端必填口径，直接按真实交互调用
    boxPrompt.mockImplementation(async (_message, _title, options: { inputValidator: (v: string) => unknown }) => {
      expect(options.inputValidator('   ')).toBe('请填写核验备注')
      expect(options.inputValidator('已核验')).toBe(true)
      expect(options.inputValidator('x'.repeat(201))).toBe('核验备注不能超过 200 个字符')
      throw 'cancel'
    })

    await handleOpenPublisher(makeUser({ id: 'u1' }))

    expect(post).not.toHaveBeenCalled()
    expect(msgError).not.toHaveBeenCalled()
  })

  it('取消确认：不发请求', async () => {
    boxPrompt.mockRejectedValue('cancel')
    const { handleOpenPublisher } = useUserList()

    await handleOpenPublisher(makeUser({ id: 'u1' }))

    expect(post).not.toHaveBeenCalled()
    expect(msgError).not.toHaveBeenCalled()
  })

  it('重复开通被服务端拦截（409）：原样展示后端文案', async () => {
    boxPrompt.mockResolvedValue({ value: '已核验' })
    post.mockRejectedValue(new Error('该用户已开通放单资格，无需重复开通'))
    const { handleOpenPublisher } = useUserList()

    await handleOpenPublisher(makeUser({ id: 'u1' }))

    expect(msgError).toHaveBeenCalledWith('该用户已开通放单资格，无需重复开通')
  })
})

describe('发送短信验证码', () => {  it('发送成功：进入冷却状态', async () => {
    vi.useFakeTimers()
    localStorage.setItem('token', 't1')
    post.mockResolvedValue({ code: 0, message: 'ok', data: null })
    const { sendSmsCode, smsCooldown } = useUserList()

    await sendSmsCode()

    // 手机号由服务端从会话读取，前端不再随请求体传递
    expect(post).toHaveBeenCalledWith('/admin/sms/send', { scene: 'admin-delete' })
    expect(msgSuccess).toHaveBeenCalledWith('验证码已发送')
    expect(smsCooldown.value).toBe(60)

    vi.advanceTimersByTime(61000)
    expect(smsCooldown.value).toBe(0)
  })
})
