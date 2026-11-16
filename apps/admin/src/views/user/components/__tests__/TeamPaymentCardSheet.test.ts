/**
 * 收款方式抽屉：有卡渲染四项字段与双码、临时数据标记；无卡给出明确提示。
 */
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import TeamPaymentCardSheet from '../TeamPaymentCardSheet.vue'
import type { CustomerItem } from '../../../customer/utils'

const ElDrawerStub = defineComponent({
  name: 'ElDrawer',
  props: ['modelValue', 'direction', 'size', 'appendToBody'],
  emits: ['update:modelValue'],
  setup(_, { slots }) {
    return () =>
      h('div', { class: 'drawer-stub' }, [
        h('div', { class: 'drawer-header' }, slots.header?.()),
        h('div', { class: 'drawer-body' }, slots.default?.()),
        slots.footer ? h('div', { class: 'drawer-footer' }, slots.footer()) : null,
      ])
  },
})

const ElImageStub = defineComponent({
  name: 'ElImage',
  props: ['src', 'previewSrcList', 'fit', 'previewTeleported', 'hideOnClickModal'],
  setup(props, { slots }) {
    return () =>
      props.src
        ? h('img', { class: 'el-image-stub', src: props.src })
        : h('div', { class: 'el-image-empty-stub' }, slots.error?.())
  },
})

const ElTagStub = defineComponent({
  name: 'ElTag',
  props: ['type', 'size'],
  setup(_, { slots }) {
    return () => h('span', { class: 'tag-stub' }, slots.default?.())
  },
})

const ElButtonStub = defineComponent({
  name: 'ElButton',
  emits: ['click'],
  setup(_, { slots, emit }) {
    return () => h('button', { class: 'button-stub', onClick: () => emit('click') }, slots.default?.())
  },
})

const makeCard = (patch: Partial<CustomerItem> = {}): CustomerItem => ({
  id: 'cust_1',
  groupName: '云帆科技',
  contactName: '张三',
  payMethod: 'alipay',
  payMethodLabel: '支付宝',
  cardNo: '工商银行 6222',
  alipayAccount: '15903634400',
  alipayQrUrl: '/uploads/qrcodes/qr_a.png',
  wechatQrUrl: '/uploads/qrcodes/qr_w.png',
  hasQrCode: true,
  searchCount: 1,
  status: 'active',
  statusLabel: '启用',
  source: 'manual',
  ...patch,
})

const mountSheet = (card: CustomerItem | null, props: Record<string, unknown> = {}) =>
  mount(TeamPaymentCardSheet, {
    props: {
      visible: true,
      loading: false,
      loadError: false,
      teamName: '云帆科技',
      card,
      ...props,
    },
    global: {
      stubs: {
        ElDrawer: ElDrawerStub,
        ElImage: ElImageStub,
        ElTag: ElTagStub,
        ElButton: ElButtonStub,
      },
    },
  })

describe('TeamPaymentCardSheet', () => {
  it('有卡：按顺序展示团队名称、收款人名字、支付宝号码、备注/卡号与双码', () => {
    const wrapper = mountSheet(makeCard())
    const rows = wrapper.findAll('.info-row').map((row) => row.text())

    expect(rows).toEqual([
      '团队名称云帆科技',
      '收款人名字张三',
      '支付宝号码15903634400',
      '备注/卡号工商银行 6222',
    ])
    expect(wrapper.findAll('.qr-label').map((item) => item.text())).toEqual([
      '支付宝收款码',
      '微信收款码',
    ])
    expect(wrapper.findAll('img.el-image-stub')).toHaveLength(2)
    expect(wrapper.find('.drawer-footer').text()).toContain('如需编辑，请返回「团队收款信息」页操作')
  })

  it('临时数据卡打标；未上传的一侧显示占位', () => {
    const wrapper = mountSheet(
      makeCard({ isTemporary: true, alipayQrUrl: '/uploads/qrcodes/qr_a.png', wechatQrUrl: '' })
    )

    expect(wrapper.find('.tag-stub').text()).toBe('临时数据')
    const placeholders = wrapper.findAll('.qr-placeholder')
    expect(placeholders).toHaveLength(1)
    expect(placeholders[0].text()).toBe('未上传')
  })

  it('无卡：明确提示未创建收款信息，不渲染空卡片', () => {
    const wrapper = mountSheet(null)

    expect(wrapper.text()).toContain('该团队尚未创建收款信息')
    expect(wrapper.find('.payment-card').exists()).toBe(false)
    expect(wrapper.find('.drawer-footer').exists()).toBe(false)
  })

  it('加载失败：提示失败并给重试入口', async () => {
    const wrapper = mountSheet(null, { loadError: true })
    expect(wrapper.text()).toContain('收款信息加载失败')

    await wrapper.find('.button-stub').trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })
})
