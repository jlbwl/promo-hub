/**
 * useCategoryAnchor 单元测试：锚点定位（减去吸顶高度）、回顶部、滚动反向高亮与空分类兜底
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h, nextTick, ref, type Ref } from 'vue'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { useCategoryAnchor, ALL_CATEGORY_KEY } from '../useCategoryAnchor'

enableAutoUnmount(afterEach)

/** 吸顶头部高度（px） */
const HEADER_HEIGHT = 100

interface SectionSpec {
  key: string
  /** 分组在文档中的绝对位置（px） */
  top: number
}

interface DomFixture {
  scroller: HTMLElement
  scrollTo: ReturnType<typeof vi.fn>
  setScrollTop: (value: number) => void
}

let fixture: DomFixture
let rootRef: Ref<HTMLElement | null>
let headerRef: Ref<HTMLElement | null>
let api: ReturnType<typeof useCategoryAnchor>

/**
 * 构造「滚动容器 > 页面根 > 吸顶头部 + 分组」的 DOM，并按滚动距离返回分组视口坐标
 */
function buildDom(sections: SectionSpec[], options: { scrollHeight?: number; clientHeight?: number } = {}) {
  const scroller = document.createElement('div')
  scroller.style.overflowY = 'auto'
  // 容器自身占满视口顶部，便于按「文档坐标 - 滚动距离」换算分组位置
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect

  let scrollTop = 0
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => { scrollTop = value },
  })
  Object.defineProperty(scroller, 'scrollHeight', {
    configurable: true,
    get: () => options.scrollHeight ?? 0,
  })
  Object.defineProperty(scroller, 'clientHeight', {
    configurable: true,
    get: () => options.clientHeight ?? 0,
  })
  const scrollTo = vi.fn()
  Object.defineProperty(scroller, 'scrollTo', { configurable: true, writable: true, value: scrollTo })

  const root = document.createElement('div')
  const header = document.createElement('header')
  Object.defineProperty(header, 'offsetHeight', { configurable: true, get: () => HEADER_HEIGHT })
  root.appendChild(header)

  sections.forEach(({ key, top }) => {
    const section = document.createElement('section')
    section.setAttribute('data-category', key)
    section.id = `category-${key}`
    section.getBoundingClientRect = () =>
      ({ top: top - scrollTop, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    root.appendChild(section)
  })

  scroller.appendChild(root)
  document.body.appendChild(scroller)

  rootRef = ref<HTMLElement | null>(root)
  headerRef = ref<HTMLElement | null>(header)
  fixture = {
    scroller,
    scrollTo,
    setScrollTop: (value: number) => { scrollTop = value },
  }
  return fixture
}

/**
 * 在组件 setup 中调用 composable 以获得 onMounted/onBeforeUnmount 生命周期
 */
function mountHost() {
  return mount(
    defineComponent({
      setup() {
        api = useCategoryAnchor({ root: rootRef, header: headerRef })
        return () => h('div')
      },
    }),
  )
}

const dispatchScroll = () => fixture.scroller.dispatchEvent(new Event('scroll'))

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  fixture?.scroller.remove()
})

describe('点击标签定位', () => {
  it('滚动位置减去吸顶头部高度，避免分组标题被遮挡', async () => {
    buildDom([
      { key: 'comprehensive', top: 200 },
      { key: 'limit3', top: 900 },
    ])
    mountHost()
    await nextTick()

    const scrolled = api.scrollToCategory('limit3')

    expect(scrolled).toBe(true)
    // 900（分组位置） - 100（吸顶头部）：落点与分组标题吸顶位置对齐，正好停在头部下沿
    expect(fixture.scrollTo).toHaveBeenCalledWith({ top: 800, behavior: 'smooth' })
    expect(api.activeKey.value).toBe('limit3')
  })

  it('目标分类没有分组容器时不报错，返回 false 且不滚动', async () => {
    buildDom([{ key: 'comprehensive', top: 200 }])
    mountHost()
    await nextTick()

    expect(api.scrollToCategory('third')).toBe(false)
    expect(fixture.scrollTo).not.toHaveBeenCalled()
    expect(api.activeKey.value).toBe(ALL_CATEGORY_KEY)
  })

  it('点击「全部」平滑滚回顶部并高亮全部', async () => {
    buildDom([{ key: 'limit3', top: 900 }])
    mountHost()
    await nextTick()

    api.scrollToCategory('limit3')
    fixture.scrollTo.mockClear()

    api.scrollToTop()

    expect(fixture.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    expect(api.activeKey.value).toBe(ALL_CATEGORY_KEY)
  })
})

describe('滚动反向高亮', () => {
  it('手动滚动到不同分组区域时高亮对应标签', async () => {
    buildDom(
      [
        { key: 'comprehensive', top: 200 },
        { key: 'limit3', top: 900 },
        { key: 'unlimit3', top: 1600 },
      ],
      { scrollHeight: 2000, clientHeight: 600 },
    )
    mountHost()
    await nextTick()

    // 顶部：未进入任何分组
    fixture.setScrollTop(0)
    dispatchScroll()
    expect(api.activeKey.value).toBe(ALL_CATEGORY_KEY)

    // 滚到限三区域（间隔超过节流窗口）
    vi.advanceTimersByTime(100)
    fixture.setScrollTop(800)
    dispatchScroll()
    expect(api.activeKey.value).toBe('limit3')

    // 滚到不限三区域
    vi.advanceTimersByTime(100)
    fixture.setScrollTop(1500)
    dispatchScroll()
    expect(api.activeKey.value).toBe('unlimit3')
  })

  it('滚到底部时高亮最后一个分组', async () => {
    buildDom(
      [
        { key: 'limit3', top: 900 },
        { key: 'unlimit3', top: 1900 },
      ],
      { scrollHeight: 2000, clientHeight: 600 },
    )
    mountHost()
    await nextTick()

    fixture.setScrollTop(1400)
    dispatchScroll()

    expect(api.activeKey.value).toBe('unlimit3')
  })

  it('组件卸载后移除滚动监听', async () => {
    buildDom([{ key: 'limit3', top: 900 }], { scrollHeight: 2000, clientHeight: 600 })
    const wrapper = mountHost()
    await nextTick()

    fixture.setScrollTop(800)
    dispatchScroll()
    expect(api.activeKey.value).toBe('limit3')

    wrapper.unmount()
    fixture.setScrollTop(0)
    dispatchScroll()
    expect(api.activeKey.value).toBe('limit3')
  })
})
