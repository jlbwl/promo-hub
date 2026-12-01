/**
 * 通用工具函数
 */

/** 格式化金额 */
export function formatMoney(value: number): string {
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: 'CNY',
  }).format(value)
}

/** 整数分 → 展示金额（固定两位小数，不用货币符号，表格/导出对齐用） */
export function formatCents(cents: number | null | undefined): string {
  const value = Number(cents) || 0
  return (value / 100).toFixed(2)
}

/** 整数分 → 带 ¥ 前缀的展示金额，金额统一到分 */
export function formatCentsWithSymbol(cents: number | null | undefined): string {
  return `¥${formatCents(cents)}`
}

/** 整数分 → 后端入参（元，字符串，避免浮点误差） */
export function centsToYuanInput(cents: number | null | undefined): string {
  return formatCents(cents)
}

/** 用户输入的元（字符串/数字）→ 整数分；格式非法返回 null */
export function yuanToCents(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

/**
 * 解析时间为绝对瞬时。
 * - Date 直接使用；
 * - 带时区标识（Z / ±HH:mm）的字符串按其真实时刻；
 * - 不带时区的字符串（'YYYY-MM-DD HH:mm:ss'、'YYYY-MM-DD'）按北京时间（+08:00）解释，
 *   防止“北京墙钟字符串”被当成浏览器本地时间后又被 +8 偏移一次。
 */
function parseInstant(date: string | Date): Date | null {
  if (date instanceof Date) return Number.isNaN(date.getTime()) ? null : date
  const text = String(date).trim()
  if (!text) return null
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)
  let normalized: string
  if (hasZone) {
    normalized = text
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    normalized = `${text}T00:00:00+08:00`
  } else {
    normalized = `${text.replace(' ', 'T')}+08:00`
  }
  const parsed = new Date(normalized)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

/** 格式化日期（北京时区 UTC+8） */
export function formatDate(date: string | Date | null | undefined, format = 'YYYY-MM-DD HH:mm:ss'): string {
  if (!date) return ''
  const parsed = parseInstant(date)
  if (!parsed) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  // 固定偏移到北京时间，再用 UTC getter 读取，结果与浏览器时区无关
  const d = new Date(parsed.getTime() + 8 * 60 * 60 * 1000)

  const map: Record<string, string> = {
    'YYYY': String(d.getUTCFullYear()),
    'MM': p(d.getUTCMonth() + 1),
    'DD': p(d.getUTCDate()),
    'HH': p(d.getUTCHours()),
    'mm': p(d.getUTCMinutes()),
    'ss': p(d.getUTCSeconds()),
  }
  let result = format
  for (const [key, val] of Object.entries(map)) {
    result = result.replace(key, val)
  }
  return result
}

/** 格式化时间（北京时区 UTC+8，分钟级 YYYY-MM-DD HH:mm；空值返回占位文本） */
export function formatTime(iso?: string, emptyText = ''): string {
  if (!iso) return emptyText
  return formatDate(iso, 'YYYY-MM-DD HH:mm')
}

/**
 * 手机号统一脱敏（三端与 API 共用）：
 * - 空值返回 '--'；
 * - 长度不超过 7 位的短号/异常号返回 '***'；
 * - 其余保留前 3 位与后 4 位，中间以 4 个 * 代替。
 */
export function maskPhone(phone?: string | null): string {
  const value = String(phone ?? '').trim()
  if (!value) return '--'
  if (value.length <= 7) return '***'
  return value.slice(0, 3) + '****' + value.slice(-4)
}

/** 姓名脱敏：保留首尾字符，中间以 * 代替（单字符原样，空值返回占位符） */
export function maskName(name: string | undefined): string {
  if (!name || name.length < 2) return name || '--'
  if (name.length === 2) return name[0] + '*'
  return name[0] + '*' + name.slice(-1)
}

/** 复制到剪贴板 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/** 佣金状态映射 */
export const commissionStatusMap: Record<string, { label: string; color: string }> = {
  pending: { label: '待审核', color: '#f59e0b' },
  approved: { label: '已通过', color: '#3b82f6' },
  paid: { label: '已发放', color: '#10b981' },
  rejected: { label: '已驳回', color: '#ef4444' },
}

/** 订单状态标签类型（适用于 Element Plus / Vant） */
export type OrderStatusTagType = 'primary' | 'success' | 'warning' | 'info' | 'danger'

export const orderStatusTagType = (status: string): OrderStatusTagType => {
  const map: Record<string, OrderStatusTagType> = {
    pending: 'warning',
    approved: 'success',
    pending_payment: 'info',
    settled: 'success',
    rejected: 'danger',
  }
  return map[status] || 'info'
}

/** 订单状态中文文案 */
export const orderStatusText = (status: string): string => {
  const map: Record<string, string> = {
    pending: '待审核',
    approved: '已通过',
    pending_payment: '待发放',
    settled: '已发放',
    rejected: '已驳回',
  }
  return map[status] || status
}

/** 用户状态映射 */
export const userStatusMap: Record<string, { label: string; color: string }> = {
  active: { label: '正常', color: '#10b981' },
  inactive: { label: '未激活', color: '#9ca3af' },
  banned: { label: '已封禁', color: '#ef4444' },
}

/**
 * 从 localStorage 安全地获取 JSON 数据
 * @param key - localStorage 键名
 * @param fallback - 解析失败时的默认值
 */
export function getLocalStorageItem<T = Record<string, unknown>>(
  key: string,
  fallback: T = {} as T
): T {
  try {
    const item = localStorage.getItem(key)
    if (!item) return fallback
    return JSON.parse(item) as T
  } catch (error) {
    console.warn(`Failed to parse ${key} from localStorage`, error)
    return fallback
  }
}

/** 获取当前经理 ID */
export function getManagerId(): string {
  const info = getLocalStorageItem<{ id?: string }>('manager_info')
  return info.id || ''
}

/** 获取当前管理员 ID */
export function getAdminId(): string {
  const info = getLocalStorageItem<{ id?: string }>('admin_info')
  return info.id || ''
}

/** 获取当前用户 ID */
export function getUserId(): string {
  const info = getLocalStorageItem<{ id?: string }>('user_info')
  return info.id || ''
}

/** 获取当前员工 ID */
export function getEmployeeId(): string {
  const info = getLocalStorageItem<{ id?: string }>('employee_info')
  return info.id || ''
}

/** 判断是否为员工登录 */
export function isEmployee(): boolean {
  return localStorage.getItem('login_type') === 'employee'
}

/**
 * 通知回调接口
 * 用于解耦 composable 与 UI 框架
 */
export interface NotificationCallbacks {
  onSuccess?: (message: string) => void
  onError?: (message: string) => void
  onWarning?: (message: string) => void
  onConfirm?: (message: string, title?: string) => Promise<boolean>
}

/**
 * 创建默认通知回调（使用 console）
 * 用于测试或无 UI 环境
 */
export function createDefaultNotifications(): NotificationCallbacks {
  return {
    onSuccess: (msg) => console.log('[Success]', msg),
    onError: (msg) => console.error('[Error]', msg),
    onWarning: (msg) => console.warn('[Warning]', msg),
    onConfirm: async (msg) => {
      console.log('[Confirm]', msg)
      return true
    },
  }
}
