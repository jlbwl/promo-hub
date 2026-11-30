/**
 * 代维护跳转地址：生产同域走相对 /manager/，开发默认指向经理端 3002 端口，
 * 并支持 VITE_MANAGER_APP_URL 覆盖。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildManagerImpersonateUrl, resolveManagerAppBaseUrl } from '../impersonateUrl'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('代维护跳转地址', () => {
  it('开发环境默认指向经理端 3002 端口的登录页并携带票据', () => {
    const url = new URL(buildManagerImpersonateUrl('abc123'))

    expect(url.port).toBe('3002')
    expect(url.pathname).toBe('/manager/login')
    expect(url.searchParams.get('impersonate')).toBe('abc123')
  })

  it('可通过 VITE_MANAGER_APP_URL 覆盖经理端地址', () => {
    vi.stubEnv('VITE_MANAGER_APP_URL', 'https://promo.example.com/manager')

    expect(resolveManagerAppBaseUrl()).toBe('https://promo.example.com/manager')
    expect(new URL(buildManagerImpersonateUrl('t')).href).toBe(
      'https://promo.example.com/manager/login?impersonate=t'
    )
  })
})
