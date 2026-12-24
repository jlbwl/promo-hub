/**
 * 「我的」页入口回归：「收款信息」与「修改密码 / 关于我们 / 联系客服」并列，
 * 点击后在当前页打开弹层，不再跳转二级页面；
 * 「我的收藏」「佣金信息」入口保持下线（路由仍保留以兼容旧链接）。
 */
/* eslint-disable vue/one-component-per-file */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import ProfileView from '../../ProfileView.vue'

const routerState = vi.hoisted(() => ({ push: vi.fn() }))
const paymentOpen = vi.hoisted(() => vi.fn())
const aboutOpen = vi.hoisted(() => vi.fn())

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerState.push }),
  useRoute: () => ({ path: '/profile' }),
}))

vi.mock('vant', () => ({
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

const GroupStub = defineComponent({
  template: '<div class="van-cell-group"><slot /></div>',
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

// 收款信息弹层：只验证「打开」被调用，弹层内部行为由其自身单测覆盖
const PaymentInfoDialogStub = defineComponent({
  name: 'PaymentInfoDialog',
  setup(_, { expose }) {
    expose({ open: paymentOpen })
    return () => h('div', { class: 'payment-dialog-stub' })
  },
})

const AboutDialogStub = defineComponent({
  name: 'AboutDialog',
  setup(_, { expose }) {
    expose({ open: aboutOpen })
    return () => h('div', { class: 'about-dialog-stub' })
  },
})

const stubs = {
  'van-pull-refresh': PassthroughStub,
  'van-cell-group': GroupStub,
  'van-cell': VanCellStub,
  'van-button': PassthroughStub,
  'van-dialog': PassthroughStub,
  PaymentInfoDialog: PaymentInfoDialogStub,
  AboutDialog: AboutDialogStub,
  PasswordDialog: true,
  ContactServiceDialog: true,
}

const mountProfile = () => mount(ProfileView, { global: { stubs } })

describe('「我的」页 · 入口清单', () => {
  beforeEach(() => {
    routerState.push.mockClear()
    paymentOpen.mockClear()
    aboutOpen.mockClear()
  })

  it('四个功能按钮并列，不再出现「我的收藏」「佣金信息」', () => {
    const wrapper = mountProfile()
    const cells = wrapper.findAll('.van-cell').map(node => node.text())
    expect(cells).toEqual(['收款信息', '修改密码', '关于我们', '联系客服'])
    expect(wrapper.findAll('.van-cell-group')).toHaveLength(1)
    expect(cells.join('|')).not.toContain('我的收藏')
    expect(cells.join('|')).not.toContain('佣金信息')
  })

  it('点击「收款信息」在当前页打开弹层，不再跳转 /profile/payment', async () => {
    const wrapper = mountProfile()
    await wrapper.findAll('.van-cell')[0].trigger('click')
    expect(paymentOpen).toHaveBeenCalledTimes(1)
    expect(routerState.push).not.toHaveBeenCalled()
  })

  it('点击「关于我们」打开底部弹层，不再弹居中 Alert', async () => {
    const wrapper = mountProfile()
    await wrapper.findAll('.van-cell')[2].trigger('click')
    expect(aboutOpen).toHaveBeenCalledTimes(1)
    expect(routerState.push).not.toHaveBeenCalled()
  })
})
