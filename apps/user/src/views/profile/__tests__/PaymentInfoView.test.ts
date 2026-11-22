/**
 * 收款信息页：四张单行卡片结构、改动只做本地暂存、「验证提交」先过短信再一次性提交、
 * 失败/取消都保留用户输入。Vant 组件使用 stub，只验证页面自身行为。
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

const VanPopupStub = defineComponent({
  name: 'VanPopup',
  props: { show: { type: Boolean, default: false } },
  emits: ['update:show'],
  setup(props, { slots }) {
    return () => (props.show ? h('div', { class: 'van-popup-stub' }, slots.default?.()) : null)
  },
})

const VanFieldStub = defineComponent({
  name: 'VanField',
  props: {
    modelValue: { type: String, default: '' },
    label: { type: String, default: '' },
    placeholder: { type: String, default: '' },
    readonly: { type: Boolean, default: false },
    type: { type: String, default: 'text' },
    maxlength: { type: String, default: '' },
  },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () => {
      const isTextarea = props.type === 'textarea'
      return h(isTextarea ? 'textarea' : 'input', {
        class: isTextarea ? 'van-field-stub-textarea' : 'van-field-stub-input',
        value: props.modelValue,
        placeholder: props.placeholder,
        readonly: props.readonly,
        maxlength: props.maxlength,
        'data-label': props.label,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
      })
    }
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
  props: {
    disabled: { type: Boolean, default: false },
    loading: { type: Boolean, default: false },
  },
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
        'van-popup': VanPopupStub,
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
    cardNo: '',
    phoneMasked: '159****4400',
    alipayQr: null,
    wechatQr: null,
    ...patch,
  },
})

const verifyResponse = (verifyToken = 'verify_token') => ({
  code: 0,
  message: 'ok',
  data: { verifyToken },
})

const findButton = (wrapper: ReturnType<typeof mountView>, text: string) =>
  wrapper.findAll('button.van-button-stub').find((node) => node.text().trim() === text)

/** 点「验证提交」打开短信弹窗（此时不应发出任何写请求） */
const openVerify = async (wrapper: ReturnType<typeof mountView>) => {
  const button = findButton(wrapper, '验证提交')
  expect(button).toBeTruthy()
  await button!.trigger('click')
  await flushPromises()
}

/** 输入 6 位验证码并点「验证并提交」 */
const submitVerified = async (wrapper: ReturnType<typeof mountView>, code = '123456') => {
  const input = wrapper
    .findAll('input.van-field-stub-input')
    .find((node) => node.attributes('placeholder') === '请输入 6 位验证码')
  expect(input).toBeTruthy()
  await input!.setValue(code)
  await findButton(wrapper, '验证并提交')!.trigger('click')
  await flushPromises()
}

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
  // 默认把「校验验证码」当作成功，具体用例可覆盖
  mockPost.mockImplementation((async (url: string) => {
    if (String(url) === '/users/me/payment-verify') return verifyResponse()
    return { code: 0, message: 'ok', data: {} }
  }) as never)
  URL.createObjectURL = vi.fn(() => 'blob:mock-qr')
  URL.revokeObjectURL = vi.fn()
})

describe('PaymentInfoView', () => {
  it('团队名称为只读文本展示，其余三张卡片为可编辑输入框', async () => {
    const wrapper = mountView()
    await flushPromises()

    const readonlyRow = wrapper.find('.readonly-row')
    expect(readonlyRow.exists()).toBe(true)
    expect(readonlyRow.find('.readonly-label').text()).toContain('团队名称')
    expect(readonlyRow.find('.readonly-tag').text()).toBe('只读')
    expect(readonlyRow.find('.readonly-value').text()).toBe('金卢比22')
    expect(wrapper.find('input[data-label="团队名称"]').exists()).toBe(false)

    const inputs = wrapper.findAll('.van-field-stub-input, .van-field-stub-textarea')
    expect(inputs.map((node) => node.attributes('data-label'))).toEqual([
      '收款人名字',
      '支付宝号码',
      '备注/卡号',
    ])
    expect(inputs.every((node) => node.attributes('readonly') === undefined)).toBe(true)
  })

  it('点「验证提交」只打开短信弹窗，验证码通过后才一次性提交字段', async () => {
    mockPut.mockResolvedValue(makeCard({ contactName: '李四', alipayAccount: 'a@b.com' }))
    const wrapper = mountView()
    await flushPromises()

    const inputs = wrapper.findAll('input.van-field-stub-input')
    await inputs[0].setValue('李四')
    await inputs[1].setValue('a@b.com')
    expect(mockPut).not.toHaveBeenCalled()
    expect(mockPost).not.toHaveBeenCalled()

    await openVerify(wrapper)
    expect(wrapper.find('.van-popup-stub').exists()).toBe(true)
    expect(wrapper.text()).toContain('159****4400')
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockPut).not.toHaveBeenCalled()

    await submitVerified(wrapper)

    expect(mockPost).toHaveBeenCalledWith('/users/me/payment-verify', { code: '123456' })
    expect(mockPut).toHaveBeenCalledTimes(1)
    expect(mockPut).toHaveBeenCalledWith('/users/me/payment-card', {
      contactName: '李四',
      alipayAccount: 'a@b.com',
      cardNo: '',
      alipayQrFileId: '',
      wechatQrFileId: '',
      verifyToken: 'verify_token',
    })
    expect(wrapper.find('.van-popup-stub').exists()).toBe(false)
    expect(mockToast).toHaveBeenLastCalledWith('已提交')
    wrapper.unmount()
  })

  it('发送验证码调用专用接口并显示倒计时', async () => {
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('input.van-field-stub-input')[0].setValue('李四')
    await openVerify(wrapper)
    await findButton(wrapper, '发送验证码')!.trigger('click')
    await flushPromises()

    expect(mockPost).toHaveBeenCalledWith('/users/me/payment-sms/send', {})
    expect(wrapper.text()).toContain('60s 后重发')
    wrapper.unmount()
  })

  it('备注/卡号回显已有值，修改后随验证提交一并提交', async () => {
    mockGet.mockResolvedValue(makeCard({ cardNo: '张三 招商银行 6225888888888888' }))
    mockPut.mockResolvedValue(
      makeCard({ cardNo: '张三 招商银行 6225888888888888（备用）' })
    )
    const wrapper = mountView()
    await flushPromises()

    const textarea = wrapper.find('.van-field-stub-textarea')
    expect((textarea.element as HTMLTextAreaElement).value).toBe('张三 招商银行 6225888888888888')
    expect(textarea.attributes('placeholder')).toBe('姓名+银行名称+银行卡号')
    expect(textarea.attributes('maxlength')).toBe('500')

    await textarea.setValue('张三 招商银行 6225888888888888（备用）')
    await openVerify(wrapper)
    await submitVerified(wrapper)

    expect(mockPut).toHaveBeenCalledWith('/users/me/payment-card', {
      contactName: '张三',
      alipayAccount: '15903634400',
      cardNo: '张三 招商银行 6225888888888888（备用）',
      alipayQrFileId: '',
      wechatQrFileId: '',
      verifyToken: 'verify_token',
    })
    wrapper.unmount()
  })

  it('备注/卡号留空可正常保存', async () => {
    mockGet.mockResolvedValue(makeCard({ cardNo: '' }))
    mockPut.mockResolvedValue(makeCard({ contactName: '李四' }))
    const wrapper = mountView()
    await flushPromises()

    expect((wrapper.find('.van-field-stub-textarea').element as HTMLTextAreaElement).value).toBe('')

    await wrapper.findAll('input.van-field-stub-input')[0].setValue('李四')
    await openVerify(wrapper)
    await submitVerified(wrapper)

    expect(mockPut).toHaveBeenCalledWith('/users/me/payment-card', {
      contactName: '李四',
      alipayAccount: '15903634400',
      cardNo: '',
      alipayQrFileId: '',
      wechatQrFileId: '',
      verifyToken: 'verify_token',
    })
    wrapper.unmount()
  })

  it('选图只做本地暂存，验证通过后上传并携带同一凭证', async () => {
    mockPost.mockImplementation((async (url: string) => {
      if (String(url) === '/users/me/payment-verify') return verifyResponse()
      return {
        code: 0,
        message: 'ok',
        data: { fileId: 'file_a', url: '/uploads/qrcodes/qr_a.png' },
      }
    }) as never)
    mockPut.mockResolvedValue(
      makeCard({ alipayQr: { fileId: 'file_a', url: '/uploads/qrcodes/qr_a.png' } })
    )

    const wrapper = mountView()
    await flushPromises()
    await selectFile(wrapper, 0)

    expect(mockPost).not.toHaveBeenCalled()
    expect(wrapper.find('img.qr-image').attributes('src')).toBe('blob:mock-qr')

    await openVerify(wrapper)
    await submitVerified(wrapper)

    expect(mockPost).toHaveBeenCalledTimes(2)
    expect(String(mockPost.mock.calls[1][0])).toContain('/users/me/payment-qrcode?type=alipay')
    const uploadPayload = mockPost.mock.calls[1][1] as unknown as FormData
    expect(uploadPayload.get('verifyToken')).toBe('verify_token')
    expect(mockPut).toHaveBeenCalledWith('/users/me/payment-card', {
      contactName: '张三',
      alipayAccount: '15903634400',
      cardNo: '',
      alipayQrFileId: 'file_a',
      wechatQrFileId: '',
      verifyToken: 'verify_token',
    })
    wrapper.unmount()
  })

  it('删除已保存的收款码只做本地暂存，提交时传空 fileId', async () => {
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

    await openVerify(wrapper)
    await submitVerified(wrapper)

    expect(mockPut).toHaveBeenCalledWith('/users/me/payment-card', {
      contactName: '张三',
      alipayAccount: '15903634400',
      cardNo: '',
      alipayQrFileId: '',
      wechatQrFileId: '',
      verifyToken: 'verify_token',
    })
    wrapper.unmount()
  })

  it('验证码错误或过期时留在弹窗并保留输入，不提交', async () => {
    mockPost.mockRejectedValue(new Error('验证码错误或已过期'))
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('input.van-field-stub-input')[0].setValue('李四')
    await openVerify(wrapper)
    await submitVerified(wrapper, '000000')

    expect(mockPut).not.toHaveBeenCalled()
    expect(wrapper.find('.van-popup-stub').exists()).toBe(true)
    expect(wrapper.find('.verify-error').text()).toContain('验证码错误或已过期')
    expect(
      (wrapper.findAll('input.van-field-stub-input')[0].element as HTMLInputElement).value
    ).toBe('李四')
    expect(
      (wrapper
        .findAll('input.van-field-stub-input')
        .find((node) => node.attributes('placeholder') === '请输入 6 位验证码')!
        .element as HTMLInputElement).value
    ).toBe('000000')
    wrapper.unmount()
  })

  it('取消验证只关闭弹窗，页面上的未提交改动保留', async () => {
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('input.van-field-stub-input')[0].setValue('李四')
    await openVerify(wrapper)
    await wrapper.find('.verify-cancel').trigger('click')
    await flushPromises()

    expect(wrapper.find('.van-popup-stub').exists()).toBe(false)
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockPut).not.toHaveBeenCalled()
    expect(
      (wrapper.findAll('input.van-field-stub-input')[0].element as HTMLInputElement).value
    ).toBe('李四')
    expect(findButton(wrapper, '验证提交')!.attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('提交失败时展示服务端原因，字段与暂存图片都保留', async () => {
    mockPost.mockImplementation((async (url: string) => {
      if (String(url) === '/users/me/payment-verify') return verifyResponse()
      throw new Error('收款码上传失败，请重试')
    }) as never)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('input.van-field-stub-input')[0].setValue('超长名字')
    await selectFile(wrapper, 0)
    await openVerify(wrapper)
    await submitVerified(wrapper)

    expect(mockPut).not.toHaveBeenCalled()
    expect(wrapper.find('.van-popup-stub').exists()).toBe(true)
    expect(wrapper.find('.verify-error').text()).toContain('收款码上传失败，请重试')
    expect(wrapper.findAll('input.van-field-stub-input')[0].element).toHaveProperty(
      'value',
      '超长名字'
    )
    expect(wrapper.find('img.qr-image').attributes('src')).toBe('blob:mock-qr')
    wrapper.unmount()
  })

  it('取消/离开不落库：未保存时守卫拦截，确认放弃后直接返回且不调用写接口', async () => {
    mockConfirm.mockRejectedValue('cancel')
    const wrapper = mountView()
    await flushPromises()

    // 无改动时直接放行
    await expect(guardState.leaveGuard!()).resolves.toBe(true)
    expect(mockConfirm).not.toHaveBeenCalled()

    const inputs = wrapper.findAll('input.van-field-stub-input')
    await inputs[0].setValue('李四')
    await expect(guardState.leaveGuard!()).resolves.toBe(false)
    expect(mockConfirm).toHaveBeenCalledTimes(1)

    mockConfirm.mockResolvedValue('confirm' as never)
    await expect(guardState.leaveGuard!()).resolves.toBe(true)
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockPut).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
