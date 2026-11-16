/**
 * 收款信息页：三个单行卡片结构、保存前只做本地暂存、保存时一次性提交、失败保留输入。
 * Vant 组件使用 stub，只验证页面自身行为。
 */
/* eslint-disable vue/one-component-per-file */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { showConfirmDialog, showToast } from 'vant'
import PaymentInfoView from '../PaymentInfoView.vue'
import { get, post, put } from '@promo/shared/utils/request'

const guardState = vi.hoisted(() => ({
  leaveGuard: undefined as undefined | (() => Promise<boolean> | boolean),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ back: vi.fn() }),
  onBeforeRouteLeave: (guard: () => Promise<boolean> | boolean) => {
    guardState.leaveGuard = guard
  },
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showImagePreview: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}))

const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)
const mockPut = vi.mocked(put)
const mockConfirm = vi.mocked(showConfirmDialog)
const mockToast = vi.mocked(showToast)

const PassthroughStub = defineComponent({
  template: '<div><slot /></div>',
})

const VanFieldStub = defineComponent({
  name: 'VanField',
  props: {
    modelValue: { type: String, default: '' },
    label: { type: String, default: '' },
    placeholder: { type: String, default: '' },
    readonly: { type: Boolean, default: false },
  },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        class: 'van-field-stub-input',
        value: props.modelValue,
        placeholder: props.placeholder,
        readonly: props.readonly,
        'data-label': props.label,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
      })
  },
})

const VanUploaderStub = defineComponent({
  name: 'VanUploader',
  props: {
    modelValue: { type: Array, default: () => [] },
    afterRead: { type: Function, default: undefined },
    maxCount: { type: Number, default: 1 },
    previewImage: { type: Boolean, default: true },
    accept: { type: String, default: '' },
  },
  setup(_, { slots }) {
    return () => h('div', { class: 'van-uploader-stub' }, slots.default?.())
  },
})

const VanButtonStub = defineComponent({
  name: 'VanButton',
  props: { disabled: { type: Boolean, default: false } },
  emits: ['click'],
  setup(props, { slots, emit }) {
    return () =>
      h(
        'button',
        {
          class: 'van-button-stub',
          disabled: props.disabled,
          onClick: () => emit('click'),
        },
        slots.default?.()
      )
  },
})

const mountView = () =>
  mount(PaymentInfoView, {
    global: {
      stubs: {
        'van-nav-bar': true,
        'van-loading': true,
        'van-icon': true,
        'van-cell-group': PassthroughStub,
        'van-field': VanFieldStub,
        'van-uploader': VanUploaderStub,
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

const selectFile = async (wrapper: ReturnType<typeof mountView>, index: number) => {
  const uploader = wrapper.findAllComponents({ name: 'VanUploader' })[index]
  const file = new File(['qr'], 'qr.png', { type: 'image/png' })
  uploader.props('afterRead')!({ file } as never)
  await flushPromises()
  return file
}

beforeEach(() => {
  vi.resetAllMocks()
  mockGet.mockResolvedValue(makeCard())
  mockConfirm.mockResolvedValue('confirm' as never)
  URL.createObjectURL = vi.fn(() => 'blob:mock-qr')
  URL.revokeObjectURL = vi.fn()
})

describe('PaymentInfoView', () => {
  it('三个单行卡片依次为团队名称、收款人名字、支付宝号码，团队名称只读', async () => {
    const wrapper = mountView()
    await flushPromises()

    const inputs = wrapper.findAll('input.van-field-stub-input')
    expect(inputs.map((node) => node.attributes('data-label'))).toEqual([
      '团队名称',
      '收款人名字',
      '支付宝号码',
    ])
    expect(inputs[0].attributes('readonly')).toBeDefined()
    expect((inputs[0].element as HTMLInputElement).value).toBe('金卢比22')
    expect(inputs[1].attributes('readonly')).toBeUndefined()
    expect(inputs[2].attributes('readonly')).toBeUndefined()
  })

  it('修改字段不点保存不会发请求，点保存后一次性提交字段', async () => {
    mockPut.mockResolvedValue(makeCard({ contactName: '李四', alipayAccount: 'a@b.com' }))
    const wrapper = mountView()
    await flushPromises()

    const inputs = wrapper.findAll('input.van-field-stub-input')
    await inputs[1].setValue('李四')
    await inputs[2].setValue('a@b.com')
    expect(mockPut).not.toHaveBeenCalled()
    expect(mockPost).not.toHaveBeenCalled()

    await wrapper.find('.van-button-stub').trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalledTimes(1)
    expect(mockPut).toHaveBeenCalledWith('/users/me/payment-card', {
      contactName: '李四',
      alipayAccount: 'a@b.com',
      alipayQrFileId: '',
      wechatQrFileId: '',
    })
    expect(mockToast).toHaveBeenLastCalledWith('已保存')
  })

  it('选图只做本地暂存，保存时才上传并提交 fileId', async () => {
    mockPost.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { fileId: 'file_a', url: '/uploads/qrcodes/qr_a.png' },
    } as never)
    mockPut.mockResolvedValue(
      makeCard({ alipayQr: { fileId: 'file_a', url: '/uploads/qrcodes/qr_a.png' } })
    )

    const wrapper = mountView()
    await flushPromises()
    await selectFile(wrapper, 0)

    expect(mockPost).not.toHaveBeenCalled()
    const preview = wrapper.find('img.qr-image')
    expect(preview.attributes('src')).toBe('blob:mock-qr')

    await wrapper.find('.van-button-stub').trigger('click')
    await flushPromises()

    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(String(mockPost.mock.calls[0][0])).toContain('/users/me/payment-qrcode?type=alipay')
    expect(mockPut).toHaveBeenCalledWith('/users/me/payment-card', {
      contactName: '张三',
      alipayAccount: '15903634400',
      alipayQrFileId: 'file_a',
      wechatQrFileId: '',
    })
  })

  it('删除已保存的收款码只做本地暂存，保存时提交空 fileId', async () => {
    mockGet.mockResolvedValue(
      makeCard({ alipayQr: { fileId: 'file_a', url: '/uploads/qrcodes/qr_a.png' } })
    )
    mockPut.mockResolvedValue(makeCard())
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.qr-action--danger').trigger('click')

    expect(mockPut).not.toHaveBeenCalled()
    expect(mockPost).not.toHaveBeenCalled()
    expect(wrapper.find('img.qr-image').exists()).toBe(false)

    await wrapper.find('.van-button-stub').trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalledWith('/users/me/payment-card', {
      contactName: '张三',
      alipayAccount: '15903634400',
      alipayQrFileId: '',
      wechatQrFileId: '',
    })
  })

  it('保存失败时展示服务端原因，字段与暂存图片都保留', async () => {
    mockPost.mockRejectedValue(new Error('收款码上传失败，请重试'))
    const wrapper = mountView()
    await flushPromises()

    const inputs = wrapper.findAll('input.van-field-stub-input')
    await inputs[1].setValue('超长名字')
    await selectFile(wrapper, 0)

    await wrapper.find('.van-button-stub').trigger('click')
    await flushPromises()

    expect(mockToast).toHaveBeenCalledWith('收款码上传失败，请重试')
    expect(mockPut).not.toHaveBeenCalled()
    expect(wrapper.findAll('input.van-field-stub-input')[1].element).toHaveProperty(
      'value',
      '超长名字'
    )
    expect(wrapper.find('img.qr-image').attributes('src')).toBe('blob:mock-qr')
    expect(wrapper.find('.van-button-stub').attributes('disabled')).toBeUndefined()
  })

  it('取消/离开不落库：未保存时守卫拦截，确认放弃后直接返回且不调用写接口', async () => {
    mockConfirm.mockRejectedValue('cancel')
    const wrapper = mountView()
    await flushPromises()

    // 无改动时直接放行
    await expect(guardState.leaveGuard!()).resolves.toBe(true)
    expect(mockConfirm).not.toHaveBeenCalled()

    const inputs = wrapper.findAll('input.van-field-stub-input')
    await inputs[1].setValue('李四')
    await expect(guardState.leaveGuard!()).resolves.toBe(false)
    expect(mockConfirm).toHaveBeenCalledTimes(1)

    mockConfirm.mockResolvedValue('confirm' as never)
    await expect(guardState.leaveGuard!()).resolves.toBe(true)
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockPut).not.toHaveBeenCalled()
  })
})
