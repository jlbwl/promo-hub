/**
 * 联系客服弹窗：微信内直接跳转企业微信客服；非微信降级为二维码 + 浏览器直开兜底。
 * Vant 组件使用 stub，二维码与客服链接能力按模块 mock，只验证弹窗自身行为。
 */
/* eslint-disable vue/one-component-per-file */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { showToast } from 'vant'
import ContactServiceDialog from '../components/ContactServiceDialog.vue'
import {
  getCustomerServiceUrl,
  jumpToCustomerService,
  resolveCustomerServiceChannel,
} from '../../../utils/customerService'

const { toDataURL } = vi.hoisted(() => ({
  toDataURL: vi.fn(async () => 'data:image/png;base64,CUSTOMER'),
}))

vi.mock('qrcode', () => ({ default: { toDataURL } }))

vi.mock('vant', () => ({
  showToast: vi.fn(),
}))

vi.mock('../../../utils/customerService', () => ({
  getCustomerServiceUrl: vi.fn(() => 'https://work.weixin.qq.com/kfid/kfc_test'),
  resolveCustomerServiceChannel: vi.fn(() => 'qr'),
  jumpToCustomerService: vi.fn(),
}))

const mockChannel = vi.mocked(resolveCustomerServiceChannel)
const mockJump = vi.mocked(jumpToCustomerService)
const mockUrl = vi.mocked(getCustomerServiceUrl)
const mockToast = vi.mocked(showToast)

const VanPopupStub = defineComponent({
  name: 'VanPopup',
  props: { show: { type: Boolean, default: false } },
  emits: ['update:show'],
  setup(props, { slots }) {
    return () => (props.show ? h('div', { class: 'van-popup-stub' }, slots.default?.()) : null)
  },
})

const VanButtonStub = defineComponent({
  name: 'VanButton',
  emits: ['click'],
  setup(_, { slots, emit }) {
    return () =>
      h('button', { class: 'van-button-stub', onClick: () => emit('click') }, slots.default?.())
  },
})

const mountDialog = () =>
  mount(ContactServiceDialog, {
    global: {
      stubs: {
        'van-popup': VanPopupStub,
        'van-button': VanButtonStub,
        'van-icon': true,
        'van-loading': true,
      },
    },
  })

const openDialog = async (wrapper: ReturnType<typeof mountDialog>) => {
  await (wrapper.vm as unknown as { open: () => Promise<void> }).open()
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  mockChannel.mockReturnValue('qr')
  mockUrl.mockReturnValue('https://work.weixin.qq.com/kfid/kfc_test')
  toDataURL.mockResolvedValue('data:image/png;base64,CUSTOMER')
})

describe('ContactServiceDialog', () => {
  it('微信内直接跳转客服链接，不展示二维码弹窗', async () => {
    mockChannel.mockReturnValue('wechat')
    const wrapper = mountDialog()

    await openDialog(wrapper)

    expect(mockJump).toHaveBeenCalledTimes(1)
    expect(toDataURL).not.toHaveBeenCalled()
    expect(wrapper.find('.van-popup-stub').exists()).toBe(false)
  })

  it('非微信环境展示二维码，二维码内容为客服链接', async () => {
    const wrapper = mountDialog()

    await openDialog(wrapper)

    expect(toDataURL).toHaveBeenCalledWith(
      'https://work.weixin.qq.com/kfid/kfc_test',
      expect.objectContaining({ width: 300, margin: 2 })
    )
    expect(wrapper.find('.van-popup-stub').exists()).toBe(true)
    expect(wrapper.find('.qrcode-image').attributes('src')).toBe('data:image/png;base64,CUSTOMER')
    expect(mockJump).not.toHaveBeenCalled()
  })

  it('二维码已生成时再次打开不重复生成', async () => {
    const wrapper = mountDialog()

    await openDialog(wrapper)
    await openDialog(wrapper)

    expect(toDataURL).toHaveBeenCalledTimes(1)
  })

  it('二维码生成失败时提示，仍保留弹窗与浏览器直开入口', async () => {
    toDataURL.mockRejectedValueOnce(new Error('boom'))
    const wrapper = mountDialog()

    await openDialog(wrapper)

    expect(mockToast).toHaveBeenCalledWith('生成客服二维码失败')
    expect(wrapper.find('.qrcode-loading').exists()).toBe(true)
    expect(wrapper.find('.van-button-stub').text()).toBe('在浏览器中打开')
  })

  it('点「在浏览器中打开」关闭弹窗并跳转客服链接', async () => {
    const wrapper = mountDialog()

    await openDialog(wrapper)
    await wrapper.find('.van-button-stub').trigger('click')

    expect(mockJump).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.van-popup-stub').exists()).toBe(false)
  })
})
