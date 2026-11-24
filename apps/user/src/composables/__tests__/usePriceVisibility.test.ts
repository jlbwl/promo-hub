/**
 * usePriceVisibility 单元测试：偏好按账号存服务端的读取/切换/收敛口径
 *
 * 覆盖：访客不打接口、pending 期间 fail-closed 遮挡、员工只继承不可切换、
 * 并发去重、切换账号后重新拉取、保存失败不改状态、退出登录复位。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { get, put } from '@promo/shared/utils/request'
import {
  loadPriceVisibility,
  resetPriceVisibility,
  setPriceHidden,
  usePriceVisibility,
} from '../usePriceVisibility'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  put: vi.fn(),
}))

const mockGet = vi.mocked(get)
const mockPut = vi.mocked(put)

const visibilityResponse = (priceHidden: boolean, canToggle: boolean) => ({
  code: 0,
  message: 'ok',
  data: { priceHidden, canToggle },
})

const loginAsMain = () => {
  localStorage.setItem('user_token', 't')
  localStorage.setItem('user_info', JSON.stringify({ id: 'u_main' }))
}

const loginAsEmployee = () => {
  localStorage.setItem('employee_token', 't')
  localStorage.setItem('login_type', 'employee')
  // 员工登录缓存的 user_info 是所属主账户，偏好也归属它
  localStorage.setItem('user_info', JSON.stringify({ id: 'u_main' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  // 状态是模块级单例，用例间必须复位，否则上一个用例的偏好会串进来
  resetPriceVisibility()
})

describe('读取偏好', () => {
  it('访客不发请求，价格位保持遮挡（由服务端脱敏文案接管）', async () => {
    await loadPriceVisibility()
    await flushPromises()

    expect(mockGet).not.toHaveBeenCalled()
    expect(usePriceVisibility().priceHidden.value).toBe(true)
    expect(usePriceVisibility().canToggle.value).toBe(false)
  })

  it('主账户拿到显示态后开关可用', async () => {
    loginAsMain()
    mockGet.mockResolvedValue(visibilityResponse(false, true) as never)

    await loadPriceVisibility()
    await flushPromises()

    const api = usePriceVisibility()
    expect(api.priceHidden.value).toBe(false)
    expect(api.canToggle.value).toBe(true)
  })

  it('员工继承主账户的隐藏态但不可切换', async () => {
    loginAsEmployee()
    mockGet.mockResolvedValue(visibilityResponse(true, false) as never)

    await loadPriceVisibility()
    await flushPromises()

    const api = usePriceVisibility()
    expect(api.priceHidden.value).toBe(true)
    expect(api.canToggle.value).toBe(false)
  })

  it('读取失败时保持遮挡，并允许下次加载重试', async () => {
    loginAsMain()
    mockGet.mockRejectedValueOnce(new Error('network down'))

    await loadPriceVisibility()
    await flushPromises()
    expect(usePriceVisibility().priceHidden.value).toBe(true)

    mockGet.mockResolvedValue(visibilityResponse(false, true) as never)
    await loadPriceVisibility()
    await flushPromises()

    expect(usePriceVisibility().priceHidden.value).toBe(false)
    expect(mockGet).toHaveBeenCalledTimes(2)
  })

  it('同一身份并发加载只发一次请求，取到值后不再重复请求', async () => {
    loginAsMain()
    mockGet.mockResolvedValue(visibilityResponse(false, true) as never)

    await Promise.all([loadPriceVisibility(), loadPriceVisibility(), loadPriceVisibility()])
    await flushPromises()
    expect(mockGet).toHaveBeenCalledTimes(1)

    await loadPriceVisibility()
    await flushPromises()
    expect(mockGet).toHaveBeenCalledTimes(1)
  })

  it('同一文档内切换主账户后重新拉取，不沿用上一个账号的可见性', async () => {
    loginAsMain()
    mockGet.mockResolvedValue(visibilityResponse(false, true) as never)
    await loadPriceVisibility()
    await flushPromises()
    expect(mockGet).toHaveBeenCalledTimes(1)

    localStorage.setItem('user_info', JSON.stringify({ id: 'u_other' }))
    mockGet.mockResolvedValue(visibilityResponse(true, true) as never)
    await loadPriceVisibility()
    await flushPromises()

    expect(mockGet).toHaveBeenCalledTimes(2)
    expect(usePriceVisibility().priceHidden.value).toBe(true)
  })

  it('退出登录复位为遮挡且开关不可用', async () => {
    loginAsMain()
    mockGet.mockResolvedValue(visibilityResponse(false, true) as never)
    await loadPriceVisibility()
    await flushPromises()
    expect(usePriceVisibility().priceHidden.value).toBe(false)

    resetPriceVisibility()
    const api = usePriceVisibility()
    expect(api.priceHidden.value).toBe(true)
    expect(api.canToggle.value).toBe(false)
  })

  it('登出前发出的请求响应迟到，不得写回新会话', async () => {
    loginAsMain()
    let resolveGet!: (value: unknown) => void
    mockGet.mockImplementationOnce(
      () => new Promise((resolve) => { resolveGet = resolve }) as never
    )

    const pending = loadPriceVisibility()
    resetPriceVisibility()
    resolveGet(visibilityResponse(false, true))
    await pending
    await flushPromises()

    expect(usePriceVisibility().priceHidden.value).toBe(true)
    expect(usePriceVisibility().canToggle.value).toBe(false)
  })
})

describe('切换偏好', () => {
  it('保存成功后按服务端回显更新状态', async () => {
    loginAsMain()
    mockPut.mockResolvedValue(visibilityResponse(true, true) as never)

    const saved = await setPriceHidden(true)
    expect(saved).toBe(true)
    expect(mockPut).toHaveBeenCalledWith('/users/me/price-visibility', { hidden: true })
    expect(usePriceVisibility().priceHidden.value).toBe(true)
  })

  it('保存失败返回 false 且不改变当前呈现', async () => {
    loginAsMain()
    mockGet.mockResolvedValue(visibilityResponse(false, true) as never)
    await loadPriceVisibility()
    await flushPromises()

    mockPut.mockRejectedValueOnce(new Error('network down'))
    const saved = await setPriceHidden(true)

    expect(saved).toBe(false)
    expect(usePriceVisibility().priceHidden.value).toBe(false)
  })

  it('回显与请求不一致时以回显为准，返回 false 让调用方提示', async () => {
    loginAsMain()
    mockPut.mockResolvedValue(visibilityResponse(false, true) as never)

    const saved = await setPriceHidden(true)

    expect(saved).toBe(false)
    expect(usePriceVisibility().priceHidden.value).toBe(false)
  })
})
