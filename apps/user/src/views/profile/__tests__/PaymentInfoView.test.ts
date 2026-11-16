/**
 * 收款信息页：团队名称/收款人名字只读展示顺序与空值兜底，支付宝号码仍可编辑。
 * Vant 组件使用 stub，只验证页面自身渲染。
 */
/* eslint-disable vue/one-component-per-file */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import PaymentInfoView from '../PaymentInfoView.vue'
import { get } from '@promo/shared/utils/request'

vi.mock('vue-router', () => ({ useRouter: () => ({ back: vi.fn() }) }))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showImagePreview: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))

const mockGet = vi.mocked(get)

const PassthroughStub = defineComponent({
  template: '<div><slot /></div>',
})

const VanFieldStub = defineComponent({
  name: 'VanField',
  props: {
    modelValue: { type: String, default: '' },
    label: { type: String, default: '' },
    placeholder: { type: String, default: '' },
  },
  template: '<div class="van-field-stub" :data-label="label" :data-placeholder="placeholder">{{ label }}:{{ modelValue }}</div>',
})

const VanButtonStub = defineComponent({
  name: 'VanButton',
  emits: ['click'],
  template: '<button class="van-button-stub" @click="$emit(\'click\')"><slot /></button>',
})

const mountView = () =>
  mount(PaymentInfoView, {
    global: {
      stubs: {
        'van-nav-bar': true,
        'van-loading': true,
        'van-icon': true,
        'van-cell-group': PassthroughStub,
        'van-uploader': PassthroughStub,
        'van-field': VanFieldStub,
        'van-button': VanButtonStub,
      },
    },
  })

const makeCard = (patch: Record<string, unknown> = {}) => ({
  code: 0,
  message: 'ok',
  data: {
    teamName: '金卢比22',
    contactName: '张三',
    alipayAccount: '15903634400',
    alipayQr: null,
    wechatQr: null,
    ...patch,
  },
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PaymentInfoView', () => {
  it('按团队名称、收款人名字顺序只读展示', async () => {
    mockGet.mockResolvedValue(makeCard())
    const wrapper = mountView()
    await flushPromises()

    const items = wrapper.findAll('.info-item')
    expect(items.map((node) => node.text())).toEqual([
      '团队名称金卢比22',
      '收款人名字张三',
    ])
  })

  it('收款人名字为空时显示「未填写」，且支付宝号码仍为可编辑字段', async () => {
    mockGet.mockResolvedValue(makeCard({ contactName: '' }))
    const wrapper = mountView()
    await flushPromises()

    const items = wrapper.findAll('.info-item')
    expect(items[1].text()).toBe('收款人名字未填写')

    const field = wrapper.find('.van-field-stub')
    expect(field.attributes('data-label')).toBe('支付宝号码')
    expect(field.text()).toContain('15903634400')
  })

  it('支付宝号码为空时输入框提示「未填写」', async () => {
    mockGet.mockResolvedValue(makeCard({ alipayAccount: '' }))
    const wrapper = mountView()
    await flushPromises()

    const field = wrapper.find('.van-field-stub')
    expect(field.attributes('data-placeholder')).toContain('未填写')
  })
})
