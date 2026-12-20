import { describe, expect, it } from 'vitest'
import {
  buildNavGroups,
  buildNavItems,
  resolveActiveNav,
  resolveActiveParent
} from '../userNav'

describe('userNav · 入口清单', () => {
  it('访客只有「产品大厅」+「我的」，不出现业务入口与收款信息', () => {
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

  it('我的收藏 / 收款信息为「我的」的二级入口，只进侧边分组', () => {
    const groups = buildNavGroups(true)
    const all = groups.flatMap(group => group.items)
    // 佣金信息入口已下线（能力整合进「交单中心 - 已收单」），侧边菜单不再出现
    expect(all.map(item => item.name)).toEqual([
      'home', 'submission', 'notifications', 'profile', 'cart', 'payment'
    ])
    expect(all.map(item => item.label)).not.toContain('佣金信息')

    const cart = all.find(item => item.name === 'cart')
    expect(cart).toMatchObject({
      label: '我的收藏',
      path: '/cart',
      parent: 'profile',
      badge: 'favorite'
    })

    const payment = all.find(item => item.name === 'payment')
    expect(payment).toMatchObject({ path: '/profile/payment', parent: 'profile' })

    // 二级入口不参与底部 Tab / 顶部导航
    const bottomNames = buildNavItems(true).map(item => item.name)
    expect(bottomNames).not.toContain('cart')
    expect(bottomNames).not.toContain('commissions')
  })

  it('角标数据源：交单与结算在底部，收藏在「我的」二级入口', () => {
    const bottomBadges = buildNavItems(true)
      .filter(item => item.badge)
      .map(item => item.badge)
    expect(bottomBadges).toEqual(['submission', 'notifications'])

    const allBadges = buildNavGroups(true)
      .flatMap(group => group.items)
      .filter(item => item.badge)
      .map(item => item.badge)
    expect(allBadges).toEqual(['submission', 'notifications', 'favorite'])
  })
})

describe('userNav · 路由高亮', () => {
  it('产品详情并入产品大厅', () => {
    expect(resolveActiveNav('/home')).toBe('home')
    expect(resolveActiveNav('/product/abc')).toBe('home')
  })

  it('一级页按前缀匹配', () => {
    expect(resolveActiveNav('/submission')).toBe('submission')
    expect(resolveActiveNav('/profile')).toBe('profile')
    expect(resolveActiveNav('/profile/')).toBe('profile')
  })

  it('结算中心页点亮「结算」一级入口，无父级', () => {
    expect(resolveActiveNav('/notifications')).toBe('notifications')
    const groups = buildNavGroups(true)
    expect(resolveActiveParent(groups, 'notifications')).toBe('')
  })

  it('收藏页高亮「我的收藏」二级入口（父级「我的」弱高亮）', () => {
    expect(resolveActiveNav('/cart')).toBe('cart')
    const groups = buildNavGroups(true)
    expect(resolveActiveParent(groups, 'cart')).toBe('profile')
  })

  it('收款信息优先于「我的」匹配', () => {
    expect(resolveActiveNav('/profile/payment')).toBe('payment')
  })

  it('Shell 外的页面不点亮任何入口', () => {
    expect(resolveActiveNav('/login')).toBe('')
    expect(resolveActiveNav('/guide/1')).toBe('')
    expect(resolveActiveNav('/feedback')).toBe('')
  })

  it('佣金信息页入口已下线：路由保留但不点亮任何侧边入口', () => {
    // 旧链接仍可打开（resolveActiveNav 保留映射），侧边菜单已无对应项，故无父级弱高亮
    expect(resolveActiveNav('/commissions')).toBe('commissions')
    const groups = buildNavGroups(true)
    expect(groups.flatMap(group => group.items).some(item => item.name === 'commissions')).toBe(false)
    expect(resolveActiveParent(groups, 'commissions')).toBe('')
  })

  it('二级项高亮时父项弱高亮，一级项无父级', () => {
    const groups = buildNavGroups(true)
    expect(resolveActiveParent(groups, 'payment')).toBe('profile')
    expect(resolveActiveParent(groups, 'profile')).toBe('')
    expect(resolveActiveParent(groups, 'home')).toBe('')
    expect(resolveActiveParent(groups, '')).toBe('')
  })
})
