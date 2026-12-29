/**
 * 做单信息弹窗：提交中不关闭、失败保留已填内容并原地提示、失败重试复用同一幂等键（不产生第二单）
 */
/* eslint-disable vue/one-component-per-file */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { showToast, showDialog } from 'vant'
import { post } from '@promo/shared/utils/request'
import { ErrorCode } from '@promo/shared/utils/errors'
import ProductDetailView from '../ProductDetailView.vue'
import { PRODUCT_REDIRECT_PENDING_MESSAGE, PRODUCT_UNAVAILABLE_MESSAGE, ORDER_SCAN_IMAGE_HINT } from '../../composables/useProductOrder'
import {
  ORDER_CONTACTS_TTL_MS,
  loadOrderContacts,
  rememberOrderContact,
} from '../../composables/useOrderContacts'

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

// 价格可见性已改为按账号存服务端：用例在挂载前设值，mock 返回真实 ref
const visibilityState = vi.hoisted(() => ({ priceHidden: false, canToggle: true }))

vi.mock('../../composables/usePriceVisibility', async () => {
  const { computed } = await import('vue')
  return {
    usePriceVisibility: () => ({
      priceHidden: computed(() => visibilityState.priceHidden),
      canToggle: computed(() => visibilityState.canToggle),
      setHidden: vi.fn(),
      load: vi.fn(),
    }),
    loadPriceVisibility: vi.fn(),
  }
})

const detailState = vi.hoisted(() => ({
  fetchProductDetail: null as unknown as ReturnType<typeof vi.fn>,
  initDetail: null as unknown as ReturnType<typeof vi.fn>,
  selectedOption: null as unknown as { value: number },
  priceMasked: null as unknown as { value: boolean },
  shareVisible: null as unknown as { value: boolean },
  shareQrCode: null as unknown as { value: string },
  posterTexts: [] as string[],
  restoreCanvas: null as unknown as (() => void) | null,
}))

const productState = reactive({
  id: 'p1',
  title: '测试产品',
  price: '9.90',
  stock: -1,
  rate: '99%',
  description: '<p>描述</p>',
  options: [] as Array<{ label: string; limit?: string; redirectUrl?: string; scanImageUrl?: string; price?: number; remaining?: number }>,
  jumpUrl: '',
})

vi.mock('@promo/user/composables/useProductDetail', () => {
  const selectedOption = ref(-1)
  const isShareMode = ref(false)
  const priceMasked = ref(false)
  const shareVisible = ref(false)
  const shareQrCode = ref('')
  detailState.fetchProductDetail = vi.fn()
  detailState.initDetail = vi.fn()
  detailState.selectedOption = selectedOption
  detailState.priceMasked = priceMasked
  detailState.shareVisible = shareVisible
  detailState.shareQrCode = shareQrCode
  return {
    useProductDetail: () => ({
      product: productState,
      selectedOption,
      isShareMode,
      priceMasked,
      shareVisible,
      shareQrCode,
      getUserId: () => 'u1',
      fetchProductDetail: detailState.fetchProductDetail,
      initDetail: detailState.initDetail,
      handleShare: vi.fn(),
      inCart: ref(false),
      favoritePending: ref(false),
      favoriteAvailable: ref(true),
      toggleFavorite: vi.fn(),
      // 独立详情页（非翻卡背面）不展示加载占位：已就绪且未失败
      detailLoaded: ref(true),
      detailFailed: ref(false),
    }),
  }
})

const mockPost = vi.mocked(post)
const mockToast = vi.mocked(showToast)
const mockDialog = vi.mocked(showDialog)

const PassthroughStub = defineComponent({ template: '<div><slot /></div>' })

// van-cell 需要渲染 label 插槽，才能断言选项的限量文案
const VanCellStub = defineComponent({
  props: { title: { type: String, default: '' } },
  setup(props, { slots, attrs }) {
    return () =>
      h('div', { ...attrs, class: ['van-cell', attrs.class] }, [
        h('span', {}, props.title),
        slots.label?.(),
        slots.default?.(),
        slots['right-icon']?.(),
      ])
  },
})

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
  props: { disabled: { type: Boolean, default: false } },
  emits: ['click'],
  setup(props, { emit }) {
    return () =>
      h(
        'button',
        {
          class: 'go-order-btn',
          disabled: props.disabled,
          onClick: () => emit('click'),
        },
        '去做单'
      )
  },
})

const viewStubs = {
  'van-nav-bar': true,
  'van-radio-group': PassthroughStub,
  'van-radio': true,
  'van-cell-group': PassthroughStub,
  'van-cell': VanCellStub,
  'van-icon': true,
  'van-loading': true,
  'van-action-bar': ActionBarStub,
  'van-action-bar-icon': ActionBarIconStub,
  'van-action-bar-button': ActionBarButtonStub,
  'van-popup': VanPopupStub,
  'van-form': VanFormStub,
  'van-field': VanFieldStub,
  'van-button': VanButtonStub,
}

const mountView = (options?: { attachTo?: HTMLElement }) =>
  mount(ProductDetailView, {
    attachTo: options?.attachTo,
    global: {
      stubs: viewStubs,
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

// 海报绘制在 jsdom 下无 canvas 实现，用只记录文案的假 ctx 驱动整条绘制链路
const installPosterCanvas = () => {
  const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>
  const original = { getContext: proto.getContext, toDataURL: proto.toDataURL }
  if (!detailState.restoreCanvas) {
    detailState.restoreCanvas = () => {
      proto.getContext = original.getContext
      proto.toDataURL = original.toDataURL
    }
  }
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    font: '',
    textAlign: '',
    textBaseline: '',
    globalAlpha: 1,
    createLinearGradient: () => ({ addColorStop: () => {} }),
    fillRect: () => {},
    clearRect: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    arc: () => {},
    stroke: () => {},
    fill: () => {},
    drawImage: () => {},
    save: () => {},
    restore: () => {},
    measureText: (text: string) => ({ width: String(text).length * 10 }),
    fillText: (text: string) => {
      detailState.posterTexts.push(String(text))
    },
  }
  proto.getContext = () => ctx
  proto.toDataURL = () => 'data:image/png;base64,FAKE'
  class FakeImage {
    onload: (() => void) | null = null
    onerror: ((error: unknown) => void) | null = null
    set src(_value: string) {
      this.onload?.()
    }
  }
  vi.stubGlobal('Image', FakeImage)
  return detailState.posterTexts
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('user_token', 'test-token')
  localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
  visibilityState.priceHidden = false
  visibilityState.canToggle = true
  detailState.posterTexts.length = 0
  detailState.selectedOption.value = -1
  detailState.priceMasked.value = false
  productState.options = []
  productState.price = '9.90'
  mockPost.mockReset()
  mockToast.mockReset()
  mockDialog.mockReset()
  routerMock.push.mockReset()
  routerMock.replace.mockReset()
})

afterEach(() => {
  detailState.restoreCanvas?.()
  detailState.restoreCanvas = null
  vi.unstubAllGlobals()
})

describe('做单信息弹窗', () => {
  it('弹窗内静态展示已选中的选项组与选项值', async () => {
    productState.options = [
      { label: '中泰', redirectUrl: 'https://example.com/zt' },
      { label: '平安', redirectUrl: 'https://example.com/pa' },
    ]
    detailState.selectedOption.value = 1
    const wrapper = mountView()

    await openForm(wrapper)
    const option = wrapper.find('.info-form-option')
    expect(option.exists()).toBe(true)
    expect(option.text()).toContain('产品选项')
    expect(option.text()).toContain('平安')
    expect(option.text()).not.toContain('中泰')
  })

  it('产品无选项时不展示选项信息', async () => {
    const wrapper = mountView()

    await openForm(wrapper)
    expect(wrapper.find('.info-form-option').exists()).toBe(false)
  })

  it('有限量选项展示剩余额度，额度为 0 时禁用该选项与去做单', async () => {
    productState.options = [
      { label: '已限量', limit: '1', remaining: 0 },
      { label: '可做单', limit: '2', remaining: 1 },
    ]
    const wrapper = mountView()
    await flushPromises()

    const cells = wrapper.findAll('.option-cell')
    expect(cells[0].classes()).toContain('option-cell--disabled')
    expect(cells[0].text()).toContain('已限量')
    expect(cells[1].classes()).not.toContain('option-cell--disabled')
    expect(cells[1].text()).toContain('剩余 1 单')
    expect(wrapper.find('.go-order-btn').attributes('disabled')).toBeUndefined()
  })

  it('全部选项额度为 0 时禁用去做单', async () => {
    productState.options = [
      { label: '已限量', limit: '1', remaining: 0 },
    ]
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.go-order-btn').attributes('disabled')).toBeDefined()
  })

  it('已选选项的跳转链接非法时，打开做单直接提示不可用且不提交订单', async () => {
    productState.options = [{ label: '坏链接', redirectUrl: 'javascript:alert(1)' }]
    detailState.selectedOption.value = 0
    const wrapper = mountView()

    await openForm(wrapper)

    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: PRODUCT_UNAVAILABLE_MESSAGE })
    )
    expect(wrapper.find('.van-popup-stub').exists()).toBe(false)
    expect(mockPost).not.toHaveBeenCalled()
  })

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

  it('失败后修改姓名/手机号重试，换用新幂等键（避免回放上一客户结果）', async () => {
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
    expect(secondKey).not.toBe(firstKey)
  })

  it('失败后原样重试，复用同一幂等键（不会产生第二单）', async () => {
    mockPost.mockRejectedValueOnce(new Error('网络异常，请稍后重试'))
    mockPost.mockRejectedValueOnce(new Error('网络异常，请稍后重试'))
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)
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

describe('软键盘弹起时的弹窗布局', () => {
  let resizeHandler: (() => void) | undefined
  let viewportMock: {
    height: number
    offsetTop: number
    addEventListener: (type: string, handler: () => void) => void
    removeEventListener: () => void
  }

  const mockVisualViewport = (height: number, offsetTop = 0) => {
    viewportMock = {
      height,
      offsetTop,
      addEventListener: (type, handler) => {
        if (type === 'resize') resizeHandler = handler
      },
      removeEventListener: () => {},
    }
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: viewportMock,
    })
  }

  beforeEach(() => {
    resizeHandler = undefined
  })

  afterEach(() => {
    resizeHandler = undefined
    delete (window as unknown as Record<string, unknown>).visualViewport
    vi.restoreAllMocks()
  })

  it('键盘弹起时弹窗抬到键盘上方，并限制高度让表单内部滚动', async () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800)
    mockVisualViewport(400)
    const wrapper = mountView()

    await openForm(wrapper)
    const style = wrapper.find('.van-popup-stub').attributes('style') || ''
    expect(style).toContain('bottom: 400px')
    expect(style).toContain('--info-form-max-height: 392px')
    // 提交按钮在滚动区域之外，不会随最近使用变多而被顶出可视区
    expect(wrapper.find('.info-form-scroll .info-form-footer').exists()).toBe(false)
    expect(wrapper.find('.info-form-main > .info-form-footer').exists()).toBe(true)
  })

  it('键盘收起后弹窗恢复贴底，高度限制回到可视视口', async () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800)
    mockVisualViewport(400)
    const wrapper = mountView()
    await openForm(wrapper)

    // 模拟键盘收起：可视视口恢复，触发 resize
    viewportMock.height = 800
    resizeHandler?.()
    await nextTick()

    const style = wrapper.find('.van-popup-stub').attributes('style') || ''
    expect(style).not.toContain('bottom:')
    expect(style).toContain('--info-form-max-height: 792px')
  })

  it('可视视口差值小于键盘阈值时视为工具栏噪声，不抬升弹窗', async () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800)
    mockVisualViewport(700)
    const wrapper = mountView()

    await openForm(wrapper)
    const style = wrapper.find('.van-popup-stub').attributes('style') || ''
    expect(style).not.toContain('bottom:')
    expect(style).toContain('--info-form-max-height: 692px')
  })
})

describe('访客价格脱敏', () => {
  it('priceMasked 时价格行显示登录引导，不渲染空价格', async () => {
    detailState.priceMasked.value = true
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.price-row .price--guest').text()).toBe('登录后查看')
  })

  it('priceMasked 时提交做单不带 productPrice，由服务端按标价成交', async () => {
    detailState.priceMasked.value = true
    mockPost.mockResolvedValueOnce({ code: 0, data: { priceUnverified: true } } as never)
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)

    const payload = mockPost.mock.calls[0][1] as Record<string, unknown>
    expect(payload).not.toHaveProperty('productPrice')
  })

  it('访客无价格成交后只展示软提示，不弹窗、不强制跳转', async () => {
    detailState.priceMasked.value = true
    mockPost.mockResolvedValueOnce({
      code: 0,
      data: {
        priceUnverified: true,
        priceNotice: {
          code: ErrorCode.GUEST_PRICE_UNVERIFIED,
          message: '想查看订单进度？登录一下',
          currentPrice: 8,
        },
      },
    } as never)
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)

    // 不弹登录拦截框，也不自动跳转
    expect(mockDialog).not.toHaveBeenCalled()
    expect(routerMock.push).not.toHaveBeenCalled()
    expect(wrapper.find('.guest-login-tip').text()).toContain('想查看订单进度')
  })

  it('点击软提示中的登录入口才跳转登录页', async () => {
    detailState.priceMasked.value = true
    mockPost.mockResolvedValueOnce({
      code: 0,
      data: { priceUnverified: true },
    } as never)
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)
    await wrapper.find('.guest-login-tip__action').trigger('click')

    expect(routerMock.push).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Login' })
    )
  })
})

describe('价格变动确认', () => {
  it('展示新旧价格，确认后按新价重提同一单', async () => {
    mockPost.mockRejectedValueOnce({
      code: ErrorCode.PRICE_CHANGED,
      data: { currentPrice: 12.5, submittedPrice: 9.9 },
    } as never)
    mockPost.mockResolvedValueOnce({ code: 0, data: {} } as never)
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)

    expect(mockDialog).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('¥9.90') })
    )
    expect(mockDialog).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('¥12.50') })
    )
    expect(mockPost).toHaveBeenCalledTimes(2)
    expect((mockPost.mock.calls[1][1] as Record<string, unknown>).productPrice).toBe(12.5)
  })

  it('取消后不重提，保持弹窗与已填内容', async () => {
    mockPost.mockRejectedValueOnce({
      code: ErrorCode.PRICE_CHANGED,
      data: { currentPrice: 12.5, submittedPrice: 9.9 },
    } as never)
    mockDialog.mockRejectedValueOnce(new Error('cancel'))
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)

    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.van-popup-stub').exists()).toBe(true)
    expect((wrapper.find('input[name="name"]').element as HTMLInputElement).value).toBe('张三')
  })
})

describe('提交后跳转未配置', () => {
  it('选项没有跳转地址时点去做单直接提示，不打开表单也不提交订单', async () => {
    productState.options = [{ label: '上架中' }]
    detailState.selectedOption.value = 0
    const wrapper = mountView()

    await openForm(wrapper)

    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: PRODUCT_REDIRECT_PENDING_MESSAGE })
    )
    expect(wrapper.find('.van-popup-stub').exists()).toBe(false)
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('服务端返回新错误码时弹窗内提示精确文案，不提示「做单成功」', async () => {
    // 选项在页面上有链接（否则前端就拦下了），模拟服务端侧链接已被清空的情形
    productState.options = [{ label: '默认', redirectUrl: 'https://example.com/task' }]
    detailState.selectedOption.value = 0
    mockPost.mockRejectedValueOnce({
      code: ErrorCode.PRODUCT_REDIRECT_PENDING,
      message: PRODUCT_REDIRECT_PENDING_MESSAGE,
    } as never)
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)

    expect(wrapper.find('.info-form-error').text()).toContain(PRODUCT_REDIRECT_PENDING_MESSAGE)
    expect(mockToast).not.toHaveBeenCalledWith('做单成功')
    // 不算有效做单：弹窗保留已填内容，不写入最近使用
    expect(wrapper.find('.van-popup-stub').exists()).toBe(true)
    expect(loadOrderContacts()).toHaveLength(0)
  })

  it('该错误后重试换用新幂等键，避免复用上一次的幂等结果', async () => {
    productState.options = [{ label: '默认', redirectUrl: 'https://example.com/task' }]
    detailState.selectedOption.value = 0
    mockPost.mockRejectedValueOnce({ code: ErrorCode.PRODUCT_REDIRECT_PENDING } as never)
    mockPost.mockRejectedValueOnce({ code: ErrorCode.PRODUCT_REDIRECT_PENDING } as never)
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)
    await submitForm(wrapper)

    expect(mockPost).toHaveBeenCalledTimes(2)
    const firstKey = mockPost.mock.calls[0][2]?.headers?.['Idempotency-Key']
    const secondKey = mockPost.mock.calls[1][2]?.headers?.['Idempotency-Key']
    expect(firstKey).toBeTruthy()
    expect(secondKey).not.toBe(firstKey)
  })
})

describe('小程序码做单入口', () => {
  const SCAN_IMAGE = '/uploads/docqrcodes/docqr_abc.png'

  it('选项只有小程序码图时照常打开做单表单，不提示「正在上架」', async () => {
    productState.options = [{ label: '华兴二类户', scanImageUrl: SCAN_IMAGE }]
    detailState.selectedOption.value = 0
    const wrapper = mountView()

    await openForm(wrapper)

    expect(mockToast).not.toHaveBeenCalledWith(
      expect.objectContaining({ message: PRODUCT_REDIRECT_PENDING_MESSAGE })
    )
    expect(wrapper.find('.van-popup-stub').exists()).toBe(true)
  })

  it('提交成功后弹浮层展示扫码图与长按识别提示，订单不带跳转链接', async () => {
    productState.options = [{ label: '华兴二类户', scanImageUrl: SCAN_IMAGE }]
    detailState.selectedOption.value = 0
    mockPost.mockResolvedValueOnce({ code: 0, data: {} } as never)
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)

    expect((mockPost.mock.calls[0][1] as Record<string, unknown>).redirectUrl).toBe('')
    expect(wrapper.find('.info-form-error').exists()).toBe(false)
    const image = wrapper.find('.scan-image')
    expect(image.exists()).toBe(true)
    expect(image.attributes('src')).toBe(SCAN_IMAGE)
    expect(wrapper.find('.scan-image-tip').text()).toBe(ORDER_SCAN_IMAGE_HINT)
    // 扫码图不做外链跳转：不打开新窗口、不改当前页地址
    expect(routerMock.push).not.toHaveBeenCalled()
  })

  it('选项没有扫码图时维持原行为：不弹浮层，只提示做单成功', async () => {
    // 无选项产品：没有跳转也没有扫码图，走原有「刷新详情 + toast」分支
    productState.options = []
    mockPost.mockResolvedValueOnce({ code: 0, data: {} } as never)
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)

    expect(wrapper.find('.scan-image').exists()).toBe(false)
    expect(mockToast).toHaveBeenCalledWith('做单成功')
  })
})

describe('价格隐藏偏好跟随详情页', () => {
  /** 打开分享弹窗并走一遍海报绘制，返回海报上绘制出的全部文案 */
  const buildPoster = async () => {
    const texts = installPosterCanvas()
    detailState.shareQrCode.value = 'data:image/png;base64,QR'
    const wrapper = mountView()
    await flushPromises()

    detailState.shareVisible.value = true
    await nextTick()
    const savePoster = wrapper
      .findAll('button')
      .find((button) => button.text().includes('保存海报'))
    expect(savePoster).toBeTruthy()
    await savePoster?.trigger('click')
    await flushPromises()
    return texts
  }

  it('账号偏好为隐藏时，价格元素不渲染，仅保留库存信息', async () => {
    visibilityState.priceHidden = true
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.price-row .price').exists()).toBe(false)
    expect(wrapper.find('.price-row').text()).toContain('库存')
    expect(wrapper.text()).not.toContain('9.90')
    expect(wrapper.text()).not.toContain('••••')
  })

  it('账号偏好为显示时照常展示真实价格', async () => {
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.price-row .price').text()).toBe('9.90')
    expect(wrapper.find('.price--masked').exists()).toBe(false)
  })

  it('访客脱敏优先于账号偏好，价格位仍是登录引导', async () => {
    visibilityState.priceHidden = true
    detailState.priceMasked.value = true
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.price-row .price--guest').text()).toBe('登录后查看')
    expect(wrapper.find('.price--masked').exists()).toBe(false)
    detailState.priceMasked.value = false
  })

  it('隐藏只影响展示，做单提交的仍是真实价格', async () => {
    visibilityState.priceHidden = true
    mockPost.mockResolvedValueOnce({ code: 0, data: {} } as never)
    const wrapper = mountView()
    await flushPromises()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)

    expect(mockPost.mock.calls[0][1]).toMatchObject({ productPrice: 9.9 })
  })

  it('偏好为隐藏时海报不绘制价格，也不出现占位符', async () => {
    visibilityState.priceHidden = true
    const texts = await buildPoster()

    expect(texts).not.toContain('••••')
    expect(texts).not.toContain('9.90')
  })

  it('偏好为显示时海报照常画真实价格', async () => {
    const texts = await buildPoster()

    expect(texts).toContain('9.90')
    expect(texts).not.toContain('••••')
  })
})

describe('最近使用的被推广人', () => {
  it('提交成功后写入列表，再次打开可点选回填两个字段', async () => {
    mockPost.mockResolvedValueOnce({ code: 0, data: {} } as never)
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('张三')
    await wrapper.find('input[name="phone"]').setValue('13800138000')
    await submitForm(wrapper)
    expect(loadOrderContacts()).toHaveLength(1)

    await openForm(wrapper)
    const contacts = wrapper.findAll('.recent-contact')
    expect(contacts).toHaveLength(1)
    // 列表内手机号脱敏，点选后填入完整号码
    expect(contacts[0].text()).toContain('138****8000')

    await contacts[0].trigger('click')
    await flushPromises()
    expect((wrapper.find('input[name="name"]').element as HTMLInputElement).value).toBe('张三')
    expect((wrapper.find('input[name="phone"]').element as HTMLInputElement).value).toBe(
      '13800138000'
    )
  })

  it('已有手动输入且内容不同时，先确认再覆盖', async () => {
    rememberOrderContact('张三', '13800138000')
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('李四')
    await wrapper.find('.recent-contact').trigger('click')
    await flushPromises()

    expect(mockDialog).toHaveBeenCalledTimes(1)
    expect(mockDialog.mock.calls[0][0]).toMatchObject({
      message: expect.stringContaining('覆盖'),
    })
    expect((wrapper.find('input[name="name"]').element as HTMLInputElement).value).toBe('张三')
    expect((wrapper.find('input[name="phone"]').element as HTMLInputElement).value).toBe(
      '13800138000'
    )
  })

  it('取消覆盖时保留用户已输入的内容', async () => {
    rememberOrderContact('张三', '13800138000')
    mockDialog.mockRejectedValueOnce(new Error('cancel'))
    const wrapper = mountView()

    await openForm(wrapper)
    await wrapper.find('input[name="name"]').setValue('李四')
    await wrapper.find('.recent-contact').trigger('click')
    await flushPromises()

    expect((wrapper.find('input[name="name"]').element as HTMLInputElement).value).toBe('李四')
    expect((wrapper.find('input[name="phone"]').element as HTMLInputElement).value).toBe('')
  })

  it('支持删除单条与清空整份列表', async () => {
    const now = Date.now()
    rememberOrderContact('张三', '13800138000', now - 1000)
    rememberOrderContact('李四', '13900139000', now)
    const wrapper = mountView()

    await openForm(wrapper)
    expect(wrapper.findAll('.recent-contact')).toHaveLength(2)

    await wrapper.find('.recent-contact-remove').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.recent-contact')).toHaveLength(1)
    expect(loadOrderContacts()).toHaveLength(1)

    await wrapper.find('.recent-contacts-clear').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.recent-contact')).toHaveLength(0)
    expect(loadOrderContacts()).toEqual([])
  })

  it('超过 12 小时未使用的记录不再展示', async () => {
    rememberOrderContact('张三', '13800138000', Date.now() - ORDER_CONTACTS_TTL_MS - 1)
    const wrapper = mountView()

    await openForm(wrapper)
    expect(wrapper.find('.recent-contact').exists()).toBe(false)
  })
})

describe('进入详情页的初始滚动位置', () => {
  it('清掉上一页留在大厅滚动容器上的滚动距离，并把文档滚回顶部', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    // 模拟列表页与详情页共用的滚动容器（TabbarLayout 的 .tabbar-content）已滚动一段距离
    const scroller = document.createElement('div')
    let scrollTop = 320
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value },
    })
    document.body.appendChild(scroller)

    const wrapper = mountView({ attachTo: scroller })
    await flushPromises()

    // 初始状态顶部（返回按钮、价格）不应被滚动内容顶出可视区
    expect(scrollTop).toBe(0)
    expect(scrollTo).toHaveBeenCalledWith(0, 0)

    wrapper.unmount()
    scroller.remove()
    scrollTo.mockRestore()
  })
})
