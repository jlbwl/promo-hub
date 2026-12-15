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

  it('登录后 5 个 Tab 入口顺序与底部栏一致，收款信息只进侧边分组', () => {
    const items = buildNavItems(true)
    expect(items.map(item => item.name)).toEqual(['home', 'cart', 'submission', 'commissions', 'profile'])

    const groups = buildNavGroups(true)
    const all = groups.flatMap(group => group.items)
    expect(all.map(item => item.name)).toEqual([
      'home', 'cart', 'submission', 'commissions', 'profile', 'payment'
    ])

    const payment = all.find(item => item.name === 'payment')
    expect(payment).toMatchObject({ path: '/profile/payment', parent: 'profile' })
  })

  it('角标数据源与底部 Tab 一致：收藏、交单', () => {
    const badges = buildNavItems(true)
      .filter(item => item.badge)
      .map(item => item.badge)
    expect(badges).toEqual(['favorite', 'submission'])
  })
})

describe('userNav · 路由高亮', () => {
  it('产品详情并入产品大厅', () => {
    expect(resolveActiveNav('/home')).toBe('home')
    expect(resolveActiveNav('/product/abc')).toBe('home')
  })

  it('一级页按前缀匹配', () => {
    expect(resolveActiveNav('/cart')).toBe('cart')
    expect(resolveActiveNav('/submission')).toBe('submission')
    expect(resolveActiveNav('/commissions')).toBe('commissions')
    expect(resolveActiveNav('/profile')).toBe('profile')
    expect(resolveActiveNav('/profile/')).toBe('profile')
  })

  it('收款信息优先于「我的」匹配', () => {
    expect(resolveActiveNav('/profile/payment')).toBe('payment')
  })

  it('Shell 外的页面不点亮任何入口', () => {
    expect(resolveActiveNav('/login')).toBe('')
    expect(resolveActiveNav('/guide/1')).toBe('')
    expect(resolveActiveNav('/feedback')).toBe('')
  })

  it('二级项高亮时父项弱高亮，一级项无父级', () => {
    const groups = buildNavGroups(true)
    expect(resolveActiveParent(groups, 'payment')).toBe('profile')
    expect(resolveActiveParent(groups, 'profile')).toBe('')
    expect(resolveActiveParent(groups, 'home')).toBe('')
    expect(resolveActiveParent(groups, '')).toBe('')
  })
})
