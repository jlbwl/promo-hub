import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeSearchPopup, openSearchPopup, resetHallSearch, useHallSearch } from '../useHallSearch'

/**
 * 大厅搜索弹层：开关状态 + 背景滚动锁定
 *
 * 背景滚动锁定落在布局层真正的滚动容器 .tabbar-content 上（大厅本身不滚动），
 * 这里验证「打开冻结 / 关闭还原 / 重复打开只记一次偏移 / 无容器时不报错」
 */
const mountScrollContainer = () => {
  const el = document.createElement('div')
  el.className = 'tabbar-content'
  document.body.appendChild(el)
  return el
}

describe('useHallSearch', () => {
  beforeEach(() => {
    // 上一个用例若中断可能留下锁定状态，先收敛再重建 DOM
    closeSearchPopup()
    document.body.innerHTML = ''
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    Object.defineProperty(window, 'pageYOffset', { value: 0, configurable: true, writable: true })
  })

  afterEach(() => {
    closeSearchPopup()
    vi.restoreAllMocks()
  })

  it('打开面板时冻结背景滚动容器', () => {
    const container = mountScrollContainer()

    openSearchPopup()

    expect(useHallSearch().visible.value).toBe(true)
    expect(container.style.overflowY).toBe('hidden')
  })

  it('关闭面板时移除冻结样式并还原滚动位置', () => {
    const container = mountScrollContainer()
    openSearchPopup()

    // 模拟弹层打开期间背景容器被浏览器 / 手势带动
    container.scrollTop = 320
    closeSearchPopup()

    expect(useHallSearch().visible.value).toBe(false)
    expect(container.style.getPropertyValue('overflow-y')).toBe('')
    expect(container.scrollTop).toBe(0)
  })

  it('重复打开只记录首次偏移，关闭后仍还原到最初位置', () => {
    const container = mountScrollContainer()
    container.scrollTop = 180
    openSearchPopup()
    container.scrollTop = 400

    openSearchPopup()
    closeSearchPopup()

    expect(container.scrollTop).toBe(180)
  })

  it('resetHallSearch 等同于关闭：收起面板并解锁背景', () => {
    const container = mountScrollContainer()
    openSearchPopup()

    resetHallSearch()

    expect(useHallSearch().visible.value).toBe(false)
    expect(container.style.getPropertyValue('overflow-y')).toBe('')
  })

  it('页面没有滚动容器时不抛错，开关状态仍然生效', () => {
    expect(() => openSearchPopup()).not.toThrow()
    expect(useHallSearch().visible.value).toBe(true)

    expect(() => closeSearchPopup()).not.toThrow()
    expect(useHallSearch().visible.value).toBe(false)
  })
})
