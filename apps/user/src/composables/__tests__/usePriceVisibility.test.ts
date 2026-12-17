/**
 * usePriceVisibility 单元测试：价格 / 预付两个展示偏好按账号存服务端的读取/切换/收敛口径
 *
 * 覆盖：访客不打接口、pending 期间 fail-closed 遮挡、默认显示预付、
 * 并发去重、切换账号后重新拉取、保存失败不改状态、两个开关互不影响、退出登录复位。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { get, put } from '@promo/shared/utils/request'
import {
  loadPriceVisibility,
  resetPriceVisibility,
  setPrepayHidden,
  setPriceHidden,
  usePriceVisibility,
} from '../usePriceVisibility'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  put: vi.fn(),
}))

const mockGet = vi.mocked(get)
const mockPut = vi.mocked(put)

const visibilityResponse = (priceHidden: boolean, canToggle: boolean, prepayHidden = false) => ({
  code: 0,
  message: 'ok',
  data: { priceHidden, prepayHidden, canToggle },
})

const loginAsMain = () => {
  localStorage.setItem('user_token', 't')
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

  it('未取到服务端值前预付保持显示（默认值与价格「从未设置」同口径）', async () => {
    expect(usePriceVisibility().prepayHidden.value).toBe(false)

    loginAsMain()
    mockGet.mockRejectedValue(new Error('network down'))
    await loadPriceVisibility()
    await flushPromises()

    // 接口失败：价格继续遮挡，但预付不会被藏起来
    expect(usePriceVisibility().priceHidden.value).toBe(true)
    expect(usePriceVisibility().prepayHidden.value).toBe(false)
  })

  it('按服务端回显恢复预付隐藏态', async () => {
    loginAsMain()
    mockGet.mockResolvedValue(visibilityResponse(false, true, true) as never)

    await loadPriceVisibility()
    await flushPromises()

    const api = usePriceVisibility()
    expect(api.prepayHidden.value).toBe(true)
    // 预付隐藏不影响价格呈现
    expect(api.priceHidden.value).toBe(false)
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

describe('切换预付偏好', () => {
  it('只提交 prepayHidden，成功后按回显更新预付状态且不影响价格', async () => {
    loginAsMain()
    mockGet.mockResolvedValue(visibilityResponse(false, true, false) as never)
    await loadPriceVisibility()
    await flushPromises()

    mockPut.mockResolvedValue(visibilityResponse(false, true, true) as never)
    const saved = await setPrepayHidden(true)

    expect(saved).toBe(true)
    expect(mockPut).toHaveBeenCalledWith('/users/me/price-visibility', { prepayHidden: true })
    const api = usePriceVisibility()
    expect(api.prepayHidden.value).toBe(true)
    expect(api.priceHidden.value).toBe(false)
  })

  it('保存失败返回 false 且不改变当前呈现', async () => {
    loginAsMain()
    mockGet.mockResolvedValue(visibilityResponse(false, true, false) as never)
    await loadPriceVisibility()
    await flushPromises()

    mockPut.mockRejectedValueOnce(new Error('network down'))
    const saved = await setPrepayHidden(true)

    expect(saved).toBe(false)
    expect(usePriceVisibility().prepayHidden.value).toBe(false)
  })

  it('回显与请求不一致时以回显为准', async () => {
    loginAsMain()
    mockPut.mockResolvedValue(visibilityResponse(false, true, false) as never)

    const saved = await setPrepayHidden(true)

    expect(saved).toBe(false)
    expect(usePriceVisibility().prepayHidden.value).toBe(false)
  })

  it('退出登录后复位为显示预付', async () => {
    loginAsMain()
    mockGet.mockResolvedValue(visibilityResponse(false, true, true) as never)
    await loadPriceVisibility()
    await flushPromises()
    expect(usePriceVisibility().prepayHidden.value).toBe(true)

    resetPriceVisibility()
    expect(usePriceVisibility().prepayHidden.value).toBe(false)
  })
})
