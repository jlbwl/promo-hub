import { describe, expect, it } from 'vitest'
import { buildNavGroups, buildNavItems, resolveActiveNav } from '../userNav'

describe('userNav · 入口清单', () => {
  it('访客只有「产品大厅」+「我的」，不出现业务入口', () => {
    const items = buildNavItems(false)
    expect(items.map(item => item.name)).toEqual(['home', 'profile'])

    const groups = buildNavGroups(false)
    expect(groups.map(group => group.title)).toEqual(['选品', '账户'])
    expect(groups.flatMap(group => group.items).map(item => item.name)).toEqual(['home', 'profile'])
  })

  it('登录后底部 Tab 为 4 项，收藏与佣金不占一级入口', () => {
    const items = buildNavItems(true)
    expect(items.map(item => item.name)).toEqual(['home', 'submission', 'notifications', 'profile'])
    const labels = items.map(item => item.label)
    expect(labels).toContain('结算')
    expect(labels).not.toContain('佣金')
    expect(labels).not.toContain('收藏')
  })

  it('收款信息不再是侧边二级入口；收藏、佣金入口已下线', () => {
    const all = buildNavGroups(true).flatMap(group => group.items)
    expect(all.map(item => item.name)).toEqual([
      'home', 'submission', 'notifications', 'publisher', 'profile'
    ])
    expect(all.map(item => item.label)).not.toContain('收款信息')
    expect(all.map(item => item.label)).not.toContain('我的收藏')
    expect(all.map(item => item.label)).not.toContain('佣金信息')

    // 底部 Tab / 顶部导航只收一级高频入口；「我要放单」是桌面专属，不参与
    expect(buildNavItems(true).map(item => item.name)).toEqual([
      'home', 'submission', 'notifications', 'profile'
    ])
  })

  it('「我要放单」只在桌面侧边菜单出现，不占底部 Tab', () => {
    const publisherItem = buildNavGroups(true)
      .flatMap(group => group.items)
      .find(item => item.name === 'publisher')

    expect(publisherItem?.label).toBe('我要放单')
    expect(publisherItem?.path).toBe('/publisher')
    expect(publisherItem?.desktopOnly).toBe(true)
    expect(buildNavItems(true).some(item => item.name === 'publisher')).toBe(false)
    // 访客（未登录）不展示放单入口
    expect(buildNavGroups(false).flatMap(group => group.items).some(item => item.name === 'publisher')).toBe(false)
  })

  it('角标数据源：交单与结算，收藏角标随入口一并下线', () => {
    const bottomBadges = buildNavItems(true)
      .filter(item => item.badge)
      .map(item => item.badge)
    expect(bottomBadges).toEqual(['submission', 'notifications'])

    const allBadges = buildNavGroups(true)
      .flatMap(group => group.items)
      .filter(item => item.badge)
      .map(item => item.badge)
    expect(allBadges).toEqual(['submission', 'notifications'])
  })
})

describe('userNav · 路由高亮', () => {
  it('产品详情并入产品大厅', () => {
    expect(resolveActiveNav('/home')).toBe('home')
    expect(resolveActiveNav('/product/abc')).toBe('home')
  })

  it('一级页按前缀匹配', () => {
    expect(resolveActiveNav('/submission')).toBe('submission')
    expect(resolveActiveNav('/notifications')).toBe('notifications')
    expect(resolveActiveNav('/profile')).toBe('profile')
    expect(resolveActiveNav('/profile/')).toBe('profile')
    expect(resolveActiveNav('/publisher')).toBe('publisher')
  })

  it('已下线的收款信息旧路由并入「我的」高亮', () => {
    // 旧链接 /profile/payment 现在重定向到 /profile，高亮口径保持一致
    expect(resolveActiveNav('/profile/payment')).toBe('profile')
  })

  it('收藏页入口已下线：路由保留但侧边菜单无对应项', () => {
    // 旧链接仍可打开（resolveActiveNav 保留映射），入口已随「我的收藏」一并移除
    expect(resolveActiveNav('/cart')).toBe('cart')
    const groups = buildNavGroups(true)
    expect(groups.flatMap(group => group.items).some(item => item.name === 'cart')).toBe(false)
  })

  it('Shell 外的页面不点亮任何入口', () => {
    expect(resolveActiveNav('/login')).toBe('')
    expect(resolveActiveNav('/guide/1')).toBe('')
    expect(resolveActiveNav('/feedback')).toBe('')
  })

  it('佣金信息页入口已下线：路由保留但不点亮任何侧边入口', () => {
    // 旧链接仍可打开（resolveActiveNav 保留映射），侧边菜单已无对应项
    expect(resolveActiveNav('/commissions')).toBe('commissions')
    const groups = buildNavGroups(true)
    expect(groups.flatMap(group => group.items).some(item => item.name === 'commissions')).toBe(false)
  })
})
