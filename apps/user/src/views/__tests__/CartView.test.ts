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
    expect(wrapper.findAll('.mast-stats__item')[0].text()).toContain('2')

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

describe('收藏顶部统计标签与筛选', () => {
  const statText = (wrapper: ReturnType<typeof mountCart>, index: number) =>
    wrapper.findAll('.mast-stats__item')[index].text().replace(/\s+/g, '')

  it('三个统计格按 全部 / 可做单 / 已下架 展示计数', async () => {
    const wrapper = mountCart()
    await flushPromises()

    const items = wrapper.findAll('.mast-stats__item')
    expect(items).toHaveLength(3)
    expect(statText(wrapper, 0)).toBe('2全部')
    expect(statText(wrapper, 1)).toBe('1可做单')
    expect(statText(wrapper, 2)).toBe('1已下架')
  })

  it('点击「已下架」统计格只展示下架收藏，点「全部」恢复', async () => {
    const wrapper = mountCart()
    await flushPromises()

    await wrapper.findAll('.mast-stats__item')[2].trigger('click')
    expect(wrapper.findAll('.cart-item')).toHaveLength(1)
    expect(wrapper.find('.item-stamp').exists()).toBe(true)

    await wrapper.findAll('.mast-stats__item')[0].trigger('click')
    expect(wrapper.findAll('.cart-item')).toHaveLength(2)
  })

  it('切换筛选会把不可见的已选收敛掉，批量操作不会作用到看不见的收藏', async () => {
    const wrapper = mountCart()
    await flushPromises()

    // 进入管理 → 追加只读的「已选中」格
    await wrapper.find('.manage-toggle').trigger('click')
    expect(wrapper.findAll('.mast-stats__item')).toHaveLength(4)
    expect(statText(wrapper, 3)).toBe('0已选中')

    // 勾选「可做单」的那一条（管理模式下行内点击即切换勾选）
    await wrapper.findAll('.cart-item')[0].find('.item-info').trigger('click')
    expect(statText(wrapper, 3)).toBe('1已选中')

    // 切到已下架：可见项变化，已选收敛为 0
    await wrapper.findAll('.mast-stats__item')[2].trigger('click')
    expect(wrapper.findAll('.cart-item')).toHaveLength(1)
    expect(statText(wrapper, 3)).toBe('0已选中')
  })

  it('筛选后为空时提示与「收藏是空的」区分，并可一键查看全部', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/users/me/price-visibility') {
        return Promise.resolve({ code: 0, message: 'ok', data: { priceHidden: false, canToggle: true } })
      }
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: [makeItem({ id: 'c1', productStatus: 'published' })],
      })
    })

    const wrapper = mountCart()
    await flushPromises()

    await wrapper.findAll('.mast-stats__item')[2].trigger('click')
    expect(wrapper.find('.empty-stub').text()).toContain('没有已下架的收藏')
    expect(wrapper.find('.empty-stub').text()).toContain('查看全部')

    await wrapper.find('.van-button-stub').trigger('click')
    expect(wrapper.findAll('.cart-item')).toHaveLength(1)
  })
})
