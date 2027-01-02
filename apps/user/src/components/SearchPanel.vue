<template>
  <Transition name="hall-search">
    <div
      v-if="show"
      ref="panelRootRef"
      class="hall-search"
      :class="{ 'is-flip-hidden': hidden }"
      role="dialog"
      aria-modal="true"
      aria-label="搜索产品"
      @keydown.esc="close"
      @keydown.tab="handleTabKeydown"
    >
      <!-- 面板外遮罩：点击收起，恢复产品大厅原页面 -->
      <div
        class="hall-search__mask"
        aria-hidden="true"
        @click="close"
      />

      <section
        ref="panelRef"
        class="hall-search__panel"
      >
        <div
          class="hall-search__grabber"
          aria-hidden="true"
        />

        <!-- 顶部：聚焦搜索输入框 + 三个圆形快捷按钮 -->
        <header class="hall-search__head">
          <form
            class="hall-search__field"
            @submit.prevent="handleConfirm"
          >
            <van-icon
              name="search"
              class="hall-search__icon"
            />
            <input
              ref="inputRef"
              v-model="keyword"
              class="hall-search__input"
              type="search"
              inputmode="search"
              enterkeyhint="search"
              autocomplete="off"
              placeholder="搜索产品"
              aria-label="搜索产品"
              @focus="handleInputFocus"
              @blur="handleInputBlur"
              @input="scheduleSearch"
            >
            <button
              v-if="keyword"
              type="button"
              class="hall-search__clear"
              aria-label="清空关键词"
              @click="clearKeyword"
            >
              <van-icon name="cross" />
            </button>
          </form>
          <div class="hall-search__quick">
            <button
              type="button"
              class="quick-btn"
              :class="{ 'is-active': view === 'history' }"
              aria-label="历史搜索"
              @click="showHistory"
            >
              <van-icon name="clock-o" />
            </button>
          </div>
        </header>

        <!-- 面板下方：随输入实时刷新 / 历史搜索 -->
        <div class="hall-search__body">
          <!-- 搜索结果 -->
          <section
            v-if="view === 'search'"
            class="panel-section"
          >
            <div class="section-head">
              <span>搜索结果</span>
              <span
                v-if="results.length > 0"
                class="section-count"
              >{{ results.length }}</span>
            </div>
            <p
              v-if="searching"
              class="panel-empty"
            >
              搜索中…
            </p>
            <p
              v-else-if="searchError"
              class="panel-empty"
            >
              搜索失败
              <button
                type="button"
                class="panel-link"
                @click="runSearch"
              >
                重试
              </button>
            </p>
            <p
              v-else-if="results.length === 0"
              class="panel-empty"
            >
              没有找到相关产品
            </p>
            <ul
              v-else
              class="result-list"
            >
              <li
                v-for="product in results"
                :key="product.id"
              >
                <SearchResultRow
                  :product="product"
                  :mask-price="maskPrice"
                  :show-actions="loggedIn"
                  :in-cart="!!cartItemIds[product.id]"
                  :queue-position="queuePositions[product.id]"
                  @select="handleSelectResult(product, $event)"
                  @toggle-favorite="toggleFavorite"
                  @add-to-queue="addToQueue"
                />
              </li>
            </ul>
          </section>

          <!-- 历史搜索：最近 5 条，点击直接发起搜索 -->
          <section
            v-else-if="view === 'history'"
            class="panel-section"
          >
            <div class="section-head">
              <span>最近搜索</span>
            </div>
            <ul
              v-if="history.length > 0"
              class="history-list"
            >
              <li
                v-for="item in history"
                :key="item"
              >
                <button
                  type="button"
                  class="history-row"
                  @click="applyKeyword(item)"
                >
                  <van-icon name="clock-o" />
                  <span class="history-text">{{ item }}</span>
                </button>
              </li>
            </ul>
            <p
              v-else
              class="panel-empty"
            >
              暂无搜索历史，输入关键词开始搜索
            </p>
          </section>
        </div>
      </section>
    </div>
  </Transition>
</template>

<script lang="ts">
import type { PanelProduct } from './SearchResultRow.vue'
import type { CardFlipOrigin } from './ProductCardFlip.vue'

/**
 * 选中搜索结果时抛给大厅的载荷：
 * 手机端据此原位翻卡（product 用于渲染正面，origin 是被点卡片的视口矩形）
 */
export interface SearchSelectPayload {
  id: string
  product?: PanelProduct
  origin?: CardFlipOrigin | null
}
</script>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { del, get, post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { showToast } from 'vant'
import type { CartItem, OrderQueueItem, Product } from '@promo/shared/types'
import SearchResultRow from './SearchResultRow.vue'
import { useUser } from '../composables/useLocalStorage'

/**
 * 产品大厅「聚焦搜索」半屏悬浮面板。
 *
 * - 搜索：输入即实时请求 /products（防抖 250ms，丢弃过期响应），结果在面板下方滚动展示；
 * - 历史搜索：最近 5 条关键词存本地，点击直接发起搜索。
 *
 * 键盘适配：键盘压缩可视视口时把固定定位的根节点锚到可视视口上，面板高度按可视区
 * 高度取比例，保证搜索框不被顶出屏幕、面板底边贴住键盘上沿（详见 syncKeyboardInset）。
 */

interface SearchPanelProps {
  show: boolean
  /** 登录用户手动隐藏价格：面板结果同步遮挡 */
  maskPrice?: boolean
  /**
   * 翻卡期间的面板形态：保持挂载、关键词、结果与滚动位置，仅做视觉隐藏，
   * 让翻卡覆盖层独占屏幕（翻回正面后原样出现）
   */
  hidden?: boolean
}

const props = withDefaults(defineProps<SearchPanelProps>(), {
  maskPrice: false,
  hidden: false,
})

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'select-product', payload: SearchSelectPayload): void
  /** 面板内加入排单成功：大厅据此重载排单队列，序号以服务端为准 */
  (e: 'queue-change'): void
}>()

const { getUserId } = useUser()

/** 最近搜索关键词：本地保留最近 5 条，点击可直接发起搜索 */
const HISTORY_KEY = 'user_hall_search_history'
const HISTORY_LIMIT = 5
/** 搜索防抖：输入过程中不打断，停手后再请求 */
const SEARCH_DEBOUNCE = 250

type PanelView = 'search' | 'history'

const inputRef = ref<HTMLInputElement | null>(null)
const keyword = ref('')

const results = ref<PanelProduct[]>([])
const searching = ref(false)
const searchError = ref(false)

/** 登录态：只有登录用户才给出收藏 / 排单操作（与大厅产品卡片一致，访客不渲染） */
const loggedIn = ref(false)
/** 已收藏：productId → 购物车条目 id（取消收藏凭 id 调 DELETE /cart/:id） */
const cartItemIds = ref<Record<string, string>>({})
/** 已在排单中的位次：productId → 1 起序号（与大厅排单区同一套 ①②③ 编号） */
const queuePositions = ref<Record<string, number>>({})
/** 同一产品的写操作进行中：忽略重复点击，避免并发产生重复收藏 / 重复排单 */
const togglingFavoriteIds = new Set<string>()
const addingQueueIds = new Set<string>()

/** 历史关键词：初始化即读本地，面板每次打开时再同步一次 */
const readHistory = (): string[] => {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string').slice(0, HISTORY_LIMIT)
      : []
  } catch {
    return []
  }
}

const history = ref<string[]>(readHistory())

const hasKeyword = computed(() => keyword.value.trim().length > 0)

/** 面板下方展示哪一栏：有输入就展示搜索结果，清空后回到历史搜索 */
const view = computed<PanelView>(() => (hasKeyword.value ? 'search' : 'history'))

/**
 * 键盘适配：iOS（Safari / 微信）软键盘弹起时不改变布局视口，只压缩「可视视口」，
 * 并把可视视口在布局视口里整体上移（visualViewport.offsetTop > 0）。固定定位的元素
 * 钉在布局视口上，所以面板会被整体顶高、底边落进键盘后面。
 *
 * 关键：iOS 上 getBoundingClientRect() 返回的是「相对可视视口」的坐标，而
 * visualViewport.offsetTop / height 是「布局视口」坐标。旧实现直接用
 * rootRect.bottom - (offsetTop + height) 求遮挡高度，offsetTop 一旦大于 0 就得到负数，
 * 于是误判「键盘没弹起」走了复位分支 —— 面板退回 66dvh（按布局视口算），整体偏上、
 * 底边被键盘裁切，这正是 iPhone 上看到的错位。
 *
 * 现在不做任何 DOM 测量，只依赖 visualViewport 自身（同一坐标系）：
 * 1. 根节点用 top / height 锚到「可视视口在布局视口里的矩形」，底边天然贴键盘上沿；
 * 2. 面板高度取可视区高度的 66%（与 66dvh 同一比例），保持半屏悬浮形态，
 *    既不会顶出屏幕，也不会把键盘上方的页面全部盖住。
 */
const panelRootRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
let visualViewportRef: VisualViewport | null = null
let focusScrollTimer: ReturnType<typeof setTimeout> | null = null
const settleTimers: ReturnType<typeof setTimeout>[] = []

/** 键盘弹起后面板占可视区高度的比例：与样式里的 66dvh 保持一致 */
const PANEL_HEIGHT_RATIO = 0.66
/** 可视区比基准高度矮这么多才判定为键盘遮挡（过滤地址栏 / 工具栏收展的小幅变化） */
const KEYBOARD_MIN_INSET = 72
/** iOS 键盘上滑动画约 300ms，期间只派发少量 resize：动画结束后补几次同步兜住时序 */
const KEYBOARD_SETTLE_DELAYS = [120, 260, 420, 620]

/** 面板打开、键盘尚未弹起时的可视区高度，作为「键盘是否压缩了可视区」的基准 */
let baselineViewportHeight = 0

const readViewportHeight = (): number => {
  const viewport = window.visualViewport
  const height = viewport ? viewport.height : window.innerHeight
  return Math.max(0, Math.round(height || 0))
}

const syncKeyboardInset = () => {
  const rootEl = panelRootRef.value
  const panelEl = panelRef.value
  const viewport = window.visualViewport
  if (!rootEl || !panelEl || !viewport) return

  const viewportHeight = readViewportHeight()
  const offsetTop = Math.max(0, Math.round(viewport.offsetTop))
  baselineViewportHeight = Math.max(baselineViewportHeight, viewportHeight)

  // 键盘没压缩可视区、可视区也没被上移（桌面 / 键盘直接缩布局视口的 Android）：
  // 保持 66dvh 原形态
  if (baselineViewportHeight - viewportHeight < KEYBOARD_MIN_INSET && offsetTop === 0) {
    resetKeyboardInset()
    return
  }

  // 只在键盘上方的可视区内呈现：顶部让出可视视口被滚走的部分，底边贴键盘上沿，
  // 面板高度按可视区比例收敛（用 px，键盘动画期间逐帧跟随，不做过渡）
  const panelHeight = Math.max(0, Math.round(viewportHeight * PANEL_HEIGHT_RATIO))
  rootEl.style.top = `${offsetTop}px`
  rootEl.style.bottom = 'auto'
  rootEl.style.height = `${viewportHeight}px`
  panelEl.style.height = `${panelHeight}px`
}

/** 收起面板 / 输入框失焦 / 键盘收起：把内联样式清掉，恢复样式表里的初始形态 */
const resetKeyboardInset = () => {
  const rootEl = panelRootRef.value
  if (rootEl) {
    rootEl.style.removeProperty('top')
    rootEl.style.removeProperty('bottom')
    rootEl.style.removeProperty('height')
  }
  if (panelRef.value) {
    panelRef.value.style.height = ''
  }
}

const clearSettleTimers = () => {
  settleTimers.forEach(timer => clearTimeout(timer))
  settleTimers.length = 0
}

/**
 * 键盘上滑动画期间 iOS 可能只派发一两次 resize，动画结束也不一定再通知：
 * 聚焦后按固定节奏补几次同步，保证面板最终停在键盘上沿（面板先渲染再计算的时序）
 */
const scheduleKeyboardSettle = () => {
  clearSettleTimers()
  KEYBOARD_SETTLE_DELAYS.forEach((delay) => {
    settleTimers.push(setTimeout(() => {
      syncKeyboardInset()
    }, delay))
  })
}

const clearFocusScrollTimer = () => {
  if (focusScrollTimer) {
    clearTimeout(focusScrollTimer)
    focusScrollTimer = null
  }
}

/**
 * iOS 键盘上滑动画约 300ms，动画结束后检查输入框是否被顶出可视区：
 * 只有确实不可见时才 scrollIntoView 兜底，避免误滚动把面板整体带走。
 * getBoundingClientRect() 在 iOS 上就是「相对可视视口」的坐标，所以可视区就是 [0, height]。
 */
const handleInputFocus = () => {
  clearFocusScrollTimer()
  focusScrollTimer = setTimeout(() => {
    focusScrollTimer = null
    const inputEl = inputRef.value
    const viewport = window.visualViewport
    if (!inputEl || !viewport) return
    if (typeof inputEl.scrollIntoView !== 'function') return
    const rect = inputEl.getBoundingClientRect()
    if (rect.top >= 0 && rect.bottom <= viewport.height) return
    inputEl.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, 300)
}

const handleInputBlur = () => {
  clearFocusScrollTimer()
  clearSettleTimers()
  resetKeyboardInset()
}

/**
 * 搜索请求序号：输入快速变化时丢弃过期响应，避免旧结果覆盖新结果
 */
let searchSeq = 0
let debounceTimer: ReturnType<typeof setTimeout> | null = null

const toPanelProduct = (product: Product): PanelProduct => {
  // 访客脱敏时服务端返回 price=null + priceMasked=true，这里按运行时实际字段读取
  const raw = product as Product & { price?: number | null; priceMasked?: boolean }
  return {
    id: product.id,
    title: product.title,
    category: product.categoryNameSnapshot || '',
    cover: product.coverImage || '',
    price: typeof raw.price === 'number' ? raw.price : null,
    priceMasked: raw.priceMasked === true || raw.price == null,
    status: product.status,
    managerId: product.managerId || '',
  }
}

/**
 * 收藏状态：复用 GET /cart，与大厅 checkCartStatus 同一口径（服务端为准，前端不缓存）
 */
const loadFavoriteState = async () => {
  const userId = getUserId()
  if (!userId) return
  try {
    const res = await get<CartItem[]>('/cart', { userId })
    if (res.code !== 0 || !res.data) return
    const next: Record<string, string> = {}
    res.data.forEach((item) => {
      next[item.productId] = item.id
    })
    cartItemIds.value = next
  } catch (error) {
    logger.error('[SearchPanel] 加载收藏状态失败:', error)
  }
}

/** 排单状态：复用 GET /queue，位次与大厅排单区（OrderQueue）同一数据源 */
const loadQueueState = async () => {
  if (!getUserId()) return
  try {
    const res = await get<OrderQueueItem[]>('/queue')
    if (res.code !== 0 || !res.data) return
    const next: Record<string, number> = {}
    res.data.forEach((item, index) => {
      next[item.productId] = index + 1
    })
    queuePositions.value = next
  } catch (error) {
    logger.error('[SearchPanel] 加载排单状态失败:', error)
  }
}

/** 面板每次打开时同步一次操作状态；访客没有收藏 / 排单能力，清空即可 */
const loadActionState = async () => {
  if (!loggedIn.value) {
    cartItemIds.value = {}
    queuePositions.value = {}
    return
  }
  await Promise.all([loadFavoriteState(), loadQueueState()])
}

/**
 * 收藏 / 取消收藏：已收藏凭条目 id 调 DELETE /cart/:id，未收藏调 POST /cart，
 * 入参与大厅卡片同一套（服务端以产品库为准，前端只负责条目 id 回填）
 */
const toggleFavorite = async (product: PanelProduct) => {
  if (togglingFavoriteIds.has(product.id)) return
  const existingId = cartItemIds.value[product.id]
  togglingFavoriteIds.add(product.id)
  try {
    if (existingId) {
      const res = await del(`/cart/${existingId}`)
      if (res.code !== 0) {
        showToast(res.message || '取消收藏失败')
        return
      }
      const next = { ...cartItemIds.value }
      delete next[product.id]
      cartItemIds.value = next
      showToast('已取消收藏')
      return
    }
    const res = await post<{ id: string }>('/cart', {
      userId: getUserId(),
      managerId: product.managerId || '',
      productId: product.id,
      productName: product.title,
      productPrice: product.price || 0,
      coverImage: product.cover,
      optionLabel: '',
      redirectUrl: '',
    })
    if (res.code !== 0) {
      showToast(res.message || '加入失败')
      return
    }
    showToast('已收藏')
    // 响应未带条目 id 时回查一次，保证下次点击能正常取消收藏
    if (res.data?.id) {
      cartItemIds.value = { ...cartItemIds.value, [product.id]: res.data.id }
    } else {
      await loadFavoriteState()
    }
  } catch (error) {
    logger.error('[SearchPanel] 收藏切换失败:', error)
    showToast(getErrorMessage(error, '操作失败'))
  } finally {
    togglingFavoriteIds.delete(product.id)
  }
}

/**
 * 加入排单：复用 POST /queue，已在排单中只提示位次、不再请求；
 * 已下架产品不可加入（与大厅卡片一致，服务端同样会拒绝）；
 * 成功后重载面板位次，并通知大厅按既有范式重载排单队列。
 */
const addToQueue = async (product: PanelProduct) => {
  const position = queuePositions.value[product.id]
  if (position) {
    showToast(`已在排单第 ${position} 位`)
    return
  }
  if (product.status && product.status !== 'published') {
    showToast('该产品已下架')
    return
  }
  if (addingQueueIds.has(product.id)) return
  addingQueueIds.add(product.id)
  try {
    const res = await post('/queue', { productId: product.id })
    if (res.code !== 0) {
      showToast(res.message || '加入排单失败')
      return
    }
    showToast('已加入排单')
    await loadQueueState()
    emit('queue-change')
  } catch (error) {
    logger.error('[SearchPanel] 加入排单失败:', error)
    showToast(getErrorMessage(error, '加入排单失败'))
  } finally {
    addingQueueIds.delete(product.id)
  }
}

const runSearch = async () => {
  const target = keyword.value.trim()
  searchSeq += 1
  const seq = searchSeq
  if (!target) {
    results.value = []
    searching.value = false
    searchError.value = false
    return
  }
  searching.value = true
  searchError.value = false
  try {
    const res = await get<{ list: Product[]; total: number }>('/products', {
      keyword: target,
      page: 1,
      pageSize: 20,
    })
    if (seq !== searchSeq) return
    results.value = (res.data?.list || []).map(toPanelProduct)
  } catch (error) {
    if (seq !== searchSeq) return
    logger.error('[SearchPanel] 搜索产品失败:', error)
    results.value = []
    searchError.value = true
  } finally {
    if (seq === searchSeq) {
      searching.value = false
    }
  }
}

const scheduleSearch = () => {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (!hasKeyword.value) {
    void runSearch()
    return
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void runSearch()
  }, SEARCH_DEBOUNCE)
}

const rememberKeyword = (value: string) => {
  const target = value.trim()
  if (!target) return
  const next = [target, ...history.value.filter(item => item !== target)].slice(0, HISTORY_LIMIT)
  history.value = next
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
  } catch (error) {
    logger.error('[SearchPanel] 保存搜索历史失败:', error)
  }
}

const resetSearchState = () => {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  keyword.value = ''
  searchSeq += 1
  results.value = []
  searching.value = false
  searchError.value = false
}

const clearKeyword = () => {
  resetSearchState()
  inputRef.value?.focus()
}

/** 历史关键词：点击直接发起搜索，并把它提到最近一条 */
const applyKeyword = (value: string) => {
  keyword.value = value
  rememberKeyword(value)
  void runSearch()
}

/** 历史搜索：清空当前输入与结果，重新读一次本地关键词，回到历史栏 */
const showHistory = () => {
  resetSearchState()
  history.value = readHistory()
}

/**
 * 选中搜索结果：记住关键词，并把「被点卡片（结果行根节点）」的视口矩形一起抛出，
 * 大厅手机端据此让卡片原地翻成详情背面
 */
const handleSelectResult = (product: PanelProduct, el?: HTMLElement | null) => {
  rememberKeyword(keyword.value)
  const rect = el?.getBoundingClientRect()
  emit('select-product', {
    id: product.id,
    product,
    origin: rect && rect.width > 0 && rect.height > 0
      ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
      : null,
  })
  // 收起软键盘：翻卡是整屏呈现，键盘留在屏上会压掉详情底部操作栏
  inputRef.value?.blur()
}

/** 键盘「搜索 / 完成」键：记录关键词并收起面板 */
const handleConfirm = () => {
  rememberKeyword(keyword.value)
  inputRef.value?.blur()
  close()
}

const close = () => {
  emit('update:show', false)
}

/**
 * 模态焦点圈定：面板声明了 role="dialog" + aria-modal，键盘焦点不能跑到背后的产品大厅。
 * 只接管 Tab 在首尾元素上的换行，中间顺序仍交给浏览器，保持现有交互手感。
 */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/** 面板内当前可聚焦元素（按 DOM 顺序）：遮罩等 aria-hidden 装饰节点不参与圈定 */
const readFocusableElements = (): HTMLElement[] => {
  const root = panelRootRef.value
  if (!root) return []
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((el) => el.getAttribute('aria-hidden') !== 'true' && !el.closest('[aria-hidden="true"]'))
}

const handleTabKeydown = (event: KeyboardEvent) => {
  const focusables = readFocusableElements()
  if (focusables.length === 0) return
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const active = document.activeElement as HTMLElement | null
  // 焦点不在面板内（浏览器工具栏 / 地址栏刚回来）：Tab 直接把焦点送回面板
  if (!active || !panelRootRef.value?.contains(active)) {
    event.preventDefault()
    ;(event.shiftKey ? last : first).focus()
    return
  }
  if (event.shiftKey && active === first) {
    event.preventDefault()
    last.focus()
    return
  }
  if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
}

/**
 * 打开面板前的焦点元素：关闭后把焦点还回去（底栏搜索键 / 大厅顶部搜索入口）。
 * 触摸端部分内核点击按钮不置焦（activeElement 仍是 body），此时不做恢复，避免焦点乱跳。
 */
let lastFocusedElement: HTMLElement | null = null

const rememberFocusOrigin = () => {
  const active = document.activeElement
  lastFocusedElement = active instanceof HTMLElement && active !== document.body ? active : null
}

const restoreFocusOrigin = () => {
  const target = lastFocusedElement
  lastFocusedElement = null
  // 只还原仍挂在文档里的节点：触发按钮可能已随翻卡 / 路由切换被卸载
  if (target && document.contains(target) && typeof target.focus === 'function') {
    target.focus({ preventScroll: true })
  }
}

watch(
  () => props.show,
  async (visible) => {
    if (visible) {
      rememberFocusOrigin()
      resetSearchState()
      history.value = readHistory()
      // 收藏 / 排单状态每次打开都按服务端同步一次（访客不渲染操作按钮）
      loggedIn.value = !!localStorage.getItem('user_token') && !!getUserId()
      void loadActionState()
      // 自动聚焦并唤起键盘：等面板挂载完成后再聚焦
      await nextTick()
      // 面板已渲染、键盘还没弹起：先把当前可视区高度记成基准，再聚焦唤起键盘
      baselineViewportHeight = readViewportHeight()
      syncKeyboardInset()
      // preventScroll：避免 iOS 为了露出输入框去滚动页面/容器，把固定定位的面板整体带走
      inputRef.value?.focus({ preventScroll: true })
      scheduleKeyboardSettle()
      return
    }
    resetSearchState()
    clearFocusScrollTimer()
    clearSettleTimers()
    resetKeyboardInset()
    inputRef.value?.blur()
    // 关闭后焦点回到触发入口，键盘 / 读屏用户不会掉回页面顶部
    restoreFocusOrigin()
  },
  { immediate: true }
)

onMounted(() => {
  // 只在支持 visualViewport 的环境挂监听，卸载时成对移除，避免泄漏
  const viewport = window.visualViewport
  if (!viewport) return
  visualViewportRef = viewport
  viewport.addEventListener('resize', syncKeyboardInset)
  viewport.addEventListener('scroll', syncKeyboardInset)
})

onBeforeUnmount(() => {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  clearFocusScrollTimer()
  clearSettleTimers()
  if (visualViewportRef) {
    visualViewportRef.removeEventListener('resize', syncKeyboardInset)
    visualViewportRef.removeEventListener('scroll', syncKeyboardInset)
    visualViewportRef = null
  }
})
</script>

<style scoped lang="scss">
.hall-search {
  position: fixed;
  inset: 0;
  z-index: 2200;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  // 键盘弹起时脚本会把 top / height 写成「可视视口在布局视口里的矩形」内联样式，
  // 让固定定位的根节点跟着被压缩、被上移的可视区走；键盘收起后清掉内联值回到 inset: 0
}

.hall-search__mask {
  position: absolute;
  inset: 0;
  background: rgba(36, 28, 20, 0.34);
}

// 翻卡期间：只做视觉隐藏，面板仍挂载 —— 关键词、结果列表与滚动位置全部保留，
// 翻回正面时原样出现（面板层级 2200 高于翻卡覆盖层，必须让位）
.hall-search.is-flip-hidden {
  visibility: hidden;
  pointer-events: none;
}

.hall-search__panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 66dvh;
  padding-bottom: env(safe-area-inset-bottom);
  border-top: 1px solid rgba(255, 255, 255, 0.72);
  border-radius: 22px 22px 0 0;
  background: rgba(252, 249, 243, 0.78);
  // macOS 聚焦搜索式毛玻璃：半透明底 + 背景模糊与饱和度提升
  backdrop-filter: blur(26px) saturate(180%);
  -webkit-backdrop-filter: blur(26px) saturate(180%);
  box-shadow: 0 -20px 48px -26px rgba(36, 28, 20, 0.55);
  overflow: hidden;
  // 不支持 backdrop-filter 的旧内核退回不透明底，保证可读性
  @supports not ((backdrop-filter: blur(2px)) or (-webkit-backdrop-filter: blur(2px))) {
    background: var(--surface);
  }
}

.hall-search__grabber {
  flex: 0 0 auto;
  width: 36px;
  height: 4px;
  margin: 8px auto 2px;
  border-radius: 2px;
  background: rgba(120, 95, 60, 0.28);
}

.hall-search__head {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  padding: 6px 14px 10px;
}

// 聚焦搜索式输入框：白底、圆角、放大镜在左
.hall-search__field {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 7px;
  min-width: 0;
  height: 42px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  box-shadow: 0 1px 2px rgba(60, 45, 25, 0.06);
}

.hall-search__icon {
  flex: 0 0 auto;
  font-size: 16px;
  color: var(--brand);
}

.hall-search__input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  font: inherit;
  // 16px 起步：iOS 聚焦时不会自动放大页面
  font-size: 16px;
  color: var(--ink);
  appearance: none;

  &::placeholder {
    font-size: 13px;
    color: var(--faint);
  }

  // 去掉 Safari 自带的清除按钮，统一用自己的清除交互
  &::-webkit-search-cancel-button,
  &::-webkit-search-decoration {
    display: none;
    appearance: none;
  }
}

.hall-search__clear {
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}

// 三个圆形快捷按钮：轻微背景色 + 图标，选中态填品牌色
.hall-search__quick {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
}

.quick-btn {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.74);
  color: var(--brand);
  font-size: 17px;
  cursor: pointer;
  transition: all var(--duration) var(--ease);

  &:active {
    transform: scale(0.94);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }

  &.is-active {
    border-color: var(--brand);
    background: var(--brand);
    color: #fff8ed;
    box-shadow: 0 4px 10px -5px rgba(138, 82, 34, 0.6);
  }
}

// 面板内唯一的滚动区域：overflow-y + overscroll-behavior: contain 切断滚动链，
// 滑到结果列表顶部 / 底部时不会再把手势传给背后的产品大厅（iOS 惯性滚动单独开启）
.hall-search__body {
  flex: 1;
  min-height: 0;
  padding: 0 14px 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 2px 6px;
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.section-count {
  color: var(--faint);
  font-variant-numeric: tabular-nums;
}

.panel-empty {
  padding: 26px 10px;
  text-align: center;
  font-size: 12px;
  color: var(--muted);
}

.panel-link {
  padding: 0 2px;
  border: none;
  background: transparent;
  font: inherit;
  color: var(--brand);
  text-decoration: underline;
  cursor: pointer;
}

.history-list,
.result-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

// 结果行的视觉在 SearchResultRow 里（与翻卡正面共用），这里只保留列表与历史行
.history-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 8px;
  border: none;
  border-radius: 10px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background var(--duration) var(--ease);

  &:active {
    background: var(--surface-2);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: -2px;
  }
}

.history-row {
  color: var(--ink-2);
  font-size: 13px;

  .van-icon {
    font-size: 15px;
    color: var(--faint);
  }
}

.history-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// 进场：遮罩淡入 + 面板从底部上滑；收起时原路返回
.hall-search-enter-active .hall-search__mask,
.hall-search-leave-active .hall-search__mask {
  transition: opacity 0.26s var(--ease);
}

.hall-search-enter-from .hall-search__mask,
.hall-search-leave-to .hall-search__mask {
  opacity: 0;
}

.hall-search-enter-active .hall-search__panel,
.hall-search-leave-active .hall-search__panel {
  transition: transform 0.3s cubic-bezier(0.22, 0.8, 0.24, 1);
}

.hall-search-enter-from .hall-search__panel,
.hall-search-leave-to .hall-search__panel {
  transform: translateY(100%);
}

// 桌面 / 宽屏：面板限宽居中，从底部弹出但不占满整行
@include desktop {
  .hall-search {
    align-items: center;
  }

  .hall-search__panel {
    width: min(640px, calc(100vw - 48px));
    height: auto;
    max-height: min(560px, calc(100dvh - 96px));
    margin-bottom: 48px;
    border: 1px solid var(--line);
    border-radius: 20px;
  }

  .hall-search__grabber {
    display: none;
  }
}
</style>
