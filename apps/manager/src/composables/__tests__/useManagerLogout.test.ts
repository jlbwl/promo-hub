/**
 * 团队放单「返回用户端」语义回归：
 * 1. 只清经理端会话（user_token / user_info 必须保留）；
 * 2. 取消确认时不发请求、不清登录态；
 * 3. 跳转目标是用户端地址（开发环境按用户端端口，生产为 /user/）。
 *
 * 这里刻意不 mock clearAuthStorage，用真实实现验证「按应用作用域清理」。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { post, confirm, success, routerPush, resetManagerProfile, stopManagerUnreadPolling } =
  vi.hoisted(() => ({
    post: vi.fn(),
    confirm: vi.fn(),
    success: vi.fn(),
    routerPush: vi.fn(),
    resetManagerProfile: vi.fn(),
    stopManagerUnreadPolling: vi.fn(),
  }))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: routerPush }) }))
vi.mock('element-plus', () => ({
  ElMessage: { success },
  ElMessageBox: { confirm },
}))
vi.mock('@promo/shared/utils/request', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@promo/shared/utils/request')>()
  return { ...actual, post }
})
vi.mock('../useManagerProfile', () => ({ resetManagerProfile }))
vi.mock('../useManagerUnread', () => ({ stopManagerUnreadPolling }))

import { useManagerLogout } from '../useManagerLogout'

/** href 的 setter 在 jsdom 里会触发「未实现导航」，这里只记录被写入的地址 */
const hrefSetter = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  // href 的 setter 会触发真实导航，这里只记录被写入的地址；getter 仍返回合法地址供 replaceState 使用
  Object.defineProperty(window.location, 'href', {
    configurable: true,
    get: () => 'http://localhost:3000/manager/products',
    set: hrefSetter,
  })
  // clearAuthStorage 按 window.location.pathname 判断应用作用域，经理端必须在 /manager/ 下
  window.history.replaceState({}, '', '/manager/products')
  vi.mocked(post).mockResolvedValue({ code: 0, message: 'ok', data: null })
})

describe('leaveToUserApp', () => {
  it('确认后：吊销经理端 refresh token、清经理端登录态、整页跳转用户端', async () => {
    confirm.mockResolvedValue('confirm')
    localStorage.setItem('manager_token', 'mt')
    localStorage.setItem('manager_refresh_token', 'mrt')
    localStorage.setItem('manager_info', JSON.stringify({ id: 'm1', accountType: 'publisher' }))
    localStorage.setItem('user_token', 'ut')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))

    const result = await useManagerLogout().leaveToUserApp()

    expect(result).toBe(true)
    expect(resetManagerProfile).toHaveBeenCalledTimes(1)
    expect(stopManagerUnreadPolling).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/auth/logout', { refreshToken: 'mrt' })

    // 经理端会话清除
    expect(localStorage.getItem('manager_token')).toBeNull()
    expect(localStorage.getItem('manager_refresh_token')).toBeNull()
    expect(localStorage.getItem('manager_info')).toBeNull()
    // 用户端登录态不受影响
    expect(localStorage.getItem('user_token')).toBe('ut')
    expect(localStorage.getItem('user_info')).toBe(JSON.stringify({ id: 'u1' }))

    expect(hrefSetter).toHaveBeenCalledTimes(1)
    expect(String(hrefSetter.mock.calls[0][0])).toMatch(/\/user\/$/)
    // 返回用户端不是「退出登录」，不应跳经理端登录页
    expect(routerPush).not.toHaveBeenCalled()
    expect(success).not.toHaveBeenCalled()
  })

  it('取消确认：不发请求、不清任何登录态、不跳转', async () => {
    confirm.mockRejectedValue('cancel')
    localStorage.setItem('manager_token', 'mt')
    localStorage.setItem('user_token', 'ut')

    const result = await useManagerLogout().leaveToUserApp()

    expect(result).toBe(false)
    expect(post).not.toHaveBeenCalled()
    expect(resetManagerProfile).not.toHaveBeenCalled()
    expect(localStorage.getItem('manager_token')).toBe('mt')
    expect(localStorage.getItem('user_token')).toBe('ut')
    expect(hrefSetter).not.toHaveBeenCalled()
  })

  it('吊销接口失败：仍完成本地清理并返回用户端', async () => {
    confirm.mockResolvedValue('confirm')
    vi.mocked(post).mockRejectedValue(new Error('network down'))
    localStorage.setItem('manager_token', 'mt')

    const result = await useManagerLogout().leaveToUserApp()

    expect(result).toBe(true)
    expect(localStorage.getItem('manager_token')).toBeNull()
    expect(hrefSetter).toHaveBeenCalledTimes(1)
  })
})
