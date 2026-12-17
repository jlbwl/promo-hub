/**
 * 产品大厅分类锚点联动
 *
 * 职责：
 * 1. 点击顶部分类标签，平滑滚动到对应分组（分组标题本身吸顶，落点取吸顶头部下沿，避免标题被遮挡）
 * 2. 监听滚动容器滚动，反向高亮当前视口所在分组（节流 + 程序化滚动期间锁定，避免闪烁）
 * 3. 实测吸顶头部高度并下发给分组标题，保证标题吸顶位置与锚点落点一致
 *
 * 页面结构约定：分组容器带 data-category="<分类 key>" 属性，按 DOM 顺序即为分类展示顺序。
 */
import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

/** 「全部」：没有对应分组容器，点击直接回顶部 */
export const ALL_CATEGORY_KEY = 'all'

/** 分组容器的锚点标识属性，值为分类 key */
export const CATEGORY_ANCHOR_ATTR = 'data-category'

/**
 * 判定「已进入某分组」的容差（px）
 *
 * 分组标题吸顶后的位置就是锚点落点，判定线与吸顶位置重合；
 * 容差只用于吸收亚像素误差，避免边界处来回抖动。
 */
const ACTIVE_TOLERANCE = 1

/** 滚动监听节流窗口（ms） */
const SCROLL_THROTTLE_MS = 80

/** 程序化滚动期间屏蔽反向高亮，避免平滑滚动途中依次点亮中间分组（ms） */
const PROGRAMMATIC_SCROLL_LOCK_MS = 600

/** 滚动容器：页面内可滚动元素，或文档本身 */
type ScrollContainer = HTMLElement | Window

/**
 * 是否为元素级滚动容器（而非 window）
 */
function isElementContainer(container: ScrollContainer): container is HTMLElement {
  return container !== window
}

/**
 * 从页面根节点向上找最近的纵向滚动容器，找不到时回退到 window
 */
function resolveScrollContainer(start: HTMLElement | null): ScrollContainer {
  let el = start?.parentElement ?? null
  while (el) {
    const { overflowY } = window.getComputedStyle(el)
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return el
    }
    el = el.parentElement
  }
  return window
}

/**
 * 当前滚动距离
 */
function getScrollTop(container: ScrollContainer): number {
  if (isElementContainer(container)) return container.scrollTop
  return window.scrollY || document.documentElement.scrollTop || 0
}

/**
 * 滚动容器可视区顶部在视口坐标系中的位置
 */
function getContainerTop(container: ScrollContainer): number {
  return isElementContainer(container) ? container.getBoundingClientRect().top : 0
}

/**
 * 可滚动的最大距离（用于判断是否已到底部）
 */
function getMaxScrollTop(container: ScrollContainer): number {
  if (isElementContainer(container)) {
    return container.scrollHeight - container.clientHeight
  }
  return document.documentElement.scrollHeight - window.innerHeight
}

/**
 * 平滑滚动到指定位置（容器不支持 scrollTo 时退化为直接赋值）
 */
function scrollContainerTo(container: ScrollContainer, top: number): void {
  const target = Math.max(0, top)
  if (typeof container.scrollTo === 'function') {
    container.scrollTo({ top: target, behavior: 'smooth' })
    return
  }
  if (isElementContainer(container)) {
    container.scrollTop = target
    return
  }
  window.scrollTo(0, target)
}

export interface CategoryAnchorOptions {
  /** 页面根节点：锚点分组与滚动容器都从它开始查找 */
  root: Ref<HTMLElement | null>
  /** 吸顶头部：定位时减掉其高度，防止分组标题被遮挡 */
  header?: Ref<HTMLElement | null>
}

/**
 * 分类锚点联动
 */
export function useCategoryAnchor(options: CategoryAnchorOptions) {
  /** 当前高亮的分类 key（初始为「全部」） */
  const activeKey = ref<string>(ALL_CATEGORY_KEY)
  /** 吸顶头部实测高度（px）：同时作为分组标题的 sticky top 下发 */
  const headerHeight = ref(0)
  /** 分组标题吸顶位置：与吸顶头部下沿齐平，也是锚点落点 */
  const stickyTop = computed(() => `${headerHeight.value}px`)

  let container: ScrollContainer | null = null
  let headerObserver: ResizeObserver | null = null
  /** 程序化滚动锁定截止时间戳 */
  let lockUntil = 0
  /** 上次执行高亮计算的时间戳 */
  let lastRunAt = 0
  /** 节流的尾部定时器 */
  let trailingTimer: number | null = null

  /**
   * 按 DOM 顺序取出所有分组锚点
   */
  const getSections = (): HTMLElement[] =>
    options.root.value
      ? Array.from(options.root.value.querySelectorAll<HTMLElement>(`[${CATEGORY_ANCHOR_ATTR}]`))
      : []

  /**
   * 吸顶头部高度
   */
  const getHeaderHeight = (): number => options.header?.value?.offsetHeight ?? 0

  /**
   * 实测吸顶头部高度并下发给分组标题
   */
  const measureHeaderHeight = (): void => {
    headerHeight.value = getHeaderHeight()
  }

  /**
   * 取滚动容器（首次访问时解析并缓存）
   */
  const ensureContainer = (): ScrollContainer => {
    if (!container) {
      container = resolveScrollContainer(options.root.value)
    }
    return container
  }

  /**
   * 按当前滚动位置计算应高亮的分类
   */
  const syncActive = (): void => {
    const sections = getSections()
    if (sections.length === 0) {
      activeKey.value = ALL_CATEGORY_KEY
      return
    }
    const scroller = ensureContainer()
    const containerTop = getContainerTop(scroller)
    const scrollTop = getScrollTop(scroller)
    // 进入判定线：视口顶部 + 吸顶头部高度（分组标题吸顶后就停在这条线上）+ 容差
    const line = scrollTop + getHeaderHeight() + ACTIVE_TOLERANCE

    let current = ALL_CATEGORY_KEY
    sections.forEach((section) => {
      // 分组在文档中的绝对位置
      const top = section.getBoundingClientRect().top - containerTop + scrollTop
      if (top <= line) {
        current = section.getAttribute(CATEGORY_ANCHOR_ATTR) || ALL_CATEGORY_KEY
      }
    })

    // 已滚到底部时，末尾分组可能因高度不足永远到不了判定线，直接高亮它
    if (scrollTop > 0 && scrollTop >= getMaxScrollTop(scroller) - 2) {
      current = sections[sections.length - 1].getAttribute(CATEGORY_ANCHOR_ATTR) || current
    }

    activeKey.value = current
  }

  /**
   * 立即计算一次高亮（节流窗口内也会执行，供列表刷新后校正）
   */
  const refreshActive = (): void => {
    lastRunAt = Date.now()
    syncActive()
  }

  /**
   * 滚动监听：首帧执行 + 尾部补一次，避免连续滚动时高亮滞后
   */
  const handleScroll = (): void => {
    if (Date.now() < lockUntil) return
    const wait = SCROLL_THROTTLE_MS - (Date.now() - lastRunAt)
    if (wait <= 0) {
      refreshActive()
      return
    }
    if (trailingTimer !== null) return
    trailingTimer = window.setTimeout(() => {
      trailingTimer = null
      if (Date.now() < lockUntil) return
      refreshActive()
    }, wait)
  }

  /**
   * 平滑滚动到指定分类分组
   * @returns 该分类当前没有分组容器（无产品）时返回 false，由调用方给出提示
   */
  const scrollToCategory = (key: string): boolean => {
    const section = getSections().find(
      el => el.getAttribute(CATEGORY_ANCHOR_ATTR) === key
    )
    if (!section) return false
    const scroller = ensureContainer()
    // 落点与分组标题的吸顶位置一致：标题刚好停在吸顶头部下沿，既不被遮挡也不会先留出空隙
    const target =
      getScrollTop(scroller) +
      section.getBoundingClientRect().top -
      getContainerTop(scroller) -
      getHeaderHeight()
    lockUntil = Date.now() + PROGRAMMATIC_SCROLL_LOCK_MS
    activeKey.value = key
    scrollContainerTo(scroller, target)
    return true
  }

  /**
   * 平滑滚动回页面顶部（对应「全部」）
   */
  const scrollToTop = (): void => {
    lockUntil = Date.now() + PROGRAMMATIC_SCROLL_LOCK_MS
    activeKey.value = ALL_CATEGORY_KEY
    scrollContainerTo(ensureContainer(), 0)
  }

  onMounted(() => {
    const scroller = ensureContainer()
    scroller.addEventListener('scroll', handleScroll, { passive: true })
    // 头部高度随搜索栏 / 分类标签换行变化，实测后同步给吸顶的分组标题
    measureHeaderHeight()
    if (typeof ResizeObserver !== 'undefined' && options.header?.value) {
      headerObserver = new ResizeObserver(measureHeaderHeight)
      headerObserver.observe(options.header.value)
    }
    window.addEventListener('resize', measureHeaderHeight)
  })

  onBeforeUnmount(() => {
    container?.removeEventListener('scroll', handleScroll)
    headerObserver?.disconnect()
    headerObserver = null
    window.removeEventListener('resize', measureHeaderHeight)
    if (trailingTimer !== null) {
      window.clearTimeout(trailingTimer)
      trailingTimer = null
    }
  })

  return {
    /** 当前高亮的分类 key */
    activeKey,
    /** 吸顶头部实测高度（px） */
    headerHeight,
    /** 分组标题的吸顶位置，供样式绑定 top */
    stickyTop,
    /** 滚动到指定分类分组 */
    scrollToCategory,
    /** 滚动回顶部 */
    scrollToTop,
    /** 立即按当前滚动位置重算高亮（列表内容变化后调用） */
    refreshActive,
  }
}
