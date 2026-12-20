/**
 * 「我的」页入口回归：「我的收藏」与「收款信息」保留；
 * 「佣金信息」入口已隐藏（回收站 / 筛选整合进「交单中心 - 已收单」），路由仍保留以兼容旧链接。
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

describe('「我的」页 · 我的收藏 / 收款信息入口', () => {
  beforeEach(() => {
    routerState.push.mockClear()
  })

  it('功能栏只保留「我的收藏」与「收款信息」，不再出现「佣金信息」', () => {
    const wrapper = mountProfile()
    const cells = wrapper.findAll('.van-cell').map(node => node.text())
    expect(cells.slice(0, 2)).toEqual(['我的收藏', '收款信息'])
    expect(cells.join('|')).not.toContain('佣金信息')
  })

  it('点击「我的收藏」跳转收藏页 /cart（底部 Tab 已移除收藏）', async () => {
    const wrapper = mountProfile()
    await wrapper.findAll('.van-cell')[0].trigger('click')
    expect(routerState.push).toHaveBeenCalledWith('/cart')
  })

  it('点击「收款信息」仍跳转原有的收款信息页', async () => {
    const wrapper = mountProfile()
    await wrapper.findAll('.van-cell')[1].trigger('click')
    expect(routerState.push).toHaveBeenCalledWith('/profile/payment')
  })
})
