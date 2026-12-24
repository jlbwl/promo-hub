/**
 * 底部导航回归：佣金从底部 Tab 移除（收进「我的 - 佣金信息」），
 * 打开佣金页时底栏仍在，且不会出现已删除 Tab 的选中态。
 */
/* eslint-disable vue/one-component-per-file */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, reactive } from 'vue'
import { mount } from '@vue/test-utils'
import TabbarLayout from '../TabbarLayout.vue'
import { resetHallSearch, useHallSearch } from '../../composables/useHallSearch'

const routerState = vi.hoisted(() => ({ path: '/profile', push: vi.fn() }))

vi.mock('vue-router', () => ({
  useRoute: () => reactive({ path: routerState.path }),
  useRouter: () => ({ push: routerState.push }),
}))

vi.mock('vant', () => ({
  showConfirmDialog: vi.fn(),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn().mockResolvedValue({ code: 0, data: [] }),
}))

const VanTabbarStub = defineComponent({
  name: 'VanTabbar',
  props: { modelValue: { type: String, default: '' } },
  template: '<div class="van-tabbar"><slot /></div>',
})

const VanTabbarItemStub = defineComponent({
  name: 'VanTabbarItem',
  props: {
    to: { type: String, default: '' },
    name: { type: String, default: '' },
    icon: { type: String, default: '' },
    badge: { type: [String, Number], default: '' },
  },
  template: '<div class="tabbar-item">{{ $props.name }}<slot /></div>',
})

const stubs = {
  'van-tabbar': VanTabbarStub,
  'van-tabbar-item': VanTabbarItemStub,
  'van-icon': true,
  'van-badge': true,
  AppSidebar: true,
  IcpFooter: true,
  'router-view': true,
}

const mountLayout = (path: string, loggedIn: boolean) => {
  routerState.path = path
  if (loggedIn) localStorage.setItem('user_token', 'test-token')
  else localStorage.removeItem('user_token')
  return mount(TabbarLayout, { global: { stubs } })
}

const tabLabels = (wrapper: ReturnType<typeof mountLayout>) =>
  wrapper.findAll('.van-tabbar .tabbar-item').map(node => node.text())

describe('底部导航 · 佣金入口', () => {
  beforeEach(() => {
    routerState.push.mockClear()
  })

  it('登录后底部为产品大厅 / 交单 / 结算 / 我的，不再有收藏与佣金', () => {
    const wrapper = mountLayout('/home', true)
    const labels = tabLabels(wrapper)
    expect(labels).toHaveLength(4)
    expect(labels.join('')).toContain('产品大厅')
    expect(labels.join('')).toContain('交单')
    expect(labels.join('')).toContain('结算')
    expect(labels.join('')).toContain('我的')
    expect(labels.join('')).not.toContain('收藏')
    expect(labels.join('')).not.toContain('佣金')
  })

  it('访客底部只有产品大厅与我的', () => {
    const wrapper = mountLayout('/home', false)
    expect(tabLabels(wrapper)).toHaveLength(2)
  })

  it('打开已下线入口的页面时，底栏不会把已删除的 Tab 当作选中项', () => {
    for (const path of ['/commissions', '/cart']) {
      const wrapper = mountLayout(path, true)
      expect(tabLabels(wrapper)).toHaveLength(4)

      const tabbar = wrapper.findComponent(VanTabbarStub)
      expect(['home', 'submission', 'notifications', 'profile']).toContain(tabbar.props('modelValue'))
    }
  })

  it('收款信息旧路由并入「我的」，底栏高亮「我的」而不是二级项', () => {
    const wrapper = mountLayout('/profile/payment', true)
    expect(tabLabels(wrapper)).toHaveLength(4)
    expect(wrapper.findComponent(VanTabbarStub).props('modelValue')).toBe('profile')
  })
})

/**
 * 底栏中间凸起的搜索键：唤起产品大厅的聚焦搜索面板
 */
describe('底部导航 · 搜索键', () => {
  beforeEach(() => {
    routerState.push.mockClear()
    resetHallSearch()
  })

  it('在产品大厅点击搜索键直接打开面板，不额外跳转', async () => {
    const wrapper = mountLayout('/home', true)
    const fab = wrapper.find('.tabbar-search-fab')

    expect(fab.exists()).toBe(true)
    await fab.trigger('click')

    expect(useHallSearch().visible.value).toBe(true)
    expect(routerState.push).not.toHaveBeenCalled()
  })

  it('在其他 Tab 页点击搜索键先回到产品大厅，再打开面板', async () => {
    const wrapper = mountLayout('/profile', true)

    await wrapper.find('.tabbar-search-fab').trigger('click')

    expect(routerState.push).toHaveBeenCalledWith('/home')
    expect(useHallSearch().visible.value).toBe(true)
  })

  it('产品详情页不展示搜索键', () => {
    const wrapper = mountLayout('/product/p1', true)
    expect(wrapper.find('.tabbar-search-fab').attributes('style')).toContain('display: none')
  })
})
