import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import AppSidebar from '../AppSidebar.vue'
import { buildNavGroups } from '../userNav'

const mountSidebar = (options: {
  isLoggedIn: boolean
  activeName: string
  badges?: Record<string, number>
}) => mount(AppSidebar, {
  props: {
    groups: buildNavGroups(options.isLoggedIn),
    activeName: options.activeName as never,
    badges: options.badges
  },
  global: { stubs: { 'van-icon': true } }
})

describe('AppSidebar', () => {
  it('登录后渲染 5 个一级入口（含桌面专属「我要放单」），分组标题齐全', () => {
    const wrapper = mountSidebar({ isLoggedIn: true, activeName: 'home' })
    const labels = wrapper.findAll('.app-sidebar__item').map(node => node.text())
    // 收款信息改为「我的」页内弹层，收藏与佣金信息入口也已下线
    expect(labels).toEqual(['产品大厅', '交单', '结算', '我要放单', '我的'])
    expect(labels).not.toContain('收款信息')
    expect(labels).not.toContain('我的收藏')
    expect(labels).not.toContain('佣金信息')

    const titles = wrapper.findAll('.app-sidebar__group-title').map(node => node.text())
    expect(titles).toEqual(['选品', '我的业务', '账户'])
  })

  it('访客只渲染「产品大厅」与「我的」', () => {
    const wrapper = mountSidebar({ isLoggedIn: false, activeName: 'home' })
    expect(wrapper.findAll('.app-sidebar__item').map(node => node.text())).toEqual(['产品大厅', '我的'])
    expect(wrapper.find('.app-sidebar__group-title').text()).toBe('选品')
  })

  it('当前路由项高亮并标记 aria-current', () => {
    const wrapper = mountSidebar({ isLoggedIn: true, activeName: 'submission' })
    const active = wrapper.findAll('.app-sidebar__item--active')
    expect(active).toHaveLength(1)
    expect(active[0].text()).toBe('交单')
    expect(active[0].attributes('aria-current')).toBe('page')
  })

  it('已下线的收藏页（activeName=cart）不点亮任何入口', () => {
    const wrapper = mountSidebar({ isLoggedIn: true, activeName: 'cart' })
    expect(wrapper.findAll('.app-sidebar__item--active')).toHaveLength(0)
  })

  it('角标：0 不渲染，超过 99 收敛为 99+', () => {
    const empty = mountSidebar({ isLoggedIn: true, activeName: 'home', badges: { submission: 0, notifications: 0 } })
    expect(empty.findAll('.app-sidebar__badge')).toHaveLength(0)

    const many = mountSidebar({ isLoggedIn: true, activeName: 'home', badges: { submission: 128 } })
    expect(many.findAll('.app-sidebar__badge').map(node => node.text())).toEqual(['99+'])

    // 未读结算批次角标同样走这一份渲染逻辑
    const unread = mountSidebar({ isLoggedIn: true, activeName: 'notifications', badges: { notifications: 5 } })
    expect(unread.findAll('.app-sidebar__badge').map(node => node.text())).toEqual(['5'])
  })

  it('点击入口抛出 select 事件，由布局层复用访客拦截与跳转', async () => {
    const wrapper = mountSidebar({ isLoggedIn: true, activeName: 'home' })
    await wrapper.findAll('.app-sidebar__item')[1].trigger('click')
    const emitted = wrapper.emitted('select')
    expect(emitted).toHaveLength(1)
    expect((emitted?.[0][0] as { name: string }).name).toBe('submission')
  })
})
