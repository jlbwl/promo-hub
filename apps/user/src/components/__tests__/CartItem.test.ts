/**
 * CartItem 组件测试：收藏页跟随「隐藏价格」偏好，遮挡态与大厅同套文案
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import Vant from 'vant'
import type { CartItem as CartItemEntity } from '@promo/shared/types'
import CartItem from '../CartItem.vue'

// 可见性已改为按账号存服务端：组件只消费 composable 的响应式状态，用例在挂载前设值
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

const item: CartItemEntity = {
  id: 'c_1',
  userId: 'u_1',
  productId: 'p_1',
  productName: '测试产品',
  productPrice: 99,
  coverImage: '',
  optionLabel: 'A套餐',
  addedAt: '2026-01-01 00:00:00',
}

const mountItem = (props: Record<string, unknown> = {}) =>
  mount(CartItem, {
    props: { item, ...props },
    global: { plugins: [Vant] },
  })

beforeEach(() => {
  localStorage.clear()
  visibilityState.priceHidden = false
})

describe('CartItem 价格可见性', () => {
  it('偏好为显示时渲染真实价格', () => {
    const w = mountItem()
    expect(w.find('.item-price').text()).toBe('¥99')
    expect(w.find('.item-price').attributes('aria-label')).toBeUndefined()
  })

  it('偏好为隐藏时显示与大厅同款占位，不出现真实金额', () => {
    visibilityState.priceHidden = true
    const w = mountItem()

    expect(w.find('.item-price').text()).toBe('¥••••')
    expect(w.find('.item-price').classes()).toContain('item-price--masked')
    expect(w.find('.item-price').attributes('aria-label')).toBe('价格已隐藏')
    expect(w.text()).not.toContain('99')
  })

  it('隐藏态不影响名称与选项渲染', () => {
    visibilityState.priceHidden = true
    const w = mountItem()

    expect(w.find('.item-name').text()).toBe('测试产品')
    expect(w.find('.item-option').text()).toBe('A套餐')
  })
})
