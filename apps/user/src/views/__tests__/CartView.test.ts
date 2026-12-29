/**
 * CartView 测试：收藏页用 3D 环形轮播替换列表后，
 * 已下架产品仍留在环上并盖章，做单 / 批量移除两条主链路保持可用
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import Vant from 'vant'
import type { CartItem as CartItemEntity } from '@promo/shared/types'
import CartView from '../CartView.vue'
import { get, del } from '@promo/shared/utils/request'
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
const mockDel = vi.mocked(del)

/** 三件收藏：环上左右各一张邻卡都露得出来 */
const defaultItems = () => [
  makeItem({ id: 'c1', productStatus: 'published' }),
  makeItem({ id: 'c2', productId: 'p_offline', productStatus: 'offline' }),
  makeItem({ id: 'c3', productStatus: 'published' }),
]

const answerWith = (items: CartItemEntity[], priceHidden = false) => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/users/me/price-visibility') {
      return Promise.resolve({ code: 0, message: 'ok', data: { priceHidden, canToggle: true } })
    }
    if (url === '/cart') {
      return Promise.resolve({ code: 0, message: 'ok', data: items })
    }
    return Promise.reject(new Error(`unexpected url ${url}`))
  })
}

/** 找环上展示某个产品的卡片 */
const cardOf = (wrapper: ReturnType<typeof mountCart>, name: string) =>
  wrapper.findAll('.fav-ring__card').find(card => card.text().includes(name))

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
  resetPriceVisibility()
  mockDel.mockResolvedValue({ code: 0, message: 'ok', data: { removed: 1 } })
  answerWith(defaultItems())
})

describe('收藏环形轮播中的已下架产品', () => {
  it('下架产品的收藏不会被过滤掉，仍在环上并盖「已下架」印章', async () => {
    const wrapper = mountCart()
    await flushPromises()

    // 三件收藏都在环上：下架不等于丢收藏
    expect(wrapper.findAll('.fav-ring__card')).toHaveLength(3)
    expect(wrapper.findAll('.mast-stats__item')[0].text()).toContain('3')

    const offline = cardOf(wrapper, '产品c2')
    expect(offline).toBeTruthy()
    // 视觉换成印章，语义仍是「已下架」，读屏不乱
    expect(offline?.find('.fav-ring__stamp').text()).toBe('下线了')
    expect(offline?.find('.fav-ring__stamp').attributes('aria-label')).toBe('已下架')
    expect(offline?.classes()).toContain('is-offline')
    // 产品名仍可读，只是弱化
    expect(offline?.find('.fav-ring__name').text()).toBe('产品c2')
    // 正常产品不盖章
    expect(cardOf(wrapper, '产品c1')?.find('.fav-ring__stamp').exists()).toBe(false)
  })

  it('点击已下架的收藏：直白提示已被产品经理下架，不再跳到详情页撞技术化报错', async () => {
    const wrapper = mountCart()
    await flushPromises()
    const { showToast } = await import('vant')

    // 侧卡先转到正中，再点一次才是做单
    await cardOf(wrapper, '产品c2')?.trigger('click')
    await flushPromises()
    expect(wrapper.find('.fav-ring__card.is-active').text()).toContain('产品c2')

    await wrapper.find('.fav-ring__card.is-active').trigger('click')
    await flushPromises()

    expect(vi.mocked(showToast)).toHaveBeenCalledWith('该产品已被产品经理下架')
    expect(push).not.toHaveBeenCalled()
  })

  it('点击居中的收藏：仍然跳转详情页并自动打开做单表单', async () => {
    const wrapper = mountCart()
    await flushPromises()

    await wrapper.find('.fav-ring__card.is-active').trigger('click')
    await flushPromises()

    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/product/p_c1', query: expect.objectContaining({ order: '1' }) })
    )
  })

  it('「直接做单」按钮作用在当前居中卡上，同样带 order=1 跳转', async () => {
    const wrapper = mountCart()
    await flushPromises()

    await wrapper.find('.ring-actions__primary').trigger('click')
    await flushPromises()

    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/product/p_c1', query: expect.objectContaining({ order: '1' }) })
    )
  })

  it('产品已被删除（状态为空串）时同样按已下架处理', async () => {
    answerWith([makeItem({ id: 'c3', productId: 'p_gone', productStatus: '' })])

    const wrapper = mountCart()
    await flushPromises()

    expect(wrapper.find('.fav-ring__stamp').text()).toBe('下线了')
  })

  it('隐藏价格偏好下，卡片只显示「价格已隐藏」', async () => {
    answerWith(defaultItems(), true)

    const wrapper = mountCart()
    await flushPromises()

    expect(wrapper.find('.fav-ring__price-hidden').text()).toBe('价格已隐藏')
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
    expect(statText(wrapper, 0)).toBe('3全部')
    expect(statText(wrapper, 1)).toBe('2可做单')
    expect(statText(wrapper, 2)).toBe('1已下架')
  })

  it('点击「已下架」统计格只展示下架收藏，点「全部」恢复', async () => {
    const wrapper = mountCart()
    await flushPromises()

    await wrapper.findAll('.mast-stats__item')[2].trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.fav-ring__card')).toHaveLength(1)
    expect(wrapper.find('.fav-ring__stamp').exists()).toBe(true)

    await wrapper.findAll('.mast-stats__item')[0].trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.fav-ring__card')).toHaveLength(3)
  })

  it('切换筛选会把不可见的已选收敛掉，批量操作不会作用到看不见的收藏', async () => {
    const wrapper = mountCart()
    await flushPromises()

    // 进入管理 → 追加只读的「已选中」格
    await wrapper.find('.manage-toggle').trigger('click')
    expect(wrapper.findAll('.mast-stats__item')).toHaveLength(4)
    expect(statText(wrapper, 3)).toBe('0已选中')

    // 管理模式下点卡片即切换勾选
    await wrapper.find('.fav-ring__card.is-active').trigger('click')
    expect(statText(wrapper, 3)).toBe('1已选中')

    // 切到已下架：可见项变化，已选收敛为 0
    await wrapper.findAll('.mast-stats__item')[2].trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.fav-ring__card')).toHaveLength(1)
    expect(statText(wrapper, 3)).toBe('0已选中')
  })

  it('筛选后为空时提示与「收藏是空的」区分，并可一键查看全部', async () => {
    answerWith([makeItem({ id: 'c1', productStatus: 'published' })])

    const wrapper = mountCart()
    await flushPromises()

    await wrapper.findAll('.mast-stats__item')[2].trigger('click')
    expect(wrapper.find('.empty-stub').text()).toContain('没有已下架的收藏')
    expect(wrapper.find('.empty-stub').text()).toContain('查看全部')

    await wrapper.find('.van-button-stub').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.fav-ring__card')).toHaveLength(1)
  })
})

describe('收藏页的批量移除', () => {
  it('勾选卡片后用底部「批量移除」一次取消，环上同步减少', async () => {
    const wrapper = mountCart()
    await flushPromises()

    await wrapper.find('.manage-toggle').trigger('click')
    await wrapper.find('.fav-ring__card.is-active').trigger('click')
    expect(wrapper.find('.batch-remove').text()).toContain('批量移除（1）')

    await wrapper.find('.batch-remove').trigger('click')
    await flushPromises()

    expect(mockDel).toHaveBeenCalledWith('/cart/batch', { ids: ['c1'] })
    // 只剩两件时环上一次只居中一张，用序号确认列表已同步收敛
    expect(wrapper.find('.fav-ring__counter').text()).toBe('1 / 2')
  })
})
