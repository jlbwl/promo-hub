/**
 * 客户卡片视图：网格卡片渲染、收款码缩略图与占位、换码/编辑/删除事件、视图偏好持久化。
 * el-* 组件使用 stub，只验证组件自身行为。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import CustomerCardGrid from '../components/CustomerCardGrid.vue'
import { type CustomerItem } from '../utils'

const ElImageStub = defineComponent({
  name: 'ElImage',
  props: ['src', 'previewSrcList', 'fit', 'previewTeleported', 'hideOnClickModal'],
  setup(props, { slots }) {
    return () =>
      props.src
        ? h('img', { class: 'el-image-stub', src: props.src, 'data-fit': props.fit })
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

const makeCustomer = (patch: Partial<CustomerItem> = {}): CustomerItem => ({
  id: 'cust_1',
  groupName: '10302032云帆科技',
  contactName: '张三',
  payMethod: 'wechat',
  payMethodLabel: '微信',
  cardNo: '卡A',
  hasQrCode: false,
  searchCount: 8,
  status: 'active',
  statusLabel: '启用',
  source: 'manual',
  createdAt: '2026-11-01 10:00:00',
  updatedAt: '2026-11-02 10:00:00',
  ...patch,
})

const mountGrid = (data: CustomerItem[]) =>
  mount(CustomerCardGrid, {
    props: { data, loading: false },
    global: {
      directives: { loading: {} },
      stubs: {
        ElImage: ElImageStub,
        ElTag: ElTagStub,
        ElButton: ElButtonStub,
      },
    },
  })

beforeEach(() => {
  window.localStorage.clear()
})

describe('CustomerCardGrid', () => {
  it('渲染群号与收款方式标签', () => {
    const wrapper = mountGrid([makeCustomer()])

    expect(wrapper.find('.card-title').text()).toContain('#10302032云帆科技')
    expect(wrapper.find('.tag-stub').text()).toBe('微信')
  })

  it('临时数据卡打「临时数据」标签并加卡片标识，正常卡不打', () => {
    const wrapper = mountGrid([
      makeCustomer({ id: 'cust_temp', isTemporary: true }),
      makeCustomer({ id: 'cust_ok', isTemporary: false }),
    ])

    const cards = wrapper.findAll('.customer-card')
    expect(cards[0].classes()).toContain('is-temporary')
    expect(cards[0].text()).toContain('临时数据')
    expect(cards[1].classes()).not.toContain('is-temporary')
    expect(cards[1].text()).not.toContain('临时数据')
  })

  it('有收款码时渲染缩略图，并使用 contain 避免裁掉二维码边缘', () => {
    const wrapper = mountGrid([makeCustomer({ qrCodeUrl: '/uploads/qrcodes/qr_1.jpg', hasQrCode: true })])

    const image = wrapper.find('.el-image-stub')
    expect(image.exists()).toBe(true)
    expect(image.attributes('src')).toBe('/uploads/qrcodes/qr_1.jpg')
    expect(image.attributes('data-fit')).toBe('contain')
    expect(wrapper.text()).not.toContain('未上传收款码')
  })

  it('展示收款人名字（复用对接人字段）', () => {
    const wrapper = mountGrid([makeCustomer({ contactName: '李四' })])
    const row = wrapper.findAll('.info-row').find((node) => node.text().includes('收款人名字:'))

    expect(row).toBeTruthy()
    expect(row!.find('.info-value').text()).toBe('李四')
  })

  it('没有收款人名字时显示「未填写」', () => {
    const wrapper = mountGrid([makeCustomer({ contactName: '' })])
    const row = wrapper.findAll('.info-row').find((node) => node.text().includes('收款人名字:'))

    expect(row!.find('.info-value').text()).toBe('未填写')
  })

  it('展示团队填写的支付宝号码', () => {
    const wrapper = mountGrid([makeCustomer({ alipayAccount: '15903634400' })])

    expect(wrapper.text()).toContain('支付宝号码:')
    expect(wrapper.text()).toContain('15903634400')
  })

  it('没有支付宝号码时显示「未填写」', () => {
    const wrapper = mountGrid([makeCustomer()])
    const row = wrapper.findAll('.info-row').find((node) => node.text().includes('支付宝号码:'))

    expect(row).toBeTruthy()
    expect(row!.find('.info-value').text()).toBe('未填写')
  })

  it('非临时数据卡的信息行只保留收款人名字与支付宝号码，不展示备注/卡号', () => {
    const wrapper = mountGrid([makeCustomer({ isTemporary: false })])
    const labels = wrapper.findAll('.info-row > span:first-child').map((node) => node.text())
    const bodyChildren = Array.from(wrapper.find('.card-body').element.children).map(
      (node) => node.className
    )

    expect(labels).toEqual(['收款人名字:', '支付宝号码:'])
    expect(wrapper.text()).not.toContain('备注/卡号')
    expect(bodyChildren[bodyChildren.length - 1]).toContain('qr-section')
  })

  it('临时数据卡继续展示备注/卡号的历史值', () => {
    const wrapper = mountGrid([makeCustomer({ isTemporary: true, cardNo: '工商银行 6222' })])
    const row = wrapper.findAll('.info-row').find((node) => node.text().includes('备注/卡号:'))

    expect(wrapper.findAll('.info-row > span:first-child').map((node) => node.text())).toEqual([
      '收款人名字:',
      '支付宝号码:',
      '备注/卡号:',
    ])
    expect(row!.find('.info-value').text()).toBe('工商银行 6222')
  })

  it('用户端上传的支付宝/微信收款码分别渲染，各占一半区域', () => {
    const wrapper = mountGrid([
      makeCustomer({
        hasQrCode: true,
        alipayQrUrl: '/uploads/qrcodes/qr_alipay.png',
        wechatQrUrl: '/uploads/qrcodes/qr_wechat.png',
      }),
    ])

    const images = wrapper.findAll('.el-image-stub')
    expect(images).toHaveLength(2)
    expect(images[0].attributes('src')).toBe('/uploads/qrcodes/qr_alipay.png')
    expect(images[1].attributes('src')).toBe('/uploads/qrcodes/qr_wechat.png')
    expect(wrapper.findAll('.qr-label').map((node) => node.text())).toEqual(['支付宝', '微信'])
  })

  it('只有一侧收款码时，另一侧显示「未上传」占位', () => {
    const wrapper = mountGrid([
      makeCustomer({ hasQrCode: true, alipayQrUrl: '/uploads/qrcodes/qr_alipay.png' }),
    ])

    expect(wrapper.findAll('.el-image-stub')).toHaveLength(1)
    expect(wrapper.findAll('.qr-placeholder').map((node) => node.text())).toEqual(['未上传'])
  })

  it('没有收款码时显示中性占位文案', () => {
    const wrapper = mountGrid([makeCustomer({ qrCodeUrl: '' })])

    expect(wrapper.find('.el-image-stub').exists()).toBe(false)
    expect(wrapper.find('.qr-placeholder').text()).toBe('未上传收款码')
  })

  it('临时数据卡显示编辑、换码、删除三个操作按钮', () => {
    const wrapper = mountGrid([makeCustomer({ isTemporary: true })])

    expect(wrapper.find('.card-footer').exists()).toBe(true)
    expect(wrapper.findAll('.button-stub').map((node) => node.text())).toEqual([
      '编辑',
      '换码',
      '删除',
    ])
  })

  it('非临时数据卡只渲染「修改收款信息」按钮，不含删除与换码', () => {
    const wrapper = mountGrid([makeCustomer({ isTemporary: false })])

    expect(wrapper.find('.card-footer').exists()).toBe(true)
    expect(wrapper.findAll('.button-stub').map((node) => node.text())).toEqual(['修改收款信息'])
  })

  it('点击非临时卡的「修改收款信息」抛出 edit-payment-info', async () => {
    const row = makeCustomer({ id: 'cust_bound', isTemporary: false })
    const wrapper = mountGrid([row])

    await wrapper.find('.button-stub').trigger('click')

    const events = wrapper.emitted('edit-payment-info')
    expect(events).toHaveLength(1)
    expect(events![0][0]).toMatchObject({ id: 'cust_bound' })
  })

  it('点击换码并选择文件后抛出 replace-qrcode', async () => {
    const row = makeCustomer({ isTemporary: true })
    const wrapper = mountGrid([row])

    const buttons = wrapper.findAll('.button-stub')
    const replaceButton = buttons.find(button => button.text() === '换码')
    expect(replaceButton).toBeTruthy()
    await replaceButton!.trigger('click')

    const input = wrapper.find('input[type="file"]')
    const file = new File(['x'], 'qr.png', { type: 'image/png' })
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')

    const events = wrapper.emitted('replace-qrcode')
    expect(events).toHaveLength(1)
    expect(events![0][0]).toMatchObject({ id: 'cust_1' })
    expect(events![0][1]).toBe(file)
  })

  it('未选文件时不触发换码，编辑与删除正常抛出', async () => {
    const row = makeCustomer({ isTemporary: true })
    const wrapper = mountGrid([row])

    const input = wrapper.find('input[type="file"]')
    await input.trigger('change')
    expect(wrapper.emitted('replace-qrcode')).toBeUndefined()

    const buttons = wrapper.findAll('.button-stub')
    await buttons.find(button => button.text() === '编辑')!.trigger('click')
    await buttons.find(button => button.text() === '删除')!.trigger('click')

    expect(wrapper.emitted('edit')?.[0][0]).toMatchObject({ id: 'cust_1' })
    expect(wrapper.emitted('delete')?.[0][0]).toMatchObject({ id: 'cust_1' })
  })

  it('无数据时显示空态', () => {
    const wrapper = mountGrid([])

    expect(wrapper.find('.card-grid-empty').text()).toBe('暂无客户数据')
    expect(wrapper.find('.customer-grid').exists()).toBe(false)
  })
})
