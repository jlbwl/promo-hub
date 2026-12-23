/**
 * 「我的」页入口回归：「我的收藏」入口已移除（与产品大厅「只看收藏」重复），只保留「收款信息」；
 * 「佣金信息」入口同样已隐藏（回收站 / 筛选整合进「交单中心 - 已收单」），路由仍保留以兼容旧链接。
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

describe('「我的」页 · 入口清单', () => {
  beforeEach(() => {
    routerState.push.mockClear()
  })

  it('功能栏只剩「收款信息」，「我的收藏」入口已移除，也不再出现「佣金信息」', () => {
    const wrapper = mountProfile()
    const cells = wrapper.findAll('.van-cell').map(node => node.text())
    expect(cells).toEqual(['收款信息', '修改密码', '关于我们', '联系客服'])
    expect(cells.join('|')).not.toContain('我的收藏')
    expect(cells.join('|')).not.toContain('佣金信息')
  })

  it('唯一跳转入口是「收款信息」，不再跳转收藏页 /cart（该路由仍保留，旧链接可直接打开）', async () => {
    const wrapper = mountProfile()
    await wrapper.findAll('.van-cell')[0].trigger('click')
    expect(routerState.push).toHaveBeenCalledTimes(1)
    expect(routerState.push).toHaveBeenCalledWith('/profile/payment')
    expect(routerState.push).not.toHaveBeenCalledWith('/cart')
  })
})
