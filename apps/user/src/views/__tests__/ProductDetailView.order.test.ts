/**
 * 做单信息弹窗：提交中不关闭、失败保留已填内容并原地提示、失败重试复用同一幂等键（不产生第二单）
 */
/* eslint-disable vue/one-component-per-file */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { showToast } from 'vant'
import { post } from '@promo/shared/utils/request'
import ProductDetailView from '../ProductDetailView.vue'

const routerMock = {
  back: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}

const routeMock = {
  params: { id: 'p1' },
  query: {} as Record<string, string>,
  fullPath: '/product/p1',
}

vi.mock('vue-router', () => ({
  useRouter: () => routerMock,
  useRoute: () => routeMock,
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showDialog: vi.fn(),
  showImagePreview: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}))

const detailState = vi.hoisted(() => ({
  fetchProductDetail: null as unknown as ReturnType<typeof vi.fn>,
  initDetail: null as unknown as ReturnType<typeof vi.fn>,
}))

const productState = reactive({
  id: 'p1',
  title: '测试产品',
  price: '9.90',
  stock: -1,
  rate: '99%',
  description: '<p>描述</p>',
  options: [] as Array<{ label: string; limit?: number; redirectUrl?: string; price?: number }>,
  jumpUrl: '',
})

vi.mock('@promo/user/composables/useProductDetail', () => {
  const selectedOption = ref(-1)
  const isShareMode = ref(false)
  const shareVisible = ref(false)
  const shareQrCode = ref('')
  detailState.fetchProductDetail = vi.fn()
  detailState.initDetail = vi.fn()
  return {
    useProductDetail: () => ({
      product: productState,
      selectedOption,
      isShareMode,
      shareVisible,
      shareQrCode,
      getUserId: () => 'u1',
      fetchProductDetail: detailState.fetchProductDetail,
      initDetail: detailState.initDetail,
      handleShare: vi.fn(),
    }),
  }
})

const mockPost = vi.mocked(post)
const mockToast = vi.mocked(showToast)

const PassthroughStub = defineComponent({ template: '<div><slot /></div>' })

const VanPopupStub = defineComponent({
  name: 'VanPopup',
  props: { show: { type: Boolean, default: false } },
  emits: ['update:show'],
  setup(props, { slots }) {
    return () => (props.show ? h('div', { class: 'van-popup-stub' }, slots.default?.()) : null)
  },
})

const VanFormStub = defineComponent({
  name: 'VanForm',
  emits: ['submit'],
  setup(_, { slots, emit }) {
    return () =>
      h(
        'form',
        {
          onSubmit: (event: Event) => {
            event.preventDefault()
            emit('submit')
          },
        },
        slots.default?.()
      )
  },
})

const VanFieldStub = defineComponent({
  name: 'VanField',
  props: { modelValue: { type: String, default: '' }, name: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        name: props.name,
        value: props.modelValue,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
      })
  },
})

const VanButtonStub = defineComponent({
  name: 'VanButton',
  props: {
    nativeType: { type: String, default: 'button' },
    loading: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
  },
  emits: ['click'],
  setup(props, { emit, slots }) {
    return () =>
      h(
        'button',
        {
          type: props.nativeType === 'submit' ? 'submit' : 'button',
          disabled: props.disabled,
          onClick: () => emit('click'),
        },
        slots.default?.()
      )
  },
})

const ActionBarStub = defineComponent({ template: '<div><slot /></div>' })
const ActionBarIconStub = defineComponent({ template: '<button class="share-btn"><slot /></button>' })
const ActionBarButtonStub = defineComponent({
  emits: ['click'],
  template: '<button class="go-order-btn" @click="$emit(\'click\')"><slot /></button>',
})

const mountView = () =>
  mount(ProductDetailView, {
    global: {
      stubs: {
        'van-nav-bar': true,
        'van-radio-group': true,
        'van-radio': true,
        'van-cell-group': PassthroughStub,
        'van-cell': PassthroughStub,
        'van-icon': true,
        'van-loading': true,
        'van-action-bar': ActionBarStub,
        'van-action-bar-icon': ActionBarIconStub,
        'van-action-bar-button': ActionBarButtonStub,
        'van-popup': VanPopupStub,
        'van-form': VanFormStub,
        'van-field': VanFieldStub,
        'van-button': VanButtonStub,
      },
    },
  })

const openForm = async (wrapper: ReturnType<typeof mountView>) => {
  await wrapper.find('.go-order-btn').trigger('click')
  await flushPromises()
}

const submitForm = async (wrapper: ReturnType<typeof mountView>) => {
  await wrapper.find('form').trigger('submit')
  await flushPromises()
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('user_token', 'test-token')
  localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
  mockPost.mockReset()
  mockToast.mockReset()
  routerMock.push.mockReset()
  routerMock.replace.mockReset()
})

describe('做单信息弹窗', () => {
  it('提交失败时弹窗不关闭、已填内容保留，并在弹窗内提示错误', async () => {
    mockPost.mockRejectedValueOnce(new Error('网络异常，请稍后重试'))
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)

    expect(mockPost).toHaveBeenCalledTimes(1)
    // 弹窗仍在、输入未被清空
    expect(wrapper.find('.van-popup-stub').exists()).toBe(true)
    expect((wrapper.find('input[name="name"]').element as HTMLInputElement).value).toBe('张三')
    expect((wrapper.find('input[name="phone"]').element as HTMLInputElement).value).toBe('13800138000')
    // 失败提示在弹窗内，而不是只弹一个会消失的 toast
    expect(wrapper.find('.info-form-error').text()).toContain('网络异常，请稍后重试')
  })

  it('失败后修改姓名/手机号重试，仍使用同一幂等键（不会产生第二单）', async () => {
    mockPost.mockRejectedValueOnce(new Error('网络异常，请稍后重试'))
    mockPost.mockRejectedValueOnce(new Error('网络异常，请稍后重试'))
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)

    // 用户修改了客户信息后重试
    await wrapper.find('input[name="name"]').setValue('李四')
    await wrapper.find('input[name="phone"]').setValue('13900139000')
    await submitForm(wrapper)

    expect(mockPost).toHaveBeenCalledTimes(2)
    const firstKey = mockPost.mock.calls[0][2]?.headers?.['Idempotency-Key']
    const secondKey = mockPost.mock.calls[1][2]?.headers?.['Idempotency-Key']
    expect(firstKey).toBeTruthy()
    expect(secondKey).toBe(firstKey)
  })

  it('提交成功后关闭弹窗并清空输入', async () => {
    mockPost.mockResolvedValueOnce({ code: 0, data: {} } as never)
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)

    expect(wrapper.find('.van-popup-stub').exists()).toBe(false)
    expect(wrapper.find('input[name="name"]').exists()).toBe(false)
    expect(wrapper.find('.info-form-error').exists()).toBe(false)
  })
})
