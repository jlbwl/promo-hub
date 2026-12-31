/**
 * 放单工作台跳转地址拼接。
 *
 * 生产环境三端同域部署（用户端 /user/、经理端 /manager/），直接用相对路径；
 * 开发环境两端是不同端口（user 3003、manager 3002），默认按经理端端口拼接，
 * 可用 VITE_MANAGER_APP_URL 覆盖（与 admin 端代维护入口同一约定）。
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
 * 生成经理端登录地址，携带一次性工作台票据。
 * 票据不当作令牌使用：经理端凭票换取登录态，成功后用 replaceState 清掉 URL 参数。
 */
export function buildPublisherWorkbenchUrl(ticket: string): string {
  const base = resolveManagerAppBaseUrl()
  const baseWithSlash = base.endsWith('/') ? base : `${base}/`
  const url = new URL(`${baseWithSlash}login`, window.location.origin)
  url.searchParams.set('publisherTicket', ticket)
  return url.href
}
