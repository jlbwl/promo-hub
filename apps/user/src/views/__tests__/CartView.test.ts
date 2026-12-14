/**
 * CartView 测试：已下架产品的收藏仍保留在列表里，但盖章「已下架」且点击只给直白提示
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import Vant from 'vant'
import type { CartItem as CartItemEntity } from '@promo/shared/types'
import CartView from '../CartView.vue'
import { get } from '@promo/shared/utils/request'
import { resetPriceVisibility } from '../../composables/usePriceVisibility'

enableAutoUnmount(afterEach)

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))

const push = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push }),
}))

vi.mock('vant', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vant')>()
  return {
    ...actual,
    showToast: vi.fn(),
    showConfirmDialog: vi.fn().mockResolvedValue(undefined),
  }
})

const SwipeCellStub = defineComponent({
  name: 'VanSwipeCell',
  template: '<div class="swipe-cell-stub"><slot /></div>',
})

const PassthroughStub = defineComponent({
  props: { modelValue: { type: Boolean, default: false } },
  template: '<div><slot /></div>',
})

const EmptyStub = defineComponent({
  props: { description: { type: String, default: '' } },
  template: '<div class="empty-stub">{{ description }}<slot name="bottom" /></div>',
})

const ButtonStub = defineComponent({
  emits: ['click'],
  template: '<button class="van-button-stub" @click="$emit(\'click\')"><slot /></button>',
})

const mountCart = () =>
  mount(CartView, {
    global: {
      plugins: [Vant],
      directives: { lazy: {} },
      stubs: {
        UsageGuideButton: true,
        'van-swipe-cell': SwipeCellStub,
        'van-pull-refresh': PassthroughStub,
        'van-empty': EmptyStub,
        'van-button': ButtonStub,
        'van-checkbox': true,
      },
    },
  })

const makeItem = (overrides: Partial<CartItemEntity> & { id: string }): CartItemEntity => ({
  userId: 'u1',
  productId: `p_${overrides.id}`,
  productName: `产品${overrides.id}`,
  productPrice: 99,
  coverImage: '',
  optionLabel: '',
  addedAt: '2026-01-01 00:00:00',
  productStatus: 'published',
  ...overrides,
})

const mockGet = vi.mocked(get)

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
  resetPriceVisibility()
  mockGet.mockImplementation((url: string) => {
    if (url === '/users/me/price-visibility') {
      return Promise.resolve({ code: 0, message: 'ok', data: { priceHidden: false, canToggle: true } })
    }
    if (url === '/cart') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: [
          makeItem({ id: 'c1', productStatus: 'published' }),
          makeItem({ id: 'c2', productId: 'p_offline', productStatus: 'offline' }),
        ],
      })
    }
    return Promise.reject(new Error(`unexpected url ${url}`))
  })
})

describe('收藏列表中的已下架产品', () => {
  it('下架产品的收藏不会被过滤掉，仍占一条并盖「已下架」印章', async () => {
    const wrapper = mountCart()
    await flushPromises()

    // 两条收藏都在：下架不等于丢收藏
    expect(wrapper.findAll('.cart-item')).toHaveLength(2)
    expect(wrapper.find('.mast-count').text()).toContain('2')

    const rows = wrapper.findAll('.cart-item')
    expect(rows[0].find('.item-stamp').exists()).toBe(false)
    expect(rows[1].find('.item-stamp').text()).toBe('下线了')
    // 视觉换成水印，语义仍是「已下架」，读屏不乱
    expect(rows[1].find('.item-stamp').attributes('aria-label')).toBe('已下架')
    expect(rows[1].classes()).toContain('is-offline')
    // 产品名与选项仍可读，只是弱化
    expect(rows[1].find('.item-name').text()).toBe('产品c2')
  })

  it('点击已下架的收藏：直白提示已被产品经理下架，不再跳到详情页撞技术化报错', async () => {
    const wrapper = mountCart()
    await flushPromises()
    const { showToast } = await import('vant')

    const rows = wrapper.findAll('.cart-item')
    await rows[1].find('.item-info').trigger('click')
    await flushPromises()

    expect(vi.mocked(showToast)).toHaveBeenCalledWith('该产品已被产品经理下架')
    expect(push).not.toHaveBeenCalled()
  })

  it('点击正常收藏：仍然跳转详情页并自动打开做单表单', async () => {
    const wrapper = mountCart()
    await flushPromises()

    await wrapper.findAll('.cart-item')[0].find('.item-info').trigger('click')
    await flushPromises()

    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/product/p_c1', query: expect.objectContaining({ order: '1' }) })
    )
  })

  it('产品已被删除（状态为空串）时同样按已下架处理', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/users/me/price-visibility') {
        return Promise.resolve({ code: 0, message: 'ok', data: { priceHidden: false, canToggle: true } })
      }
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: [makeItem({ id: 'c3', productId: 'p_gone', productStatus: '' })],
      })
    })

    const wrapper = mountCart()
    await flushPromises()

    expect(wrapper.find('.item-stamp').text()).toBe('下线了')
  })
})
