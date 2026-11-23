import { isEmployee } from '@promo/shared/utils/helpers'
import { PHONE_PATTERN } from '@promo/shared/utils/constants'
import { useLocalStorage } from './useLocalStorage'

/**
 * 做单「最近使用的被推广人」本地记忆
 *
 * - 仅存浏览器 localStorage，按登录账号隔离
 * - 容量 5 条，最近使用排前；同一姓名+手机号只保留一条并刷新时间
 * - 12 小时未再使用即过期（从每条的 lastUsedAt 算，不是首次写入时间）
 * - 读取/解析/存储异常一律静默降级，不影响做单页与提交
 */

/** 列表容量 */
export const ORDER_CONTACTS_MAX = 5
/** 过期时长：12 小时未再使用 */
export const ORDER_CONTACTS_TTL_MS = 12 * 60 * 60 * 1000
/** 存储键前缀，完整键形如 order_contacts:user:<id> / order_contacts:employee:<id> */
export const ORDER_CONTACTS_STORAGE_PREFIX = 'order_contacts:'

const MOBILE_PATTERN = PHONE_PATTERN

export interface OrderContact {
  name: string
  phone: string
  /** 最后一次提交成功的时间戳，毫秒；过期时间从这里计算 */
  lastUsedAt: number
}

/**
 * 从 localStorage 读取账号 id；解析失败按缺失处理
 */
const readStoredId = (storageKey: string): string => {
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return ''
    const parsed = JSON.parse(raw) as { id?: unknown }
    return typeof parsed.id === 'string' ? parsed.id.trim() : ''
  } catch {
    return ''
  }
}

/**
 * 当前登录账号标识：员工优先用 employee_info.id，普通用户用 user_info.id。
 * 未登录/身份信息损坏时返回空串，不读也不写任何记忆。
 */
export const resolveOrderContactAccountKey = (): string => {
  try {
    if (isEmployee()) {
      const employeeId = readStoredId('employee_info')
      return employeeId ? `employee_${employeeId}` : ''
    }
    const userId = readStoredId('user_info')
    return userId ? `user_${userId}` : ''
  } catch {
    return ''
  }
}

/**
 * 当前账号对应的存储键；未登录返回空串
 */
export const orderContactStorageKey = (
  accountKey = resolveOrderContactAccountKey()
): string => (accountKey ? `${ORDER_CONTACTS_STORAGE_PREFIX}${accountKey}` : '')

/**
 * 单条数据清洗：字段类型/手机号不合法均视为坏数据丢弃
 */
const normalizeContact = (value: unknown): OrderContact | null => {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.name !== 'string' || typeof raw.phone !== 'string') return null
  if (typeof raw.lastUsedAt !== 'number' || !Number.isFinite(raw.lastUsedAt)) return null

  const name = raw.name.trim()
  const phone = raw.phone.trim()
  if (!name || !MOBILE_PATTERN.test(phone)) return null
  return { name, phone, lastUsedAt: raw.lastUsedAt }
}

/**
 * 同一姓名+手机号视为同一个被推广人
 */
const contactIdentity = (contact: Pick<OrderContact, 'name' | 'phone'>): string =>
  `${contact.name.trim()}\u0001${contact.phone.trim()}`

/**
 * 清洗列表：丢弃坏数据与过期项、按身份去重（保留最近一次）、倒序、截断容量
 */
export const normalizeOrderContacts = (
  value: unknown,
  now = Date.now()
): OrderContact[] => {
  if (!Array.isArray(value)) return []

  const deduped = new Map<string, OrderContact>()
  for (const item of value) {
    const contact = normalizeContact(item)
    if (!contact) continue
    if (now - contact.lastUsedAt > ORDER_CONTACTS_TTL_MS) continue

    const identity = contactIdentity(contact)
    const existing = deduped.get(identity)
    if (!existing || contact.lastUsedAt > existing.lastUsedAt) {
      deduped.set(identity, contact)
    }
  }

  return Array.from(deduped.values())
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    .slice(0, ORDER_CONTACTS_MAX)
}

/**
 * 读取当前账号的有效列表；无账号、读取失败、数据异常均返回空数组
 */
export const loadOrderContacts = (now = Date.now()): OrderContact[] => {
  const key = orderContactStorageKey()
  if (!key) return []
  try {
    return normalizeOrderContacts(useLocalStorage<unknown>(key, []).get(), now)
  } catch {
    return []
  }
}

/**
 * 覆盖写入当前账号的列表
 */
const persistOrderContacts = (contacts: OrderContact[]): void => {
  const key = orderContactStorageKey()
  if (!key) return
  try {
    useLocalStorage<OrderContact[]>(key, []).set(contacts)
  } catch {
    // 写入失败不影响做单流程
  }
}

/**
 * 提交成功后记住一个被推广人：
 * 同一姓名+手机号合并为一条并刷新 lastUsedAt，其余按最近使用倒序保留前 5 条。
 */
export const rememberOrderContact = (
  name: string,
  phone: string,
  now = Date.now()
): void => {
  if (!orderContactStorageKey()) return

  const trimmedName = name.trim()
  const trimmedPhone = phone.trim()
  if (!trimmedName || !MOBILE_PATTERN.test(trimmedPhone)) return

  const identity = contactIdentity({ name: trimmedName, phone: trimmedPhone })
  const remaining = loadOrderContacts(now).filter(
    (contact) => contactIdentity(contact) !== identity
  )

  persistOrderContacts(
    [{ name: trimmedName, phone: trimmedPhone, lastUsedAt: now }, ...remaining].slice(
      0,
      ORDER_CONTACTS_MAX
    )
  )
}

/**
 * 删除当前账号列表中的单条记录
 */
export const removeOrderContact = (
  contact: Pick<OrderContact, 'name' | 'phone'>,
  now = Date.now()
): void => {
  if (!orderContactStorageKey()) return
  const identity = contactIdentity(contact)
  persistOrderContacts(
    loadOrderContacts(now).filter((item) => contactIdentity(item) !== identity)
  )
}

/**
 * 清空当前账号的整份列表（退出登录时调用，需在清除登录态之前执行）
 */
export const clearOrderContacts = (): void => {
  const key = orderContactStorageKey()
  if (!key) return
  try {
    useLocalStorage<OrderContact[]>(key, []).remove()
  } catch {
    // 清理失败不阻塞退出登录
  }
}

/**
 * 列表展示用手机号脱敏
 */
export const maskOrderContactPhone = (phone: string): string =>
  MOBILE_PATTERN.test(phone) ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : phone
