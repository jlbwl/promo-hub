/**
 * 「我的」页入口回归：收款信息那一栏同时提供「佣金信息」，
 * 佣金从底部 Tab 移除后仍可从「我的」进入原佣金页（复用 /commissions 路由与页面组件）。
 */
/* eslint-disable vue/one-component-per-file */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import ProfileView from '../../ProfileView.vue'

const routerState = vi.hoisted(() => ({ push: vi.fn() }))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerState.push }),
  useRoute: () => ({ path: '/profile' }),
}))

vi.mock('vant', () => ({
  showDialog: vi.fn(),
  showToast: vi.fn(),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn().mockResolvedValue({ code: 0, data: null }),
  post: vi.fn().mockResolvedValue({ code: 0 }),
  clearAuthStorage: vi.fn(),
  getRefreshToken: vi.fn(() => ''),
}))

// UserHeader 内部用 `@/components/*` 自引用，单测环境未映射该别名：直接桩掉表头，只验证入口区
vi.mock('../components/UserHeader.vue', () => ({
  default: defineComponent({ name: 'UserHeader', template: '<div class="user-header" />' }),
}))

const PassthroughStub = defineComponent({
  template: '<div><slot /></div>',
})

// van-cell：把 title 渲染成可断言文本，点击事件透传到根元素（未声明 emits 即为原生监听）
const VanCellStub = defineComponent({
  name: 'VanCell',
  props: {
    title: { type: String, default: '' },
    icon: { type: String, default: '' },
    isLink: { type: Boolean, default: false },
  },
  template: '<div class="van-cell">{{ title }}<slot /></div>',
})

const stubs = {
  'van-pull-refresh': PassthroughStub,
  'van-cell-group': PassthroughStub,
  'van-cell': VanCellStub,
  'van-button': PassthroughStub,
  'van-dialog': PassthroughStub,
  PasswordDialog: true,
  ContactServiceDialog: true,
}

const mountProfile = () => mount(ProfileView, { global: { stubs } })

describe('「我的」页 · 我的收藏 / 佣金信息入口', () => {
  beforeEach(() => {
    routerState.push.mockClear()
  })

  it('收款信息同一栏里提供「我的收藏」与「佣金信息」入口', () => {
    const wrapper = mountProfile()
    const cells = wrapper.findAll('.van-cell').map(node => node.text())
    expect(cells.slice(0, 3)).toEqual(['我的收藏', '收款信息', '佣金信息'])
  })

  it('点击「我的收藏」跳转收藏页 /cart（底部 Tab 已移除收藏）', async () => {
    const wrapper = mountProfile()
    await wrapper.findAll('.van-cell')[0].trigger('click')
    expect(routerState.push).toHaveBeenCalledWith('/cart')
  })

  it('点击「佣金信息」跳转原佣金页 /commissions（复用页面组件，不是已删除的 Tab）', async () => {
    const wrapper = mountProfile()
    const commissionCell = wrapper.findAll('.van-cell')[2]
    await commissionCell.trigger('click')
    expect(routerState.push).toHaveBeenCalledWith('/commissions')
  })

  it('点击「收款信息」仍跳转原有的收款信息页', async () => {
    const wrapper = mountProfile()
    await wrapper.findAll('.van-cell')[1].trigger('click')
    expect(routerState.push).toHaveBeenCalledWith('/profile/payment')
  })
})
