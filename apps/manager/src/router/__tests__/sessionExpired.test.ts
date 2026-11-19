/**
 * 经理端会话失效引导：走路由跳转而不是整页刷新，
 * 登录页可据 expired=1 显示过期提示，并保留失效前的页面供登录后回跳。
 */
import { describe, expect, it, vi } from 'vitest'
import type { Router } from 'vue-router'
import { redirectToLoginOnSessionExpired } from '../sessionExpired'

const makeRouter = (path: string, fullPath = path) => {
  const replace = vi.fn()
  const router = {
    currentRoute: { value: { path, fullPath } },
    replace,
  }
  return { router: router as unknown as Router, replace }
}

describe('redirectToLoginOnSessionExpired', () => {
  it('会话失效时用 router.replace 跳登录页，带 expired=1 与回跳路径，不整页刷新', () => {
    const { router, replace } = makeRouter('/products/create', '/products/create?from=list')
    const hrefBefore = window.location.href

    redirectToLoginOnSessionExpired(router)

    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith({
      path: '/login',
      query: { redirect: '/products/create?from=list', expired: '1' },
    })
    // 没有触发浏览器导航（整页刷新），SPA 状态得以保留
    expect(window.location.href).toBe(hrefBefore)
  })

  it('已在登录页时不再重复跳转', () => {
    const { router, replace } = makeRouter('/login', '/login?expired=1')

    redirectToLoginOnSessionExpired(router)

    expect(replace).not.toHaveBeenCalled()
  })
})
