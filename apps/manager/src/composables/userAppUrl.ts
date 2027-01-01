/**
 * 用户端地址拼接（团队放单「返回用户端」）。
 *
 * 生产环境三端同域部署（用户端 /user/、经理端 /manager/），直接用相对路径；
 * 开发环境两端是不同端口（user 3003、manager 3002），默认按用户端端口拼接，
 * 可用 VITE_USER_APP_URL 覆盖（与用户端跳经理端同一约定）。
 */

const DEV_USER_PORT = 3003

export function resolveUserAppBaseUrl(): string {
  const configured = import.meta.env.VITE_USER_APP_URL
  if (configured) return configured
  if (import.meta.env.DEV && typeof window !== 'undefined') {
    return `${window.location.protocol}//${window.location.hostname}:${DEV_USER_PORT}/user/`
  }
  return '/user/'
}
