/**
 * FavoriteCoverflow 组件测试：真实收藏接口的展示、空态、失败降级、
 * 自动播放 / 触摸暂停 / 横向滑动与点击事件
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import FavoriteCoverflow from '../FavoriteCoverflow.vue'
import { get } from '@promo/shared/utils/request'
import type { CartItem } from '@promo/shared/types'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
}))

enableAutoUnmount(afterEach)

const mockGet = vi.mocked(get)

const cartItem = (id: string, overrides: Partial<CartItem> = {}): CartItem => ({
  id,
  userId: 'u1',
  productId: `p_${id}`,
  productName: `收藏产品 ${id}`,
  productPrice: 88,
  coverImage: '',
  addedAt: '2026-01-01 00:00:00',
  productStatus: 'published',
  ...overrides,
})

const login = () => {
  localStorage.setItem('user_token', 't')
  localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
}

const mountCoverflow = () => mount(FavoriteCoverflow)

/** 当前居中卡片的下标（首屏落在第 2 张，便于左右同时看到邻卡） */
const activeIndex = (wrapper: ReturnType<typeof mountCoverflow>) =>
  wrapper.findAll('.fav-slide').findIndex(card => card.classes().includes('is-active'))

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [] })
})

describe('FavoriteCoverflow', () => {
  it('访客不请求收藏接口，也不渲染轮播区', async () => {
    const wrapper = mountCoverflow()
    await flushPromises()

    expect(wrapper.find('.fav-cf').exists()).toBe(false)
    expect(mockGet).not.toHaveBeenCalled()
  })

  it('收藏为空时展示空态，不出现空白区域', async () => {
    login()
    const wrapper = mountCoverflow()
    await flushPromises()

    expect(mockGet).toHaveBeenCalledWith('/cart', { userId: 'u1' })
    expect(wrapper.find('.fav-cf__fallback').text()).toContain('还没有收藏的产品')
  })

  it('按接口返回渲染收藏卡片与价格，首屏居中第 2 张', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [cartItem('a'), cartItem('b', { productPrice: 8.5 }), cartItem('c')],
    })
    const wrapper = mountCoverflow()
    await flushPromises()

    // 占位卡不计入 .fav-slide
    expect(wrapper.findAll('.fav-slide')).toHaveLength(3)
    expect(wrapper.find('.fav-cf__count').text()).toBe('3 件')
    expect(wrapper.text()).toContain('收藏产品 a')
    expect(wrapper.text()).toContain('¥88')
    expect(wrapper.text()).toContain('¥8.5')
    expect(activeIndex(wrapper)).toBe(1)
  })

  it('隐藏价格时卡片只显示遮挡文案', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [cartItem('a')] })
    const wrapper = mount(FavoriteCoverflow, { props: { maskPrice: true } })
    await flushPromises()

    expect(wrapper.find('.fav-card__price-hidden').text()).toBe('价格已隐藏')
    expect(wrapper.text()).not.toContain('¥88')
  })

  it('接口失败时展示可重试的降级态，重试成功后恢复轮播', async () => {
    login()
    mockGet.mockRejectedValueOnce(new Error('network down'))
    const wrapper = mountCoverflow()
    await flushPromises()

    expect(wrapper.find('.fav-cf__fallback').text()).toContain('收藏加载失败')

    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [cartItem('a')] })
    await wrapper.find('.fav-cf__retry').trigger('click')
    await flushPromises()

    expect(wrapper.find('.fav-cf__fallback').exists()).toBe(false)
    expect(wrapper.findAll('.fav-slide')).toHaveLength(1)
  })

  it('点击居中卡片抛出 select 事件，携带产品 id 与状态', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [cartItem('a')] })
    const wrapper = mountCoverflow()
    await flushPromises()

    await wrapper.find('.fav-slide.is-active').trigger('click')

    expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({
      productId: 'p_a',
      productStatus: 'published',
      productName: '收藏产品 a',
    })
  })

  it('收藏已加载时刷新失败保留原有卡片，不清空轮播', async () => {
    login()
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [cartItem('a')] })
    const wrapper = mountCoverflow()
    await flushPromises()

    mockGet.mockRejectedValueOnce(new Error('network down'))
    await (wrapper.vm as unknown as { load: () => Promise<boolean> }).load()
    await flushPromises()

    expect(wrapper.find('.fav-cf__fallback').exists()).toBe(false)
    expect(wrapper.findAll('.fav-slide')).toHaveLength(1)
  })

  it('自动播放按间隔切卡，触摸按下暂停、抬手后恢复', async () => {
    vi.useFakeTimers()
    try {
      login()
      mockGet.mockResolvedValue({
        code: 0,
        message: 'ok',
        data: [cartItem('a'), cartItem('b'), cartItem('c')],
      })
      const wrapper = mountCoverflow()
      await vi.advanceTimersByTimeAsync(0)

      expect(activeIndex(wrapper)).toBe(1)
      await vi.advanceTimersByTimeAsync(3600)
      expect(activeIndex(wrapper)).toBe(2)

      // 手指按下：暂停自动播放，超过一个周期仍停在原卡
      await wrapper.find('.fav-cf__stage').trigger('touchstart', {
        touches: [{ clientX: 200, clientY: 100 }],
      })
      await vi.advanceTimersByTimeAsync(4200)
      expect(activeIndex(wrapper)).toBe(2)

      // 抬手（同一坐标不算滑动）：恢复自动播放，继续前进并在末尾回卷到第一张
      await wrapper.find('.fav-cf__stage').trigger('touchend', {
        changedTouches: [{ clientX: 200, clientY: 100 }],
      })
      await vi.advanceTimersByTimeAsync(3600)
      expect(activeIndex(wrapper)).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('横向滑动切卡，滑动结束补发的点击不跳详情', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [cartItem('a'), cartItem('b'), cartItem('c')],
    })
    const wrapper = mountCoverflow()
    await flushPromises()

    const stage = wrapper.find('.fav-cf__stage')
    await stage.trigger('touchstart', { touches: [{ clientX: 300, clientY: 200 }] })
    await stage.trigger('touchend', { changedTouches: [{ clientX: 220, clientY: 200 }] })
    await flushPromises()

    // 左滑进入下一张
    expect(activeIndex(wrapper)).toBe(2)

    await wrapper.find('.fav-slide.is-active').trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('纵向滑动不切卡，点击仍可进入详情', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [cartItem('a'), cartItem('b'), cartItem('c')],
    })
    const wrapper = mountCoverflow()
    await flushPromises()

    const stage = wrapper.find('.fav-cf__stage')
    await stage.trigger('touchstart', { touches: [{ clientX: 200, clientY: 300 }] })
    await stage.trigger('touchend', { changedTouches: [{ clientX: 205, clientY: 180 }] })
    await flushPromises()

    expect(activeIndex(wrapper)).toBe(1)

    await wrapper.find('.fav-slide.is-active').trigger('click')
    expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({ productId: 'p_b' })
  })
})
