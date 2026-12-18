import type { Request } from 'express'
import type { SmsScene } from './sms.js'

const bodyString = (req: Request, key: string): string => {
  const value = (req.body as Record<string, unknown> | undefined)?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 解析发码接口对应的验证码场景（发码与核验必须使用同一场景才能命中同一个验证码）。
 *
 * 登录态决定「这是登录还是已登录操作」，前端可显式传 scene 指定用途；
 * 未带 scene 的旧前端按登录态兼容：已登录=改密，未登录=登录；
 * 管理端已登录下再多一层兼容：带手机号=改密，不带号=删除（删除弹窗不带号）。
 */
export function resolveSmsSendScene(req: Request): SmsScene {
  const path = req.path || ''
  const role = req.user?.role

  if (path.endsWith('/users/me/payment-sms/send')) return 'user-payment'

  if (path.endsWith('/admin/sms/send')) {
    if (role !== 'admin') return 'admin-login'
    const requested = bodyString(req, 'scene')
    if (requested === 'admin-password' || requested === 'admin-delete') return requested
    return bodyString(req, 'phone') ? 'admin-password' : 'admin-delete'
  }

  if (path.endsWith('/managers/sms/send')) {
    const requested = bodyString(req, 'scene')
    if (requested === 'manager-login' || requested === 'manager-password') return requested
    return role === 'manager' ? 'manager-password' : 'manager-login'
  }

  if (path.endsWith('/users/sms/send')) {
    const requested = bodyString(req, 'scene')
    if (requested === 'user-login' || requested === 'user-password') return requested
    return role === 'user' ? 'user-password' : 'user-login'
  }

  // 单测等无路由上下文的场景按未登录处理
  return 'user-login'
}
