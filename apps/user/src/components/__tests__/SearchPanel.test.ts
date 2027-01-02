/**
 * 聚焦搜索面板：历史搜索 / 实时搜索结果 / 收起 的交互契约
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import SearchPanel from '../SearchPanel.vue'
import { del, get, post } from '@promo/shared/utils/request'
import { showToast } from 'vant'

enableAutoUnmount(afterEach)

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
}))

const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)
const mockDel = vi.mocked(del)
const mockToast = vi.mocked(showToast)

/** 防抖窗口略大于面板内 250ms 的搜索防抖 */
const waitDebounce = () => new Promise(resolve => setTimeout(resolve, 320))

const PRODUCTS = [
  { id: 'p1', title: '珍珠项链', category: 'v-jewelry', categoryNameSnapshot: '珠宝', coverImage: 'cover-1.jpg', price: 88, status: 'published', managerId: 'm1' },
  { id: 'p2', title: '珍珠耳钉', category: 'v-jewelry', categoryNameSnapshot: '珠宝', coverImage: '', price: 66, status: 'published', managerId: 'm1' },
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
  mockPost.mockResolvedValue({ code: 0, message: 'ok', data: { id: 'cart_new' } })
  mockDel.mockResolvedValue({ code: 0, message: 'ok', data: null })
  mockGet.mockImplementation((url: string) => {
    if (url === '/products') {
      return Promise.resolve({ code: 0, message: 'ok', data: { list: PRODUCTS, total: PRODUCTS.length } })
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
    // 载荷带上面板里的产品数据与卡片矩形：大厅据此原位翻卡
    expect(wrapper.emitted('select-product')?.[0]).toEqual([
      expect.objectContaining({
        id: 'p1',
        product: expect.objectContaining({ id: 'p1', title: '珍珠项链' }),
      }),
    ])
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

describe('快捷按钮', () => {
  it('搜索框右侧只保留历史搜索一个按钮', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    const quickButtons = wrapper.findAll('.quick-btn')
    expect(quickButtons).toHaveLength(1)
    expect(quickButtons[0].attributes('aria-label')).toBe('历史搜索')
    // 收藏与交单入口已下线，面板里不再有对应内容
    expect(wrapper.text()).not.toContain('我的收藏')
    expect(wrapper.text()).not.toContain('登录后可查看收藏')
  })

  it('输入关键词后点历史按钮：清空关键词并回到最近搜索', async () => {
    localStorage.setItem('user_hall_search_history', JSON.stringify(['项链']))
    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.find('.hall-search__input').setValue('珍珠')
    await waitDebounce()
    await flushPromises()
    expect(wrapper.findAll('.result-row').length).toBeGreaterThan(0)

    await wrapper.find('.quick-btn').trigger('click')
    await flushPromises()

    expect((wrapper.find('.hall-search__input').element as HTMLInputElement).value).toBe('')
    expect(wrapper.find('.history-row').text()).toContain('项链')
    expect(wrapper.findAll('.result-row')).toHaveLength(0)
  })
})

describe('收起面板', () => {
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
})

/**
 * 结果行快捷操作：收藏 / 排单复用现有接口与状态判定
 * - 已收藏打实心星，已排单显示队列序号（与大厅排单区同一套 ①②③）
 * - 已下架产品不可加入排单，收藏沿用现有口径
 */
describe('结果行快捷操作', () => {
  const loginAsUser = () => {
    localStorage.setItem('user_token', 't')
    localStorage.setItem('user_info', JSON.stringify({ id: 'u1' }))
  }

  const mockActionUrls = (options: {
    products?: unknown[]
    cart?: unknown[]
    queue?: unknown[]
  } = {}) => {
    const products = options.products ?? PRODUCTS
    const cart = options.cart ?? []
    const queue = options.queue ?? []
    mockGet.mockImplementation((url: string) => {
      if (url === '/products') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: products, total: products.length } })
      }
      if (url === '/cart') {
        return Promise.resolve({ code: 0, message: 'ok', data: cart })
      }
      if (url === '/queue') {
        return Promise.resolve({ code: 0, message: 'ok', data: queue })
      }
      return Promise.reject(new Error(`unexpected url ${url}`))
    })
  }

  const search = async (wrapper: ReturnType<typeof mountPanel>) => {
    await wrapper.find('.hall-search__input').setValue('珍珠')
    await waitDebounce()
    await flushPromises()
  }

  it('访客不渲染快捷操作（与大厅卡片一致）', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    await search(wrapper)

    expect(wrapper.findAll('.result-row')).toHaveLength(2)
    expect(wrapper.find('.result-actions').exists()).toBe(false)
  })

  it('登录用户打开面板即同步收藏与排单状态，已排单显示队列序号', async () => {
    loginAsUser()
    mockActionUrls({ cart: [{ id: 'c1', productId: 'p1' }], queue: [{ productId: 'p2' }] })

    const wrapper = mountPanel()
    await flushPromises()
    await search(wrapper)

    // 状态来自现有接口：收藏 GET /cart、排单 GET /queue
    expect(mockGet).toHaveBeenCalledWith('/cart', expect.objectContaining({ userId: 'u1' }))
    expect(mockGet).toHaveBeenCalledWith('/queue')

    const rows = wrapper.findAll('.result-row')
    // 已收藏：实心星 + 「取消收藏」语义
    expect(rows[0].find('.result-fav-btn').classes()).toContain('active')
    expect(rows[0].find('.result-fav-btn').attributes('aria-label')).toBe('取消收藏')
    expect(rows[0].find('.result-queue-btn').text()).toBe('排单')
    // 未收藏
    expect(rows[1].find('.result-fav-btn').attributes('aria-label')).toBe('收藏')
    // 已排单：与大厅排单区同一套 ①②③ 编号
    expect(rows[1].find('.result-queue-btn').text()).toBe('①')
    expect(rows[1].find('.result-queue-btn').attributes('aria-label')).toBe('已在排单第 1 位')
  })

  it('点收藏直接收藏，再点一次取消收藏，且不触发行级翻卡', async () => {
    loginAsUser()
    mockActionUrls()

    const wrapper = mountPanel()
    await flushPromises()
    await search(wrapper)

    await wrapper.findAll('.result-row')[0].find('.result-fav-btn').trigger('click')
    await flushPromises()

    expect(mockPost).toHaveBeenCalledWith(
      '/cart',
      expect.objectContaining({ userId: 'u1', productId: 'p1', managerId: 'm1' })
    )
    expect(mockToast).toHaveBeenCalledWith('已收藏')
    expect(wrapper.findAll('.result-row')[0].find('.result-fav-btn').classes()).toContain('active')

    await wrapper.findAll('.result-row')[0].find('.result-fav-btn').trigger('click')
    await flushPromises()

    expect(mockDel).toHaveBeenCalledWith('/cart/cart_new')
    expect(mockToast).toHaveBeenCalledWith('已取消收藏')
    expect(wrapper.findAll('.result-row')[0].find('.result-fav-btn').classes()).not.toContain('active')

    // 行内按钮的点击不冒泡成翻卡
    expect(wrapper.emitted('select-product')).toBeUndefined()
  })

  it('点排单加入队列，序号回填并通知大厅重载排单区', async () => {
    loginAsUser()
    let queueItems: Array<{ productId: string }> = []
    mockGet.mockImplementation((url: string) => {
      if (url === '/products') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: PRODUCTS, total: PRODUCTS.length } })
      }
      if (url === '/cart') {
        return Promise.resolve({ code: 0, message: 'ok', data: [] })
      }
      if (url === '/queue') {
        return Promise.resolve({ code: 0, message: 'ok', data: queueItems })
      }
      return Promise.reject(new Error(`unexpected url ${url}`))
    })
    mockPost.mockImplementation(() => {
      queueItems = [{ productId: 'p1' }]
      return Promise.resolve({ code: 0, message: 'ok', data: { id: 'q1', sortOrder: 0 } })
    })

    const wrapper = mountPanel()
    await flushPromises()
    await search(wrapper)

    await wrapper.findAll('.result-row')[0].find('.result-queue-btn').trigger('click')
    await flushPromises()

    expect(mockPost).toHaveBeenCalledWith('/queue', { productId: 'p1' })
    expect(mockToast).toHaveBeenCalledWith('已加入排单')
    expect(wrapper.findAll('.result-row')[0].find('.result-queue-btn').text()).toBe('①')
    // 面板不自己改大厅状态，只通知大厅按既有范式重载队列
    expect(wrapper.emitted('queue-change')).toHaveLength(1)
    expect(wrapper.emitted('select-product')).toBeUndefined()
  })

  it('已在排单中的产品再次点击只提示位次，不重复请求', async () => {
    loginAsUser()
    mockActionUrls({ queue: [{ productId: 'p1' }] })

    const wrapper = mountPanel()
    await flushPromises()
    await search(wrapper)

    await wrapper.findAll('.result-row')[0].find('.result-queue-btn').trigger('click')
    await flushPromises()

    expect(mockToast).toHaveBeenCalledWith('已在排单第 1 位')
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('已下架产品不可加入排单，收藏沿用现有口径', async () => {
    loginAsUser()
    mockActionUrls({ products: [{ ...PRODUCTS[0], status: 'archived' }] })

    const wrapper = mountPanel()
    await flushPromises()
    await search(wrapper)

    const row = wrapper.findAll('.result-row')[0]
    const queueBtn = row.find('.result-queue-btn')
    expect(queueBtn.attributes('disabled')).toBeDefined()
    expect(queueBtn.attributes('aria-label')).toBe('已下架，不可排单')
    // 收藏按钮不受下架影响：仍交给服务端按现有口径判定
    expect(row.find('.result-fav-btn').attributes('disabled')).toBeUndefined()

    await queueBtn.trigger('click')
    await flushPromises()
    expect(mockPost).not.toHaveBeenCalled()
  })
})

/**
 * iOS 软键盘遮挡：只用 visualViewport 自身（同一坐标系）把根节点锚到可视区，
 * 面板高度按可视区高度的比例收敛，底边贴键盘上沿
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

  // 组件根是 <Transition>，测试环境里被 stub 成 transition-stub，这里取真正的面板根节点
  const rootOf = (wrapper: ReturnType<typeof mountPanel>) =>
    wrapper.find('.hall-search').element as HTMLElement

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

  it('键盘弹起时根节点锚到可视区，面板高度按可视区比例收敛', async () => {
    // 打开面板时可视区 = 布局视口（键盘未弹起），随后键盘把可视区压到 302
    const viewport = installViewport(664)
    const wrapper = mountPanel()
    await flushPromises()

    viewport.height = 302
    handlerOf(viewport, 'resize')?.()

    const root = rootOf(wrapper)
    // 根节点（fixed）锚到可视视口在布局视口里的矩形：顶部 0、高度 302
    expect(root.style.top).toBe('0px')
    expect(root.style.bottom).toBe('auto')
    expect(root.style.height).toBe('302px')
    // 面板取可视区 66%：搜索框留在屏幕内，底边贴键盘上沿
    expect(panelOf(wrapper).style.height).toBe('199px')

    // 键盘收起：可视区恢复，内联样式清掉回到 66dvh
    viewport.height = 664
    handlerOf(viewport, 'scroll')?.()
    expect(root.style.top).toBe('')
    expect(root.style.height).toBe('')
    expect(panelOf(wrapper).style.height).toBe('')
  })

  it('可视区被 iOS 上移时根节点跟着下移，仍贴在键盘上沿', async () => {
    // 键盘弹起时 iOS 会把可视视口在布局视口里上移（offsetTop > 0），
    // 旧实现用 getBoundingClientRect（可视视口坐标）减 offsetTop + height 会得到负数
    const viewport = installViewport(664)
    const wrapper = mountPanel()
    await flushPromises()

    viewport.height = 302
    viewport.offsetTop = 190
    handlerOf(viewport, 'resize')?.()

    const root = rootOf(wrapper)
    expect(root.style.top).toBe('190px')
    expect(root.style.height).toBe('302px')
    expect(panelOf(wrapper).style.height).toBe('199px')
  })

  it('键盘未压缩可视区时保持原来的半屏形态', async () => {
    const viewport = installViewport(664)
    const wrapper = mountPanel()
    await flushPromises()

    handlerOf(viewport, 'resize')?.()

    const root = rootOf(wrapper)
    expect(root.style.top).toBe('')
    expect(root.style.height).toBe('')
    expect(panelOf(wrapper).style.height).toBe('')
  })

  it('键盘动画期间多次 resize 后按最终可视区收敛', async () => {
    const viewport = installViewport(664)
    vi.useFakeTimers()
    const wrapper = mountPanel()
    // 假定时器下不能用 flushPromises（内部依赖 setTimeout）
    await vi.advanceTimersByTimeAsync(0)

    const root = rootOf(wrapper)
    // 上滑动画的中间态：逐帧跟随，不残留旧值
    viewport.height = 520
    handlerOf(viewport, 'resize')?.()
    expect(root.style.height).toBe('520px')
    expect(panelOf(wrapper).style.height).toBe('343px')

    viewport.height = 302
    handlerOf(viewport, 'resize')?.()
    expect(root.style.height).toBe('302px')
    expect(panelOf(wrapper).style.height).toBe('199px')

    // 动画结束但没再派发 resize：聚焦后的补同步把状态收敛到最终可视区
    viewport.height = 290
    await vi.advanceTimersByTimeAsync(620)
    expect(root.style.height).toBe('290px')
    expect(panelOf(wrapper).style.height).toBe('191px')
  })

  it('输入框失焦后清掉根节点内联样式与面板高度', async () => {
    const viewport = installViewport(664)
    const wrapper = mountPanel()
    await flushPromises()

    viewport.height = 302
    handlerOf(viewport, 'resize')?.()
    expect(rootOf(wrapper).style.height).toBe('302px')

    await wrapper.find('.hall-search__input').trigger('blur')

    const root = rootOf(wrapper)
    expect(root.style.top).toBe('')
    expect(root.style.bottom).toBe('')
    expect(root.style.height).toBe('')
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

/**
 * 模态焦点管理：面板声明 role="dialog" + aria-modal，Tab 必须被圈在面板内，
 * 关闭后焦点要回到触发入口（键盘 / 读屏用户不会掉回页面顶部）
 */
describe('焦点圈定与关闭后焦点恢复', () => {
  type PanelWrapper = ReturnType<typeof mountPanel>

  const rootOf = (wrapper: PanelWrapper) => wrapper.find('.hall-search')

  const activeElement = () => document.activeElement as HTMLElement | null

  it('在最后一个可聚焦元素上按 Tab 回到面板首个元素', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    const input = wrapper.find('.hall-search__input').element as HTMLInputElement
    const quickBtn = wrapper.find('.quick-btn').element as HTMLButtonElement

    quickBtn.focus()
    expect(activeElement()).toBe(quickBtn)

    await rootOf(wrapper).trigger('keydown', { key: 'Tab' })

    expect(activeElement()).toBe(input)
  })

  it('在首个元素上按 Shift+Tab 回到面板最后一个可聚焦元素', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    const input = wrapper.find('.hall-search__input').element as HTMLInputElement
    const quickBtn = wrapper.find('.quick-btn').element as HTMLButtonElement

    input.focus()
    await rootOf(wrapper).trigger('keydown', { key: 'Tab', shiftKey: true })

    expect(activeElement()).toBe(quickBtn)
  })

  it('焦点落在面板外时 Tab 把焦点送回面板内', async () => {
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()

    const wrapper = mountPanel()
    await flushPromises()

    const input = wrapper.find('.hall-search__input').element as HTMLInputElement
    const quickBtn = wrapper.find('.quick-btn').element as HTMLButtonElement

    outside.focus()
    await rootOf(wrapper).trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(activeElement()).toBe(quickBtn)

    outside.focus()
    await rootOf(wrapper).trigger('keydown', { key: 'Tab' })
    expect(activeElement()).toBe(input)

    outside.remove()
  })

  it('关闭面板后焦点回到触发按钮', async () => {
    // 真实浏览器里触发按钮（底栏搜索键 / 大厅顶部入口）会先拿到焦点，再打开面板
    const trigger = document.createElement('button')
    trigger.className = 'open-search'
    document.body.appendChild(trigger)
    trigger.focus()

    const wrapper = mountPanel()
    await flushPromises()

    // 面板打开后焦点移进搜索框
    expect(activeElement()).toBe(wrapper.find('.hall-search__input').element)

    await wrapper.setProps({ show: false })
    await flushPromises()

    expect(wrapper.find('.hall-search').exists()).toBe(false)
    expect(activeElement()).toBe(trigger)
    trigger.remove()
  })
})
