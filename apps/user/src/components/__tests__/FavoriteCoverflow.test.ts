/**
 * FavoriteCoverflow 组件测试：真实收藏接口的展示、空态、失败降级、
 * 无限循环（自动播放 / 横滑两个方向）、触摸暂停与点击事件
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

/** 当前居中卡片的产品名：三份虚拟卡片中始终只应有一张处于居中态 */
const activeLabel = (wrapper: ReturnType<typeof mountCoverflow>) =>
  wrapper.find('.fav-slide.is-active').attributes('aria-label')

/** 当前可见卡片的产品名（隐藏槽位不计入） */
const visibleLabels = (wrapper: ReturnType<typeof mountCoverflow>) =>
  wrapper
    .findAll('.fav-slide')
    .filter(card => !card.classes().includes('is-hidden'))
    .map(card => card.attributes('aria-label'))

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

  it('按接口返回渲染收藏卡片与价格，首屏居中第 2 张且只有一张居中卡', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [cartItem('a'), cartItem('b', { productPrice: 8.5 }), cartItem('c')],
    })
    const wrapper = mountCoverflow()
    await flushPromises()

    // 三份虚拟轨道，界面只露出居中 + 左右各一张，且没有重复卡
    expect(wrapper.findAll('.fav-slide.is-active')).toHaveLength(1)
    expect(visibleLabels(wrapper)).toEqual(['收藏产品 a', '收藏产品 b', '收藏产品 c'])
    expect(activeLabel(wrapper)).toBe('收藏产品 b')
    expect(wrapper.find('.fav-cf__count').text()).toBe('3 件')
    expect(wrapper.text()).toContain('¥8.5')
  })

  it('收藏中夹带下架产品时只保留在售卡片，下架卡片不可见也不可点', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [
        cartItem('a'),
        cartItem('b', { productStatus: 'offline' }),
        cartItem('c'),
        // 产品已删除：接口回填空串，同样视为下架
        cartItem('d', { productStatus: '' }),
        // 旧响应没有 productStatus：不误判为下架
        cartItem('e', { productStatus: undefined }),
      ],
    })
    const wrapper = mountCoverflow()
    await flushPromises()

    expect(wrapper.find('.fav-cf__count').text()).toBe('3 件')
    expect(visibleLabels(wrapper)).toEqual(['收藏产品 a', '收藏产品 c', '收藏产品 e'])
    expect(wrapper.text()).not.toContain('收藏产品 b')
    expect(wrapper.text()).not.toContain('收藏产品 d')
    // 点击仍然只落在在售产品上
    await wrapper.find('.fav-slide.is-active').trigger('click')
    expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({
      productId: 'p_c',
      productStatus: 'published',
    })
  })

  it('收藏全部下架时退回空态，刷新出现在售产品后恢复轮播', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [cartItem('a', { productStatus: 'offline' })],
    })
    const wrapper = mountCoverflow()
    await flushPromises()

    expect(wrapper.find('.fav-cf__fallback').text()).toContain('还没有收藏的产品')
    expect(wrapper.findAll('.fav-slide')).toHaveLength(0)

    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [cartItem('b')] })
    await (wrapper.vm as unknown as { load: () => Promise<boolean> }).load()
    await flushPromises()

    expect(wrapper.find('.fav-cf__fallback').exists()).toBe(false)
    expect(activeLabel(wrapper)).toBe('收藏产品 b')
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
    expect(activeLabel(wrapper)).toBe('收藏产品 a')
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
    expect(activeLabel(wrapper)).toBe('收藏产品 a')
  })

  it('自动播放持续同向循环：末张之后回到首张，不重复、不丢索引', async () => {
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

      expect(activeLabel(wrapper)).toBe('收藏产品 b')
      await vi.advanceTimersByTimeAsync(3600)
      expect(activeLabel(wrapper)).toBe('收藏产品 c')

      // 末张继续前进：同一方向回到首张，而不是倒退
      await vi.advanceTimersByTimeAsync(3600)
      expect(activeLabel(wrapper)).toBe('收藏产品 a')
      // 归一化完成后仍只有一张居中卡，可见三张互不重复
      await vi.advanceTimersByTimeAsync(600)
      expect(wrapper.findAll('.fav-slide.is-active')).toHaveLength(1)
      // 界面仍是「左邻 / 居中 / 右邻」，顺序不倒置，也没有重复卡
      expect(visibleLabels(wrapper)).toEqual(['收藏产品 c', '收藏产品 a', '收藏产品 b'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('触摸按下暂停自动播放，抬手后从暂停处继续', async () => {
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

      await wrapper.find('.fav-cf__stage').trigger('touchstart', {
        touches: [{ clientX: 200, clientY: 100 }],
      })
      // 暂按 300ms（未达长按时长）：只暂停，不锁定
      await vi.advanceTimersByTimeAsync(300)
      expect(activeLabel(wrapper)).toBe('收藏产品 b')
      expect(wrapper.find('.fav-cf__locked').exists()).toBe(false)

      await wrapper.find('.fav-cf__stage').trigger('touchend', {
        changedTouches: [{ clientX: 200, clientY: 100 }],
      })
      await vi.advanceTimersByTimeAsync(3600)
      expect(activeLabel(wrapper)).toBe('收藏产品 c')
    } finally {
      vi.useRealTimers()
    }
  })

  it('手动横滑两个方向都能首尾相接', async () => {
    login()
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [cartItem('a'), cartItem('b'), cartItem('c')],
    })
    const wrapper = mountCoverflow()
    await flushPromises()
    const stage = wrapper.find('.fav-cf__stage')

    // 左滑：下一张，滑动结束补发的点击不跳详情
    await stage.trigger('touchstart', { touches: [{ clientX: 300, clientY: 200 }] })
    await stage.trigger('touchend', { changedTouches: [{ clientX: 220, clientY: 200 }] })
    await flushPromises()
    expect(activeLabel(wrapper)).toBe('收藏产品 c')

    await wrapper.find('.fav-slide.is-active').trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()

    // 再左滑一次：末张之后同向前进回首张
    await stage.trigger('touchstart', { touches: [{ clientX: 300, clientY: 200 }] })
    await stage.trigger('touchend', { changedTouches: [{ clientX: 220, clientY: 200 }] })
    await flushPromises()
    expect(activeLabel(wrapper)).toBe('收藏产品 a')

    // 右滑：从首张同向反向回到末张
    await stage.trigger('touchstart', { touches: [{ clientX: 200, clientY: 200 }] })
    await stage.trigger('touchend', { changedTouches: [{ clientX: 280, clientY: 200 }] })
    await flushPromises()
    expect(activeLabel(wrapper)).toBe('收藏产品 c')
    expect(wrapper.findAll('.fav-slide.is-active')).toHaveLength(1)
  })

  it('纵向滑动不切卡，拖动后紧跟的点击被丢弃，稍后点击仍可进详情', async () => {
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

      const stage = wrapper.find('.fav-cf__stage')
      await stage.trigger('touchstart', { touches: [{ clientX: 200, clientY: 300 }] })
      await stage.trigger('touchend', { changedTouches: [{ clientX: 205, clientY: 180 }] })
      expect(activeLabel(wrapper)).toBe('收藏产品 b')

      // 拖动结束时浏览器补发的点击不跳详情，避免滚动误触
      await wrapper.find('.fav-slide.is-active').trigger('click')
      expect(wrapper.emitted('select')).toBeUndefined()

      // 超过抑制窗口后的新点击正常进入详情
      await vi.advanceTimersByTimeAsync(400)
      await wrapper.find('.fav-slide.is-active').trigger('click')
      expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({ productId: 'p_b' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('长按锁定后停止自动播放、不跳详情，再次长按解锁恢复', async () => {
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
      const stage = wrapper.find('.fav-cf__stage')

      await stage.trigger('touchstart', { touches: [{ clientX: 200, clientY: 200 }] })
      await vi.advanceTimersByTimeAsync(520)
      expect(wrapper.find('.fav-cf__locked').exists()).toBe(true)

      await stage.trigger('touchend', { changedTouches: [{ clientX: 200, clientY: 200 }] })
      // 长按抬手后补发的点击必须被丢弃
      await wrapper.find('.fav-slide.is-active').trigger('click')
      expect(wrapper.emitted('select')).toBeUndefined()

      // 锁定期间自动播放保持停止
      await vi.advanceTimersByTimeAsync(8000)
      expect(activeLabel(wrapper)).toBe('收藏产品 b')

      // 再次长按解锁，恢复自动播放
      await stage.trigger('touchstart', { touches: [{ clientX: 200, clientY: 200 }] })
      await vi.advanceTimersByTimeAsync(520)
      expect(wrapper.find('.fav-cf__locked').exists()).toBe(false)
      await stage.trigger('touchend', { changedTouches: [{ clientX: 200, clientY: 200 }] })
      await vi.advanceTimersByTimeAsync(3600)
      expect(activeLabel(wrapper)).toBe('收藏产品 c')
    } finally {
      vi.useRealTimers()
    }
  })

  it('长按过程中移动超过阈值按横滑处理，不进入锁定', async () => {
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
      const stage = wrapper.find('.fav-cf__stage')

      await stage.trigger('touchstart', { touches: [{ clientX: 300, clientY: 200 }] })
      await stage.trigger('touchmove', { touches: [{ clientX: 240, clientY: 200 }] })
      await vi.advanceTimersByTimeAsync(700)
      expect(wrapper.find('.fav-cf__locked').exists()).toBe(false)

      await stage.trigger('touchend', { changedTouches: [{ clientX: 240, clientY: 200 }] })
      expect(activeLabel(wrapper)).toBe('收藏产品 c')
      expect(wrapper.find('.fav-cf__locked').exists()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('锁定状态下仍可手动横滑切卡', async () => {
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
      const stage = wrapper.find('.fav-cf__stage')

      await stage.trigger('touchstart', { touches: [{ clientX: 200, clientY: 200 }] })
      await vi.advanceTimersByTimeAsync(520)
      await stage.trigger('touchend', { changedTouches: [{ clientX: 200, clientY: 200 }] })
      expect(wrapper.find('.fav-cf__locked').exists()).toBe(true)

      await stage.trigger('touchstart', { touches: [{ clientX: 300, clientY: 200 }] })
      await stage.trigger('touchmove', { touches: [{ clientX: 220, clientY: 200 }] })
      await stage.trigger('touchend', { changedTouches: [{ clientX: 220, clientY: 200 }] })
      await vi.advanceTimersByTimeAsync(400)

      expect(activeLabel(wrapper)).toBe('收藏产品 c')
      expect(wrapper.find('.fav-cf__locked').exists()).toBe(true)
      // 锁定后横向滑动仍不应恢复自动播放
      await vi.advanceTimersByTimeAsync(4200)
      expect(activeLabel(wrapper)).toBe('收藏产品 c')
    } finally {
      vi.useRealTimers()
    }
  })

  it('刷新后只剩 1 件收藏时清除锁定状态', async () => {
    vi.useFakeTimers()
    try {
      login()
      mockGet.mockResolvedValue({
        code: 0,
        message: 'ok',
        data: [cartItem('a'), cartItem('b')],
      })
      const wrapper = mountCoverflow()
      await vi.advanceTimersByTimeAsync(0)
      const stage = wrapper.find('.fav-cf__stage')

      await stage.trigger('touchstart', { touches: [{ clientX: 200, clientY: 200 }] })
      await vi.advanceTimersByTimeAsync(520)
      await stage.trigger('touchend', { changedTouches: [{ clientX: 200, clientY: 200 }] })
      expect(wrapper.find('.fav-cf__locked').exists()).toBe(true)

      mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [cartItem('a')] })
      await (wrapper.vm as unknown as { load: () => Promise<boolean> }).load()
      await vi.advanceTimersByTimeAsync(0)
      expect(wrapper.find('.fav-cf__locked').exists()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('只有 1 件收藏时只显示一张卡，不重复、不自动播放', async () => {
    vi.useFakeTimers()
    try {
      login()
      mockGet.mockResolvedValue({ code: 0, message: 'ok', data: [cartItem('a')] })
      const wrapper = mountCoverflow()
      await vi.advanceTimersByTimeAsync(0)

      expect(visibleLabels(wrapper)).toEqual(['收藏产品 a'])
      await vi.advanceTimersByTimeAsync(8000)
      expect(activeLabel(wrapper)).toBe('收藏产品 a')

      // 单张收藏时长按不产生锁定态，也不会报错
      const stage = wrapper.find('.fav-cf__stage')
      await stage.trigger('touchstart', { touches: [{ clientX: 200, clientY: 200 }] })
      await vi.advanceTimersByTimeAsync(520)
      expect(wrapper.find('.fav-cf__locked').exists()).toBe(false)
      await stage.trigger('touchend', { changedTouches: [{ clientX: 200, clientY: 200 }] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('只有 2 件收藏时邻卡不重复出现，自动播放正常交替', async () => {
    vi.useFakeTimers()
    try {
      login()
      mockGet.mockResolvedValue({
        code: 0,
        message: 'ok',
        data: [cartItem('a'), cartItem('b')],
      })
      const wrapper = mountCoverflow()
      await vi.advanceTimersByTimeAsync(0)

      expect(visibleLabels(wrapper)).toEqual(['收藏产品 b'])
      await vi.advanceTimersByTimeAsync(3600)
      expect(activeLabel(wrapper)).toBe('收藏产品 a')
      await vi.advanceTimersByTimeAsync(3600)
      expect(activeLabel(wrapper)).toBe('收藏产品 b')
    } finally {
      vi.useRealTimers()
    }
  })
})
