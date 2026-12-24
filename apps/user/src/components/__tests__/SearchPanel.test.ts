/**
 * 聚焦搜索面板：历史搜索 / 我的收藏 / 实时搜索结果 / 收起 的交互契约
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import SearchPanel from '../SearchPanel.vue'
import { get } from '@promo/shared/utils/request'

enableAutoUnmount(afterEach)

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
}))

const mockGet = vi.mocked(get)

/** 防抖窗口略大于面板内 250ms 的搜索防抖 */
const waitDebounce = () => new Promise(resolve => setTimeout(resolve, 320))

const PRODUCTS = [
  { id: 'p1', title: '珍珠项链', category: 'v-jewelry', categoryNameSnapshot: '珠宝', coverImage: 'cover-1.jpg', price: 88 },
  { id: 'p2', title: '珍珠耳钉', category: 'v-jewelry', categoryNameSnapshot: '珠宝', coverImage: '', price: 66 },
]

const mountPanel = (props: Record<string, unknown> = {}) =>
  mount(SearchPanel, {
    props: { show: true, ...props },
    global: { stubs: { 'van-icon': true } },
    // 自动聚焦需要真实 DOM 挂载
    attachTo: document.body,
  })

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  mockGet.mockImplementation((url: string) => {
    if (url === '/products') {
      return Promise.resolve({ code: 0, message: 'ok', data: { list: PRODUCTS, total: PRODUCTS.length } })
    }
    if (url === '/cart') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: [
          {
            id: 'cart_1',
            userId: 'u1',
            productId: 'p1',
            productName: '珍珠项链',
            productPrice: 88,
            coverImage: 'cover-1.jpg',
            addedAt: '2026-01-01 00:00:00',
            productStatus: 'published',
          },
        ],
      })
    }
    return Promise.reject(new Error(`unexpected url ${url}`))
  })
})

describe('历史搜索', () => {
  it('默认展示最近 5 条关键词，点击直接发起搜索', async () => {
    localStorage.setItem(
      'user_hall_search_history',
      JSON.stringify(['项链', '耳钉', '戒指', '手链', '吊坠', '胸针'])
    )

    const wrapper = mountPanel()
    await flushPromises()

    const rows = wrapper.findAll('.history-row')
    expect(rows).toHaveLength(5)
    expect(rows[0].text()).toBe('项链')

    await rows[0].trigger('click')
    await flushPromises()

    expect(mockGet).toHaveBeenCalledWith('/products', expect.objectContaining({ keyword: '项链' }))
    // 点击历史关键词后，面板下方切换为该关键词的搜索结果
    const results = wrapper.findAll('.result-row')
    expect(results).toHaveLength(2)
    expect(results[0].text()).toContain('珍珠项链')
  })

  it('没有历史记录时给出空态提示', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.find('.panel-empty').text()).toContain('暂无搜索历史')
  })
})

describe('实时搜索', () => {
  it('输入关键词防抖后展示匹配产品，点击结果抛出选中事件', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.find('.hall-search__input').setValue('珍珠')
    expect(mockGet.mock.calls.filter(([url]) => url === '/products')).toHaveLength(0)

    await waitDebounce()
    await flushPromises()

    expect(mockGet).toHaveBeenCalledWith(
      '/products',
      expect.objectContaining({ keyword: '珍珠', page: 1 })
    )
    const results = wrapper.findAll('.result-row')
    expect(results).toHaveLength(2)
    expect(results[1].text()).toContain('珍珠耳钉')

    await results[0].trigger('click')
    expect(wrapper.emitted('select-product')?.[0]).toEqual([{ id: 'p1' }])
  })

  it('访客价格被服务端脱敏时展示「登录后查看」', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url !== '/products') return Promise.reject(new Error(`unexpected url ${url}`))
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { list: [{ id: 'p1', title: '珍珠项链', price: null, priceMasked: true }], total: 1 },
      })
    })

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.find('.hall-search__input').setValue('珍珠')
    await waitDebounce()
    await flushPromises()

    expect(wrapper.find('.result-row').text()).toContain('登录后查看')
    expect(wrapper.find('.result-row').text()).not.toContain('¥')
  })

  it('手动隐藏价格时不展示价格', async () => {
    const wrapper = mountPanel({ maskPrice: true })
    await flushPromises()

    await wrapper.find('.hall-search__input').setValue('珍珠')
    await waitDebounce()
    await flushPromises()

    expect(wrapper.findAll('.result-row')[0].text()).not.toContain('¥')
  })
})

describe('我的收藏', () => {
  it('登录后点击收藏按钮加载 /cart 并展示收藏项', async () => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.findAll('.quick-btn')[1].trigger('click')
    await flushPromises()

    expect(mockGet).toHaveBeenCalledWith('/cart', { userId: 'u1' })
    const rows = wrapper.findAll('.result-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('珍珠项链')

    await rows[0].trigger('click')
    expect(wrapper.emitted('select-product')?.[0]).toEqual([{ id: 'p1' }])
  })

  it('访客点击收藏给出登录引导', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.findAll('.quick-btn')[1].trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('登录后可查看收藏')
    await wrapper.find('.panel-link').trigger('click')
    expect(wrapper.emitted('login-required')).toHaveLength(1)
  })
})

describe('收起与快捷交单', () => {
  it('点击遮罩收起面板', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.find('.hall-search__mask').trigger('click')
    expect(wrapper.emitted('update:show')?.[0]).toEqual([false])
  })

  it('键盘搜索键提交后收起面板并记录关键词', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.find('.hall-search__input').setValue('护肤')
    await wrapper.find('.hall-search__field').trigger('submit')

    expect(wrapper.emitted('update:show')?.[0]).toEqual([false])
    expect(JSON.parse(localStorage.getItem('user_hall_search_history') || '[]')).toEqual(['护肤'])
  })

  it('快捷交单只抛出事件，由大厅页处理跳转', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.findAll('.quick-btn')[2].trigger('click')
    expect(wrapper.emitted('submit-order')).toHaveLength(1)
  })
})

/**
 * iOS 软键盘遮挡：visualViewport 实测可视区，根节点让位 + 面板高度压到可视区内
 */
describe('iOS 软键盘适配', () => {
  const originalViewport = window.visualViewport

  interface FakeViewport {
    height: number
    offsetTop: number
    addEventListener: ReturnType<typeof vi.fn>
    removeEventListener: ReturnType<typeof vi.fn>
  }

  const installViewport = (height: number, offsetTop = 0): FakeViewport => {
    const viewport: FakeViewport = {
      height,
      offsetTop,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      writable: true,
      value: viewport,
    })
    return viewport
  }

  const handlerOf = (viewport: FakeViewport, type: string) => {
    const call = viewport.addEventListener.mock.calls.find(([name]) => name === type)
    return call?.[1] as (() => void) | undefined
  }

  /** 固定定位的根节点在布局视口里的位置 */
  const stubRootRect = (
    wrapper: ReturnType<typeof mountPanel>,
    rect: { top: number; bottom: number; height: number }
  ) => {
    // 组件根是 <Transition>，测试环境里被 stub 成 transition-stub，这里取真正的面板根节点
    const root = wrapper.find('.hall-search').element as HTMLElement
    root.getBoundingClientRect = () => ({
      top: rect.top,
      bottom: rect.bottom,
      height: rect.height,
      left: 0,
      right: 390,
      width: 390,
      x: 0,
      y: rect.top,
      toJSON: () => ({}),
    }) as DOMRect
    return root
  }

  const panelOf = (wrapper: ReturnType<typeof mountPanel>) =>
    wrapper.find('.hall-search__panel').element as HTMLElement

  afterEach(() => {
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      writable: true,
      value: originalViewport,
    })
    vi.useRealTimers()
  })

  it('面板卸载时移除 resize / scroll 监听，避免泄漏', async () => {
    const Host = defineComponent({
      components: { SearchPanel },
      props: { visible: { type: Boolean, default: true } },
      template: '<SearchPanel v-if="visible" :show="true" />',
    })

    const viewport = installViewport(420)
    const wrapper = mount(Host, {
      global: { stubs: { 'van-icon': true } },
      attachTo: document.body,
    })
    await flushPromises()

    expect(viewport.addEventListener).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(viewport.addEventListener).toHaveBeenCalledWith('scroll', expect.any(Function))

    await wrapper.setProps({ visible: false })

    expect(viewport.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(viewport.removeEventListener).toHaveBeenCalledWith('scroll', expect.any(Function))
  })

  it('键盘弹起时让出遮挡高度，并把面板高度压到可视区内', async () => {
    const viewport = installViewport(302)
    const wrapper = mountPanel()
    await flushPromises()

    const root = stubRootRect(wrapper, { top: 0, bottom: 664, height: 664 })
    handlerOf(viewport, 'resize')?.()

    // 布局视口 664，可视区底部 302 → 键盘遮挡 362
    expect(root.style.paddingTop).toBe('0px')
    expect(root.style.paddingBottom).toBe('362px')
    // 面板原本 66% 屏高（438）> 可视区 302，必须压到 302，否则搜索框会被顶出屏幕
    expect(panelOf(wrapper).style.height).toBe('302px')

    // 键盘收起：可视区恢复，内联样式归零
    viewport.height = 664
    handlerOf(viewport, 'scroll')?.()
    expect(root.style.paddingBottom).toBe('0px')
    expect(panelOf(wrapper).style.height).toBe('')
  })

  it('可视区被滚走时顶部同步让位，面板仍完整落在可视区内', async () => {
    const viewport = installViewport(302, 120)
    const wrapper = mountPanel()
    await flushPromises()

    const root = stubRootRect(wrapper, { top: 0, bottom: 664, height: 664 })
    handlerOf(viewport, 'resize')?.()

    // 可视区 [120, 422]：顶部让出 120，底部让出 664 - 422 = 242
    expect(root.style.paddingTop).toBe('120px')
    expect(root.style.paddingBottom).toBe('242px')
    // 可视高度 302 < 面板默认 438，面板压到 302
    expect(panelOf(wrapper).style.height).toBe('302px')
  })

  it('键盘未遮挡布局视口时保持原来的半屏形态', async () => {
    const viewport = installViewport(664)
    const wrapper = mountPanel()
    await flushPromises()

    const root = stubRootRect(wrapper, { top: 0, bottom: 664, height: 664 })
    handlerOf(viewport, 'resize')?.()

    expect(root.style.paddingTop).toBe('0px')
    expect(root.style.paddingBottom).toBe('0px')
    expect(panelOf(wrapper).style.height).toBe('')
  })

  it('输入框失焦后重置根节点 padding 与面板高度', async () => {
    const viewport = installViewport(302)
    const wrapper = mountPanel()
    await flushPromises()

    const root = stubRootRect(wrapper, { top: 0, bottom: 664, height: 664 })
    handlerOf(viewport, 'resize')?.()
    expect(root.style.paddingBottom).toBe('362px')

    await wrapper.find('.hall-search__input').trigger('blur')

    expect(root.style.paddingTop).toBe('0px')
    expect(root.style.paddingBottom).toBe('0px')
    expect(panelOf(wrapper).style.height).toBe('')
  })

  it('输入框被顶出可视区时，聚焦 300ms 后滚动兜底', async () => {
    installViewport(302)
    vi.useFakeTimers()
    const wrapper = mountPanel()
    // 假定时器下不能用 flushPromises（内部依赖 setTimeout）
    await vi.advanceTimersByTimeAsync(0)

    const input = wrapper.find('.hall-search__input').element as HTMLInputElement
    const scrollSpy = vi.fn()
    input.scrollIntoView = scrollSpy
    input.getBoundingClientRect = () => ({ top: 400, bottom: 440 }) as DOMRect

    await wrapper.find('.hall-search__input').trigger('focus')
    expect(scrollSpy).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(300)
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' })
  })

  it('输入框已在可视区内时不做多余滚动', async () => {
    installViewport(302)
    vi.useFakeTimers()
    const wrapper = mountPanel()
    await vi.advanceTimersByTimeAsync(0)

    const input = wrapper.find('.hall-search__input').element as HTMLInputElement
    const scrollSpy = vi.fn()
    input.scrollIntoView = scrollSpy
    input.getBoundingClientRect = () => ({ top: 20, bottom: 60 }) as DOMRect

    await wrapper.find('.hall-search__input').trigger('focus')
    await vi.advanceTimersByTimeAsync(300)

    expect(scrollSpy).not.toHaveBeenCalled()
  })
})
