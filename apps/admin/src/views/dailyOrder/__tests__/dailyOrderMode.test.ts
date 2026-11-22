import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DAILY_ORDER_MODE_STORAGE_KEY,
  DEFAULT_DAILY_ORDER_MODE,
  readDailyOrderMode,
  saveDailyOrderMode,
} from '../utils'

describe('每日收单排序视角记忆', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('无记录时回退默认交单模式', () => {
    expect(DEFAULT_DAILY_ORDER_MODE).toBe('submit')
    expect(readDailyOrderMode()).toBe('submit')
  })

  it('读取上次选择的预付模式', () => {
    localStorage.setItem(DAILY_ORDER_MODE_STORAGE_KEY, 'prepay')
    expect(readDailyOrderMode()).toBe('prepay')
  })

  it('非法或过期值安全回退默认', () => {
    for (const dirty of ['', 'daily', 'PREPAY', '{"mode":"prepay"}', 'prepay ']) {
      localStorage.setItem(DAILY_ORDER_MODE_STORAGE_KEY, dirty)
      expect(readDailyOrderMode()).toBe('submit')
    }
  })

  it('写入后按约定的存储键与值持久化', () => {
    saveDailyOrderMode('prepay')
    expect(localStorage.getItem(DAILY_ORDER_MODE_STORAGE_KEY)).toBe('prepay')
    expect(readDailyOrderMode()).toBe('prepay')

    saveDailyOrderMode('submit')
    expect(localStorage.getItem(DAILY_ORDER_MODE_STORAGE_KEY)).toBe('submit')
    expect(readDailyOrderMode()).toBe('submit')
  })

  it('本地存储读取异常时回退默认且不抛错', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage denied')
    })
    try {
      expect(readDailyOrderMode()).toBe('submit')
    } finally {
      spy.mockRestore()
    }
  })

  it('本地存储写入异常时静默忽略且不抛错', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded')
    })
    try {
      expect(() => saveDailyOrderMode('prepay')).not.toThrow()
    } finally {
      spy.mockRestore()
    }
  })
})
