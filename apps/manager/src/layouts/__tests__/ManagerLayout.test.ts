/**
 * 顶栏渠道名称同步：管理端改名后，经理端已打开页面在轮询周期内自动更新；
 * 网络失败/401 不清空名称、不触发登录跳转；页面隐藏时停止请求
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reactive } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { refreshTokens } from '@promo/shared/utils/request'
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
  refreshTokens: vi.fn(),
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
      'router-view': true,
    },
  },
})

const jsonResponse = (data: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => ({ code: 0, message: 'ok', data }),
})

const profile = (teamName: string) => ({
  id: 'm_1',
  name: '张经理',
  phone: '13800138000',
  teamName,
})

const readSnapshot = () => JSON.parse(localStorage.getItem('manager_info') || '{}')
const fetchMock = vi.fn()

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
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('顶栏渠道名称自动同步', () => {
  it('首次拉取到新名称后顶栏立即更新并回写快照', async () => {
    fetchMock.mockResolvedValue(jsonResponse(profile('新渠道名')))

    const wrapper = mountLayout()
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const url = String(fetchMock.mock.calls[0][0])
    expect(url).toContain('/managers/m_1')
    expect(managerProfile.teamName).toBe('新渠道名')
    expect(wrapper.text()).toContain('新渠道名')
    expect(readSnapshot()).toMatchObject({ id: 'm_1', teamName: '新渠道名', username: 'zhang' })

    wrapper.unmount()
  })

  it('接口 500 时保留原名称，不清空也不跳登录', async () => {
    fetchMock.mockResolvedValue(jsonResponse(null, 500))

    const wrapper = mountLayout()
    await flushPromises()

    expect(wrapper.text()).toContain('旧渠道名')
    expect(readSnapshot().teamName).toBe('旧渠道名')
    expect(routerPush).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('网络异常时保留原名称且不抛错', async () => {
    fetchMock.mockRejectedValue(new Error('network down'))

    const wrapper = mountLayout()
    await flushPromises()

    expect(wrapper.text()).toContain('旧渠道名')

    wrapper.unmount()
  })

  it('401 且续期失败时不清空名称、不跳登录，并停止轮询', async () => {
    vi.useFakeTimers()
    fetchMock.mockResolvedValue(jsonResponse(null, 401))
    vi.mocked(refreshTokens).mockRejectedValue(new Error('refresh failed'))

    const wrapper = mountLayout()
    await vi.advanceTimersByTimeAsync(0)

    expect(wrapper.text()).toContain('旧渠道名')
    expect(routerPush).not.toHaveBeenCalled()

    const callsAfter401 = fetchMock.mock.calls.length
    await vi.advanceTimersByTimeAsync(12000)
    expect(fetchMock.mock.calls.length).toBe(callsAfter401)

    wrapper.unmount()
  })

  it('页面隐藏时停止轮询，恢复可见后立即拉取', async () => {
    vi.useFakeTimers()
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    fetchMock.mockResolvedValue(jsonResponse(profile('新渠道名')))

    const wrapper = mountLayout()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(15000)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    hidden = false
    fetchMock.mockResolvedValue(jsonResponse(profile('恢复后新名')))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(wrapper.text()).toContain('恢复后新名')

    wrapper.unmount()
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  })

  it('切换路由后按最新详情刷新', async () => {
    fetchMock.mockResolvedValue(jsonResponse(profile('第一次新名')))

    const wrapper = mountLayout()
    await flushPromises()
    expect(wrapper.text()).toContain('第一次新名')

    fetchMock.mockResolvedValue(jsonResponse(profile('第二次新名')))
    route.path = '/profile'
    await flushPromises()

    expect(wrapper.text()).toContain('第二次新名')
    expect(readSnapshot().teamName).toBe('第二次新名')

    wrapper.unmount()
  })

  it('卸载后停止轮询，不再发起请求', async () => {
    vi.useFakeTimers()
    fetchMock.mockResolvedValue(jsonResponse(profile('新渠道名')))

    const wrapper = mountLayout()
    await vi.advanceTimersByTimeAsync(0)
    const callsBeforeUnmount = fetchMock.mock.calls.length

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(20000)

    expect(fetchMock.mock.calls.length).toBe(callsBeforeUnmount)
  })
})
