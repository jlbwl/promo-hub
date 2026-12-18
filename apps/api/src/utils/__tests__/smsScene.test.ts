import { describe, it, expect } from 'vitest'
import type { Request } from 'express'
import { resolveSmsSendScene } from '../smsScene.js'

const makeReq = (options: {
  path: string
  body?: Record<string, unknown>
  role?: 'admin' | 'manager' | 'user'
  phone?: string
}): Request => {
  const req = {
    path: options.path,
    body: options.body ?? {},
    user: options.role ? { id: 'x', role: options.role, phone: options.phone ?? '' } : undefined,
  }
  return req as unknown as Request
}

describe('resolveSmsSendScene', () => {
  it('未登录的管理端发码属于登录场景', () => {
    expect(resolveSmsSendScene(makeReq({ path: '/admin/sms/send', body: { phone: '13800138000' } }))).toBe('admin-login')
  })

  it('已登录管理端：显式 scene 优先', () => {
    const base = { path: '/admin/sms/send', role: 'admin' as const, phone: '13800138000' }
    expect(resolveSmsSendScene(makeReq({ ...base, body: { scene: 'admin-delete' } }))).toBe('admin-delete')
    expect(resolveSmsSendScene(makeReq({ ...base, body: { scene: 'admin-password' } }))).toBe('admin-password')
  })

  it('已登录管理端：旧前端缺少 scene 时按是否带手机号兼容', () => {
    const base = { path: '/admin/sms/send', role: 'admin' as const, phone: '13800138000' }
    expect(resolveSmsSendScene(makeReq({ ...base, body: {} }))).toBe('admin-delete')
    expect(resolveSmsSendScene(makeReq({ ...base, body: { phone: '13800138000' } }))).toBe('admin-password')
  })

  it('用户端按登录态区分登录与改密，显式 scene 优先', () => {
    expect(resolveSmsSendScene(makeReq({ path: '/users/sms/send', body: { phone: '13800138000' } }))).toBe('user-login')
    expect(
      resolveSmsSendScene(makeReq({ path: '/users/sms/send', role: 'user', phone: '13800138000' }))
    ).toBe('user-password')
    expect(
      resolveSmsSendScene(makeReq({ path: '/users/sms/send', role: 'user', body: { scene: 'user-login' } }))
    ).toBe('user-login')
  })

  it('经理端按登录态区分登录与改密，显式 scene 优先', () => {
    expect(resolveSmsSendScene(makeReq({ path: '/managers/sms/send', body: { phone: '13800138000' } }))).toBe('manager-login')
    expect(
      resolveSmsSendScene(makeReq({ path: '/managers/sms/send', role: 'manager', phone: '13800138000' }))
    ).toBe('manager-password')
    expect(
      resolveSmsSendScene(makeReq({ path: '/managers/sms/send', role: 'manager', body: { scene: 'manager-login' } }))
    ).toBe('manager-login')
  })

  it('收款信息验证使用独立场景', () => {
    expect(
      resolveSmsSendScene(makeReq({ path: '/users/me/payment-sms/send', role: 'user', phone: '13800138000' }))
    ).toBe('user-payment')
  })
})
