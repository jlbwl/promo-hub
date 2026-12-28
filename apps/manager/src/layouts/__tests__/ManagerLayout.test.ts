/**
 * 顶栏渠道名称同步：管理端改名后，经理端已打开页面在轮询周期内自动更新；
 * 网络失败/401 不清空名称、不触发登录跳转；页面隐藏时停止请求
 *
 * 轮询已改走统一请求层（get + silentAuth），这里直接 mock 请求层，不再 stub 全局 fetch。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reactive } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { get } from '@promo/shared/utils/request'
import { managerProfile, resetManagerProfile } from '../../composables/useManagerProfile'

const route = reactive({ path: '/dashboard', meta: {} as Record<string, unknown> })
const routerPush = vi.fn()

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: routerPush }),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  clearAuthStorage: vi.fn(),
}))

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  ElMessageBox: { confirm: vi.fn() },
}))

vi.mock('@promo/shared/composables/useIsMobile', () => ({
  useIsMobile: () => ({ isMobile: { value: false } }),
}))

vi.mock('../../composables/useSwipeBack', () => ({
  useSwipeBack: vi.fn(),
}))

import ManagerLayout from '../ManagerLayout.vue'

const mountLayout = () => shallowMount(ManagerLayout, {
  global: {
    stubs: {
      'el-container': true,
      'el-aside': true,
      'el-header': true,
      'el-main': true,
      'el-menu': true,
      'el-menu-item': true,
      'el-icon': true,
      'el-drawer': true,
      'el-button': true,
      'el-badge': true,
      'router-link': true,
      'router-view': true,
    },
  },
})

const okResponse = (data: unknown) => ({ code: 0, message: 'ok', data })

const profile = (teamName: string) => ({
  id: 'm_1',
  name: '张经理',
  phone: '13800138000',
  teamName,
})

const readSnapshot = () => JSON.parse(localStorage.getItem('manager_info') || '{}')

/**
 * 只统计「渠道资料」请求次数。
 * 布局里还有消息未读角标轮询（同样走 get），混在一起统计会让断言随轮询节奏漂移。
 */
const profileCalls = () =>
  vi.mocked(get).mock.calls.filter(([url]) => url === '/managers/m_1').length

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  resetManagerProfile()
  route.path = '/dashboard'
  localStorage.setItem('manager_token', 'tk')
  localStorage.setItem('manager_info', JSON.stringify({
    id: 'm_1',
    name: '张经理',
    phone: '13800138000',
    teamName: '旧渠道名',
    username: 'zhang',
  }))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('顶栏渠道名称自动同步', () => {
  it('首次拉取到新名称后顶栏立即更新并回写快照', async () => {
    vi.mocked(get).mockResolvedValue(okResponse(profile('新渠道名')))

    const wrapper = mountLayout()
    await flushPromises()

    expect(profileCalls()).toBe(1)
    expect(get).toHaveBeenCalledWith(
      '/managers/m_1',
      { _t: expect.any(Number) },
      { silentAuth: true }
    )
    expect(managerProfile.teamName).toBe('新渠道名')
    expect(wrapper.text()).toContain('新渠道名')
    expect(readSnapshot()).toMatchObject({ id: 'm_1', teamName: '新渠道名', username: 'zhang' })

    wrapper.unmount()
  })

  it('接口 500 时保留原名称，不清空也不跳登录', async () => {
    vi.mocked(get).mockRejectedValue(new Error('server error'))

    const wrapper = mountLayout()
    await flushPromises()

    expect(wrapper.text()).toContain('旧渠道名')
    expect(readSnapshot().teamName).toBe('旧渠道名')
    expect(routerPush).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('网络异常时保留原名称且不抛错', async () => {
    vi.mocked(get).mockRejectedValue(new Error('network down'))

    const wrapper = mountLayout()
    await flushPromises()

    expect(wrapper.text()).toContain('旧渠道名')

    wrapper.unmount()
  })

  it('401 时不清空名称、不跳登录，并停止轮询', async () => {
    vi.useFakeTimers()
    vi.mocked(get).mockRejectedValue(Object.assign(new Error('unauthorized'), { code: 401 }))

    const wrapper = mountLayout()
    await vi.advanceTimersByTimeAsync(0)

    expect(wrapper.text()).toContain('旧渠道名')
    expect(routerPush).not.toHaveBeenCalled()

    const callsAfter401 = profileCalls()
    await vi.advanceTimersByTimeAsync(12000)
    expect(profileCalls()).toBe(callsAfter401)

    wrapper.unmount()
  })

  it('页面隐藏时停止轮询，恢复可见后立即拉取', async () => {
    vi.useFakeTimers()
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    vi.mocked(get).mockResolvedValue(okResponse(profile('新渠道名')))

    const wrapper = mountLayout()
    await vi.advanceTimersByTimeAsync(0)
    expect(profileCalls()).toBe(1)

    await vi.advanceTimersByTimeAsync(30000)
    expect(profileCalls()).toBe(2)

    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(60000)
    expect(profileCalls()).toBe(2)

    hidden = false
    vi.mocked(get).mockResolvedValue(okResponse(profile('恢复后新名')))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(profileCalls()).toBe(3)
    expect(wrapper.text()).toContain('恢复后新名')

    wrapper.unmount()
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  })

  it('切换路由后按最新详情刷新', async () => {
    vi.mocked(get).mockResolvedValue(okResponse(profile('第一次新名')))

    const wrapper = mountLayout()
    await flushPromises()
    expect(wrapper.text()).toContain('第一次新名')

    vi.mocked(get).mockResolvedValue(okResponse(profile('第二次新名')))
    route.path = '/profile'
    await flushPromises()

    expect(wrapper.text()).toContain('第二次新名')
    expect(readSnapshot().teamName).toBe('第二次新名')

    wrapper.unmount()
  })

  it('卸载后停止轮询，不再发起请求', async () => {
    vi.useFakeTimers()
    vi.mocked(get).mockResolvedValue(okResponse(profile('新渠道名')))

    const wrapper = mountLayout()
    await vi.advanceTimersByTimeAsync(0)
    const callsBeforeUnmount = profileCalls()

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(20000)

    expect(profileCalls()).toBe(callsBeforeUnmount)
  })
})
