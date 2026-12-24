import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter, type RouteRecordRaw } from 'vue-router'
import { defineComponent, h } from 'vue'

// 守卫内的 toast 只做提示，测试中拦截掉避免真实渲染
const { showToast } = vi.hoisted(() => ({ showToast: vi.fn() }))
vi.mock('vant', () => ({
  showToast: (...args: unknown[]) => showToast(...args),
}))

import { routes, authGuard } from '../index'

// 用桩组件替换懒加载页面：只验证导航结果，不真实加载页面组件
const Stub = defineComponent({ render: () => h('div') })

const stubRoutes = (list: RouteRecordRaw[]): RouteRecordRaw[] =>
  list.map((record) => ({
    ...record,
    component: record.component ? Stub : undefined,
    children: record.children ? stubRoutes(record.children) : undefined,
  }) as RouteRecordRaw)

const createTestRouter = () => {
  const router = createRouter({
    history: createMemoryHistory('/user/'),
    routes: stubRoutes(routes),
  })
  router.beforeEach(authGuard)
  return router
}

describe('路由守卫：访客直达收藏/佣金', () => {
  beforeEach(() => {
    localStorage.clear()
    showToast.mockClear()
  })

  it('游客首次直达 /cart 时跳登录页并带回跳路径，而不是中止导航白屏', async () => {
    const router = createTestRouter()

    await router.push('/cart')

    expect(router.currentRoute.value.name).toBe('Login')
    expect(router.currentRoute.value.path).toBe('/login')
    expect(router.currentRoute.value.query.redirect).toBe('/cart')
    expect(showToast).toHaveBeenCalledWith('访客模式不支持该功能')
  })

  it('游客首次直达 /commissions 时跳登录页并带回跳路径', async () => {
    const router = createTestRouter()

    await router.push('/commissions')

    expect(router.currentRoute.value.name).toBe('Login')
    expect(router.currentRoute.value.query.redirect).toBe('/commissions')
    expect(showToast).toHaveBeenCalledWith('访客模式不支持该功能')
  })

  it('回跳参数保留原始完整路径（含查询参数）', async () => {
    const router = createTestRouter()

    await router.push('/cart?from=home')

    expect(router.currentRoute.value.query.redirect).toBe('/cart?from=home')
  })

  it('游客仍可停留在「我的」（allowGuest 口径不变）', async () => {
    const router = createTestRouter()

    await router.push('/profile')

    expect(router.currentRoute.value.path).toBe('/profile')
    expect(showToast).not.toHaveBeenCalled()
  })

  it('收款信息旧链接重定向回「我的」，不落到兜底页', async () => {
    localStorage.setItem('user_token', 'user-token')
    const router = createTestRouter()

    await router.push('/profile/payment')

    expect(router.currentRoute.value.path).toBe('/profile')
    expect(router.currentRoute.value.name).toBe('Profile')
  })
})

describe('路由守卫：已登录用户正常访问', () => {
  beforeEach(() => {
    localStorage.clear()
    showToast.mockClear()
  })

  it('已登录用户可正常进入 /cart', async () => {
    localStorage.setItem('user_token', 'user-token')
    const router = createTestRouter()

    await router.push('/cart')

    expect(router.currentRoute.value.path).toBe('/cart')
    expect(showToast).not.toHaveBeenCalled()
  })

  it('已登录用户可正常进入 /commissions', async () => {
    localStorage.setItem('user_token', 'user-token')
    const router = createTestRouter()

    await router.push('/commissions')

    expect(router.currentRoute.value.path).toBe('/commissions')
    expect(showToast).not.toHaveBeenCalled()
  })
})
