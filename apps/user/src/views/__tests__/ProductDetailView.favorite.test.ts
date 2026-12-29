/**
 * 产品详情页收藏按钮：未登录引导登录、登录后乐观切换、失败回滚、不可售时禁用
 */
/* eslint-disable vue/one-component-per-file */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { showDialog, showToast } from 'vant'
import { get, post } from '@promo/shared/utils/request'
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
  del: vi.fn(),
}))

// 价格可见性按账号存服务端，与收藏无关，用例里固定为默认显示
vi.mock('../../composables/usePriceVisibility', async () => {
  const { computed } = await import('vue')
  return {
    usePriceVisibility: () => ({
      priceHidden: computed(() => false),
      canToggle: computed(() => true),
      setHidden: vi.fn(),
      load: vi.fn(),
    }),
    loadPriceVisibility: vi.fn(),
  }
})

const detail = {
  id: 'p1',
  title: '收藏测试产品',
  price: 9.9,
  stock: -1,
  status: 'published',
  description: '<p>描述</p>',
  images: [] as string[],
  options: [] as Array<{ label: string }>,
}

/** 底部操作位：把 text / disabled / click 透出来，便于断言与触发 */
const ActionBarIconStub = defineComponent({
  name: 'VanActionBarIcon',
  props: {
    text: { type: String, default: '' },
    icon: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
  },
  emits: ['click'],
  setup(props, { emit }) {
    return () =>
      h(
        'button',
        {
          class: 'ab-icon',
          disabled: props.disabled,
          onClick: () => emit('click'),
        },
        props.text
      )
  },
})

const viewStubs = {
  'van-action-bar': defineComponent({ template: '<div><slot /></div>' }),
  'van-action-bar-icon': ActionBarIconStub,
  'van-action-bar-button': true,
  'van-icon': true,
  'van-nav-bar': true,
  'van-popup': true,
  'van-radio-group': true,
  'van-cell-group': true,
  'van-cell': true,
  'van-loading': true,
  'van-form': true,
  'van-field': true,
  'van-button': true,
}

const mountView = () => mount(ProductDetailView, { global: { stubs: viewStubs } })

/** 收藏按钮：按文案定位（未收藏为「收藏」、已收藏为「已收藏」） */
const findFavoriteButton = (wrapper: ReturnType<typeof mountView>) =>
  wrapper.findAll('.ab-icon').find((button) => button.text().includes('收藏'))

const login = () => {
  localStorage.setItem('user_token', 'token')
  localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  vi.mocked(get)
    .mockResolvedValueOnce({ code: 0, message: 'ok', data: detail })
    .mockResolvedValueOnce({ code: 0, message: 'ok', data: [] })
})

describe('未登录点击收藏', () => {
  it('弹出登录引导并跳转登录页，不发收藏请求', async () => {
    vi.mocked(showDialog).mockResolvedValue(undefined as never)
    const wrapper = mountView()
    await flushPromises()

    const favBtn = findFavoriteButton(wrapper)
    expect(favBtn).toBeTruthy()
    await favBtn?.trigger('click')
    await flushPromises()

    expect(showDialog).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('登录') })
    )
    expect(routerMock.push).toHaveBeenCalledWith({
      name: 'Login',
      query: { redirect: '/product/p1' },
    })
    expect(post).not.toHaveBeenCalled()
  })

  it('取消登录时停留在详情页，不发收藏请求', async () => {
    vi.mocked(showDialog).mockRejectedValue(new Error('cancel'))
    const wrapper = mountView()
    await flushPromises()

    await findFavoriteButton(wrapper)?.trigger('click')
    await flushPromises()

    expect(routerMock.push).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })
})

describe('登录后收藏切换', () => {
  it('点击后立即乐观显示已收藏，再以接口结果校正', async () => {
    login()
    vi.mocked(post).mockResolvedValue({ code: 0, message: 'ok', data: { id: 'c1' } })
    const wrapper = mountView()
    await flushPromises()

    const favBtn = findFavoriteButton(wrapper)
    expect(favBtn?.text()).toBe('收藏')

    await favBtn?.trigger('click')
    // 乐观更新：接口尚未返回，按钮已变为「已收藏」
    expect(findFavoriteButton(wrapper)?.text()).toBe('已收藏')

    await flushPromises()
    expect(post).toHaveBeenCalledWith(
      '/cart',
      expect.objectContaining({ productId: 'p1', userId: 'u1' })
    )
    expect(findFavoriteButton(wrapper)?.text()).toBe('已收藏')
    expect(showToast).toHaveBeenCalledWith('已收藏')
  })

  it('接口失败时回滚为未收藏并提示', async () => {
    login()
    vi.mocked(post).mockRejectedValue(new Error('收藏失败'))
    const wrapper = mountView()
    await flushPromises()

    await findFavoriteButton(wrapper)?.trigger('click')
    await flushPromises()

    expect(findFavoriteButton(wrapper)?.text()).toBe('收藏')
    expect(showToast).toHaveBeenCalledWith('收藏失败')
  })
})

describe('产品不可售时', () => {
  it('详情加载失败（已下架）时收藏按钮禁用', async () => {
    login()
    vi.mocked(get).mockReset()
    vi.mocked(get).mockRejectedValueOnce(new Error('该产品已下架'))
    const wrapper = mountView()
    await flushPromises()

    const favBtn = findFavoriteButton(wrapper)
    expect(favBtn?.attributes('disabled')).toBeDefined()

    await favBtn?.trigger('click')
    await flushPromises()
    expect(post).not.toHaveBeenCalled()
  })
})
