/**
 * 最近使用的被推广人：账号隔离、去重合并、5 条容量、12 小时滑动过期、删除与清空
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  ORDER_CONTACTS_MAX,
  ORDER_CONTACTS_STORAGE_PREFIX,
  ORDER_CONTACTS_TTL_MS,
  clearOrderContacts,
  loadOrderContacts,
  maskOrderContactPhone,
  orderContactStorageKey,
  rememberOrderContact,
  removeOrderContact,
  resolveOrderContactAccountKey,
} from '../useOrderContacts'

const HOUR = 60 * 60 * 1000
const T0 = 1_700_000_000_000

const loginAsUser = (id: string) => {
  localStorage.setItem('login_type', 'user')
  localStorage.setItem('user_info', JSON.stringify({ id }))
  localStorage.removeItem('employee_info')
}

const loginAsEmployee = (id: string) => {
  localStorage.setItem('login_type', 'employee')
  localStorage.setItem('employee_info', JSON.stringify({ id, userId: 'u_owner' }))
  localStorage.removeItem('user_info')
}

beforeEach(() => {
  localStorage.clear()
})

describe('存储键与账号隔离', () => {
  it('普通用户按 user_info.id 生成键，员工按 employee_info.id 生成键', () => {
    loginAsUser('u1')
    expect(resolveOrderContactAccountKey()).toBe('user_u1')
    expect(orderContactStorageKey()).toBe(`${ORDER_CONTACTS_STORAGE_PREFIX}user_u1`)

    loginAsEmployee('e1')
    expect(resolveOrderContactAccountKey()).toBe('employee_e1')
    expect(orderContactStorageKey()).toBe(`${ORDER_CONTACTS_STORAGE_PREFIX}employee_e1`)
  })

  it('未登录或身份信息损坏时不读也不写', () => {
    expect(resolveOrderContactAccountKey()).toBe('')
    expect(orderContactStorageKey()).toBe('')
    rememberOrderContact('张三', '13800138000', T0)
    expect(loadOrderContacts(T0)).toEqual([])
    expect(localStorage.length).toBe(0)
  })

  it('同一浏览器切换账号互不可见', () => {
    loginAsUser('u1')
    rememberOrderContact('张三', '13800138000', T0)

    loginAsUser('u2')
    expect(loadOrderContacts(T0)).toEqual([])

    loginAsEmployee('e1')
    expect(loadOrderContacts(T0)).toEqual([])

    loginAsUser('u1')
    expect(loadOrderContacts(T0)).toHaveLength(1)
  })

  it('身份 JSON 损坏时按未登录处理，不抛错', () => {
    localStorage.setItem('user_info', '{broken')
    localStorage.setItem('login_type', 'user')
    expect(resolveOrderContactAccountKey()).toBe('')
    expect(loadOrderContacts(T0)).toEqual([])
  })
})

describe('去重合并、容量与排序', () => {
  it('同一姓名+手机号重复写入只保留一条，并刷新最后使用时间、排到最前', () => {
    loginAsUser('u1')
    rememberOrderContact('张三', '13800138000', T0)
    rememberOrderContact('李四', '13900139000', T0 + HOUR)
    rememberOrderContact('张三', '13800138000', T0 + 2 * HOUR)

    const contacts = loadOrderContacts(T0 + 2 * HOUR)
    expect(contacts).toHaveLength(2)
    expect(contacts[0]).toEqual({ name: '张三', phone: '13800138000', lastUsedAt: T0 + 2 * HOUR })
    expect(contacts[1]).toEqual({ name: '李四', phone: '13900139000', lastUsedAt: T0 + HOUR })
    expect(JSON.parse(localStorage.getItem(orderContactStorageKey()) || '[]')).toHaveLength(2)
  })

  it('最多保留 5 条，超出后丢弃最久未使用的', () => {
    loginAsUser('u1')
    for (let i = 0; i < ORDER_CONTACTS_MAX + 1; i += 1) {
      rememberOrderContact(`客户${i}`, `1380013800${i}`, T0 + i * HOUR)
    }

    const contacts = loadOrderContacts(T0 + ORDER_CONTACTS_MAX * HOUR)
    expect(contacts).toHaveLength(ORDER_CONTACTS_MAX)
    expect(contacts[0].name).toBe(`客户${ORDER_CONTACTS_MAX}`)
    expect(contacts.map((contact) => contact.name)).not.toContain('客户0')
  })

  it('姓名或手机号不合法的提交不写入', () => {
    loginAsUser('u1')
    rememberOrderContact('   ', '13800138000', T0)
    rememberOrderContact('张三', '123456', T0)
    expect(loadOrderContacts(T0)).toEqual([])
  })
})

describe('12 小时滑动过期', () => {
  it('从最后一次使用时间计算，而不是首次写入时间', () => {
    loginAsUser('u1')
    rememberOrderContact('张三', '13800138000', T0)
    // 11 小时后再次使用，刷新时间
    rememberOrderContact('张三', '13800138000', T0 + 11 * HOUR)

    // 距首次写入 22 小时，但距最后一次使用只有 11 小时，仍有效
    expect(loadOrderContacts(T0 + 22 * HOUR)).toHaveLength(1)
    // 距最后一次使用超过 12 小时，过期
    expect(loadOrderContacts(T0 + 23 * HOUR + 1)).toEqual([])
  })

  it('恰好 12 小时仍有效，超过 12 小时过滤', () => {
    loginAsUser('u1')
    rememberOrderContact('张三', '13800138000', T0)

    expect(loadOrderContacts(T0 + ORDER_CONTACTS_TTL_MS)).toHaveLength(1)
    expect(loadOrderContacts(T0 + ORDER_CONTACTS_TTL_MS + 1)).toEqual([])
  })

  it('过期项不会在后续保存时被带回', () => {
    loginAsUser('u1')
    rememberOrderContact('张三', '13800138000', T0)
    rememberOrderContact('李四', '13900139000', T0 + 13 * HOUR)

    const contacts = loadOrderContacts(T0 + 13 * HOUR)
    expect(contacts).toHaveLength(1)
    expect(contacts[0].name).toBe('李四')
  })
})

describe('读取异常与坏数据', () => {
  it('JSON 损坏、非数组或字段类型异常时静默回退为空', () => {
    loginAsUser('u1')
    const key = orderContactStorageKey()

    localStorage.setItem(key, '{broken')
    expect(loadOrderContacts(T0)).toEqual([])

    localStorage.setItem(key, JSON.stringify({ name: '张三' }))
    expect(loadOrderContacts(T0)).toEqual([])

    localStorage.setItem(
      key,
      JSON.stringify([
        null,
        { name: '张三', phone: '123', lastUsedAt: T0 },
        { name: '李四', phone: '13900139000', lastUsedAt: 'bad' },
        { name: '王五', phone: '13700137000', lastUsedAt: T0 },
      ])
    )
    expect(loadOrderContacts(T0)).toEqual([
      { name: '王五', phone: '13700137000', lastUsedAt: T0 },
    ])
  })
})

describe('单条删除与整列表清空', () => {
  it('只删除匹配姓名+手机号的单条记录', () => {
    loginAsUser('u1')
    rememberOrderContact('张三', '13800138000', T0)
    rememberOrderContact('李四', '13900139000', T0 + HOUR)

    removeOrderContact({ name: '张三', phone: '13800138000' }, T0 + HOUR)
    expect(loadOrderContacts(T0 + HOUR)).toEqual([
      { name: '李四', phone: '13900139000', lastUsedAt: T0 + HOUR },
    ])
  })

  it('清空只影响当前账号，其他账号列表保留', () => {
    loginAsUser('u1')
    rememberOrderContact('张三', '13800138000', T0)

    loginAsUser('u2')
    rememberOrderContact('李四', '13900139000', T0)
    clearOrderContacts()
    expect(loadOrderContacts(T0)).toEqual([])

    loginAsUser('u1')
    expect(loadOrderContacts(T0)).toHaveLength(1)
  })
})

describe('展示脱敏', () => {
  it('合法手机号保留前 3 后 4，非法值原样返回', () => {
    expect(maskOrderContactPhone('13800138000')).toBe('138****8000')
    expect(maskOrderContactPhone('123')).toBe('123')
  })
})
