/**
 * 代维护跳转地址拼接。
 *
 * 生产环境三端同域部署（管理端 /admin/、经理端 /manager/），直接使用相对路径；
 * 开发环境两端是不同端口（admin 3001、manager 3002），默认按经理端端口拼接，
 * 可通过 VITE_MANAGER_APP_URL 覆盖为任意经理端地址。
 */

const DEV_MANAGER_PORT = 3002

export function resolveManagerAppBaseUrl(): string {
  const configured = import.meta.env.VITE_MANAGER_APP_URL
  if (configured) return configured
  if (import.meta.env.DEV && typeof window !== 'undefined') {
    return `${window.location.protocol}//${window.location.hostname}:${DEV_MANAGER_PORT}/manager/`
  }
  return '/manager/'
}

/**
 * 生成经理端登录地址，携带一次性代维护票据。
 * 令牌不进入 URL：经理端先用票据换取登录态，再跳转到仪表盘。
 */
export function buildManagerImpersonateUrl(ticket: string): string {
  const base = resolveManagerAppBaseUrl()
  const baseWithSlash = base.endsWith('/') ? base : `${base}/`
  const url = new URL(`${baseWithSlash}login`, window.location.origin)
  url.searchParams.set('impersonate', ticket)
  return url.href
}
