/**
 * 员工授权登录链接拼接。
 *
 * 后端 `link` 约定为「相对用户端部署 base 的路径」，例如 `/employee/login?code=...`；
 * 用户端部署在 `/user/`（开发环境为 `/`），因此这里统一用 import.meta.env.BASE_URL
 * 补上前缀，再拼当前域名，避免生成 `/employee/login` 这类缺 base 的 404 地址。
 */

const ABSOLUTE_URL_PATTERN = /^https?:\/\//i

/**
 * @param link 后端返回的员工登录相对链接（已对 code 做过 URL 编码）
 * @param origin 站点域名，默认当前页面 origin（测试可显式传入）
 * @param baseUrl 用户端部署 base，默认 import.meta.env.BASE_URL（测试可显式传入）
 */
export function toAbsoluteEmployeeLoginUrl(
  link: string,
  origin: string = typeof window !== 'undefined' ? window.location.origin : '',
  baseUrl: string = import.meta.env.BASE_URL,
): string {
  if (!link) return ''
  if (ABSOLUTE_URL_PATTERN.test(link)) return link

  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  const relativePath = link.replace(/^\/+/, '')
  const absolutePath = `${normalizedBase}${relativePath}`
  return origin ? new URL(absolutePath, origin).href : absolutePath
}
