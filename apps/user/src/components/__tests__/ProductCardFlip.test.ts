/**
 * 翻卡组件：正面是大厅同一张卡片，背面是全屏的产品详情；
 * 返回只把请求抛给父级（历史记录由大厅处理），动画期间不误触背面
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { ProductCardProduct } from '../ProductCard.vue'
import ProductCardFlip from '../ProductCardFlip.vue'

enableAutoUnmount(afterEach)

// 正面渲染的是真实 ProductCard：它按路由重新求值收藏按钮可见性
vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/home' }),
}))

// 背面复用详情页：这里只关心「挂没挂上详情、它的关闭事件有没有接出来」
vi.mock('../../views/ProductDetailView.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    // 与真实 ES 模块对齐：defineAsyncComponent 据此取 default 作为组件
    __esModule: true,
    default: defineComponent({
      name: 'ProductDetailView',
      props: {
        productId: { type: String, default: '' },
        embedded: { type: Boolean, default: false },
      },
      emits: ['close'],
      setup(props, { emit }) {
        return () =>
          h('div', { class: 'detail-stub', 'data-product-id': props.productId }, [
            h('button', {
              class: 'detail-close',
              onClick: () => emit('close'),
            }),
          ])
      },
    }),
  }
})

const product: ProductCardProduct = {
  id: 'p1',
  title: '产品1',
  price: 10,
  coverImage: '',
  cover: '',
  description: '',
  category: 'test',
  status: 'published',
  createdAt: '2026-01-01 00:00:00',
}

const originalMatchMedia = window.matchMedia

/** 模拟系统动效偏好：true 表示开启「减少动态效果」 */
const mockReducedMotion = (reduce: boolean) => {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: reduce && query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia
}

// 组件通过 Teleport 挂到 body：就地挂载后直接查 body 下的节点
const mountFlip = (props: Record<string, unknown> = {}) =>
  mount(ProductCardFlip, {
    props: { product, ...props },
    attachTo: document.body,
  })

const query = (selector: string): HTMLElement | null =>
  document.body.querySelector<HTMLElement>(selector)

/** 等异步详情组件解析完成（Suspense 需要若干个微任务） */
const settle = async () => {
  await flushPromises()
  await nextTick()
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  mockReducedMotion(false)
})

afterEach(() => {
  window.matchMedia = originalMatchMedia
  document.body.innerHTML = ''
})

describe('正反面结构', () => {
  it('正面渲染大厅同一张卡片，背面挂载详情组件并传入产品 id', async () => {
    mountFlip()
    await settle()

    const front = query('.card-flip__face--front')
    expect(front?.querySelector('.product-card')).not.toBeNull()
    expect(front?.textContent).toContain('产品1')
    expect(query('.detail-stub')?.dataset.productId).toBe('p1')
  })
})

describe('返回翻回正面', () => {
  it('背面详情触发关闭时，只向父级抛一次关闭请求', async () => {
    const wrapper = mountFlip()
    await settle()

    const closeButton = query('.detail-close')
    expect(closeButton).not.toBeNull()
    closeButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    closeButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    expect(wrapper.emitted('close')).toHaveLength(1)
    // 父级还没确认关闭：不自行收起，避免与历史记录处理抢时序
    expect(wrapper.emitted('closed')).toBeUndefined()
  })

  it('收到父级的 closing 后播完收起动画再通知卸载', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountFlip()
      await settle()

      await wrapper.setProps({ closing: true })
      expect(wrapper.emitted('closed')).toBeUndefined()

      vi.advanceTimersByTime(600)
      expect(wrapper.emitted('closed')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('系统开启「减少动态效果」时不做动画，直接收起并通知卸载', async () => {
    mockReducedMotion(true)
    const wrapper = mountFlip()
    await settle()

    await wrapper.setProps({ closing: true })

    expect(wrapper.emitted('closed')).toHaveLength(1)
  })
})
