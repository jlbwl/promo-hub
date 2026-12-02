/**
 * 登录回跳路径解析：只接受站内绝对路径，禁止协议相对地址（//evil.com）。
 *
 * 历史链接可能把应用基路径写进 redirect（如 /admin/dashboard），
 * 统一剥掉基路径再交给 router，避免基路径被二次拼接成 /admin/admin/dashboard。
 */
export function resolveAppRedirect(raw: unknown, fallback = '/', base = '/'): string {
  const target = typeof raw === 'string' ? raw.trim() : ''
  if (!target.startsWith('/') || target.startsWith('//')) return fallback

  const normalizedBase = base.endsWith('/') ? base : `${base}/`
  const baseWithoutSlash = normalizedBase.replace(/\/$/, '')
  if (normalizedBase !== '/') {
    if (target === baseWithoutSlash) return fallback
    if (target.startsWith(normalizedBase)) {
      return target.slice(baseWithoutSlash.length) || fallback
    }
  }
  return target
}
