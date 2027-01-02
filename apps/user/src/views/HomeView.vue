<template>
  <div
    ref="pageRef"
    class="home-page"
    :style="{ '--hall-sticky-top': stickyTop }"
  >
    <!-- 顶部主视觉：搜索 / 分类（吸顶，锚点定位时需减去其高度，避免分组标题被遮挡） -->
    <div
      ref="mastRef"
      class="home-mast"
    >
      <div class="mast-inner">
        <!-- 顶部搜索入口：仅桌面端（>=769px）渲染，点击唤起聚焦搜索面板；
             移动端搜索统一由底栏中间凸起的搜索 FAB 唤起同一个面板，这里不渲染按钮，
             避免留下「已隐藏但仍可 Tab 聚焦」的空入口 -->
        <div class="mast-top-row">
          <button
            v-if="isDesktopViewport"
            type="button"
            class="mast-search-trigger"
            aria-label="搜索产品"
            @click="openSearchPopup"
          >
            <van-icon name="search" />
            <span class="mast-search-trigger__text">搜索产品</span>
          </button>
          <UsageGuideButton v-bind="HOME_USAGE_GUIDE" />
        </div>

        <!-- 产品分类横向滚动：点击联动下方分组锚点，滚动时反向高亮 -->
        <CategoryList
          :categories="displayCategories"
          :active-category="activeCategory"
          @select="handleCategorySelect"
        />
        <!-- 分类加载失败：显式错误态与重试，不使用硬编码兜底分类 -->
        <div
          v-if="categoryError"
          class="category-error"
        >
          <span>分类加载失败</span>
          <button
            type="button"
            class="retry-link"
            @click="retryCategories"
          >
            重试
          </button>
        </div>
      </div>
    </div>

    <van-pull-refresh
      v-model="refreshing"
      @refresh="onRefresh"
    >
      <!-- 运营轮播：完全由后台配置。无配置不展示；加载失败给出可见的失败态与重试 -->
      <div
        v-if="bannerError"
        class="banner-error"
      >
        <span>轮播加载失败</span>
        <button
          type="button"
          class="retry-link"
          @click="retryBanners"
        >
          重试
        </button>
      </div>
      <div
        v-else-if="banners.length > 0"
        class="hall-banner"
      >
        <van-swipe
          class="banner-swipe"
          :autoplay="4500"
          :duration="450"
          :show-indicators="false"
          @change="bannerIndex = $event"
        >
          <van-swipe-item
            v-for="banner in banners"
            :key="banner.key"
          >
            <div
              class="banner-card"
              :class="{ 'is-clickable': banner.clickable }"
              :role="banner.clickable ? 'button' : undefined"
              :tabindex="banner.clickable ? 0 : undefined"
              @click="handleBannerClick(banner)"
              @keydown.enter="handleBannerClick(banner)"
            >
              <img
                class="banner-img"
                :src="banner.src"
                :alt="banner.alt"
              >
              <div
                v-if="banner.title"
                class="banner-overlay"
              >
                <span class="banner-title">{{ banner.title }}</span>
                <span class="banner-cta">{{ banner.cta }}</span>
              </div>
            </div>
          </van-swipe-item>
          <template #indicator>
            <span class="banner-indicator">{{ bannerIndex + 1 }} / {{ banners.length }}</span>
          </template>
        </van-swipe>
      </div>

      <!-- 我的排单：KTV 点歌式待做队列（原「我的收藏」轮播位），数据来自真实排单接口；
           访客 / 空队列 / 接口失败均有降级，收藏按钮与「只看收藏」筛选不受影响 -->
      <OrderQueue
        ref="orderQueueRef"
        :mask-price="priceHidden"
        @change="handleQueueChange"
      />

      <!-- 产品列表 -->
      <div class="product-list">
        <van-list
          v-model:loading="loading"
          :finished="finished"
          :finished-text="listError || loadMoreError ? '' : '没有更多了'"
          @load="loadProducts"
        >
          <!-- 列表加载失败：独立错误态，避免与「没有更多了」空态混淆 -->
          <div
            v-if="listError && products.length === 0"
            class="list-error"
          >
            <p>产品加载失败</p>
            <van-button
              size="small"
              type="primary"
              plain
              @click="retryLoad"
            >
              重新加载
            </van-button>
          </div>
          <!-- 列表头部工具条：收藏筛选 + 价格可见性开关（访客由服务端脱敏，不提供价格开关） -->
          <div
            v-if="products.length > 0"
            class="list-toolbar"
          >
            <span class="list-count">共 {{ displayedCount }} 件</span>
            <div class="toolbar-actions">
              <span
                v-if="guestPriceMasked"
                class="price-toggle-hint"
              >登录后查看价格</span>
              <button
                type="button"
                class="favorite-toggle"
                :aria-pressed="onlyFavorites"
                @click="handleToggleOnlyFavorites"
              >
                只看收藏
              </button>
              <button
                v-if="canToggle"
                type="button"
                class="price-toggle"
                :aria-pressed="priceHidden"
                @click="handleTogglePrice"
              >
                {{ priceHidden ? '显示价格' : '隐藏价格' }}
              </button>
              <button
                v-if="canToggle"
                type="button"
                class="prepay-toggle"
                :aria-pressed="prepayHidden"
                @click="handleTogglePrepay"
              >
                {{ prepayHidden ? '显示预付' : '隐藏预付' }}
              </button>
            </div>
          </div>
          <!-- 收藏筛选后无结果：与「产品加载失败」区分，避免误以为产品丢了 -->
          <div
            v-if="onlyFavorites && !loading && !listError && visibleProducts.length === 0"
            class="list-empty"
          >
            <p>还没有收藏的产品</p>
            <van-button
              size="small"
              type="primary"
              plain
              @click="handleToggleOnlyFavorites"
            >
              查看全部
            </van-button>
          </div>
          <!-- 按分类分组渲染，分组容器即锚点，供顶部分类标签联动定位 -->
          <section
            v-for="group in productGroups"
            :id="group.anchorId"
            :key="group.key"
            :data-category="group.key"
            class="product-group"
          >
            <h2 class="product-group__title">
              {{ group.name }}
            </h2>
            <div class="product-grid">
              <ProductCard
                v-for="product in group.products"
                :key="product.id"
                :product="product"
                :data-product-id="product.id"
                :class="{ 'is-flip-source': flipHallProduct?.id === product.id }"
                :category-name="getCategoryName(product.category, product.categoryNameSnapshot)"
                :mask-price="priceHidden"
                :mask-prepay="prepayHidden"
                :queue-position="queuePositions[product.id]"
                @click="handleCardClick"
                @toggle-favorite="toggleFavorite"
                @add-to-queue="handleAddToQueue"
              />
            </div>
          </section>
          <!-- 追加分页失败：只在已有数据时出现在列表尾部，点击重试同一页 -->
          <div
            v-if="loadMoreError"
            class="list-error list-error--more"
          >
            <p>加载失败</p>
            <van-button
              size="small"
              type="primary"
              plain
              @click="retryLoadMore"
            >
              点击重试
            </van-button>
          </div>
        </van-list>
      </div>
    </van-pull-refresh>

    <!-- 翻卡：移动端点击产品卡片后，卡片绕竖轴翻成产品详情背面；返回即翻回原位置 -->
    <ProductCardFlip
      v-if="flipProduct"
      :product="flipProduct"
      :origin="flipOrigin"
      :closing="flipClosing"
      :opaque-backdrop="flipSource === 'search'"
      @close="requestFlipClose"
      @closed="handleFlipClosed"
    >
      <!-- 正面按来源给：大厅网格卡片 / 搜索结果卡片，都与被点的那张完全一致 -->
      <template #front>
        <SearchResultRow
          v-if="flipSearchProduct"
          :product="flipSearchProduct"
          :mask-price="priceHidden"
        />
        <ProductCard
          v-else-if="flipHallProduct"
          :product="flipHallProduct"
          :category-name="getCategoryName(flipHallProduct.category, flipHallProduct.categoryNameSnapshot)"
          :mask-price="priceHidden"
          :mask-prepay="prepayHidden"
        />
      </template>
    </ProductCardFlip>

    <!-- 聚焦搜索面板：从底部上滑的半屏毛玻璃面板，关闭后回到大厅原页面 -->
    <SearchPanel
      :show="searchVisible"
      :mask-price="priceHidden"
      :hidden="flipHidesSearchPanel"
      @update:show="handleSearchPanelShow"
      @select-product="handleSearchSelect"
      @queue-change="handleSearchQueueChange"
    />
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRouter, useRoute, type LocationQuery, type LocationQueryRaw } from 'vue-router'
import { get, post, del } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { CartItem, DispatchChangeTag, Product } from '@promo/shared/types'
import { showToast, showConfirmDialog } from 'vant'
import ProductCard from '../components/ProductCard.vue'
import ProductCardFlip, { type CardFlipOrigin } from '../components/ProductCardFlip.vue'
import CategoryList from '../components/CategoryList.vue'
import UsageGuideButton from '../components/UsageGuideButton.vue'
import SearchPanel, { type SearchSelectPayload } from '../components/SearchPanel.vue'
import SearchResultRow, { type PanelProduct } from '../components/SearchResultRow.vue'
import OrderQueue from '../components/OrderQueue.vue'
import { HOME_USAGE_GUIDE } from '../components/usageGuides'
import { useUser } from '../composables/useLocalStorage'
import { usePriceVisibility } from '../composables/usePriceVisibility'
import { useProductCategories, resolveCategoryGroupKey } from '../composables/useProductCategories'
import { useCategoryAnchor } from '../composables/useCategoryAnchor'
import { usePromoBanners, type HomeBannerItem } from '../composables/usePromoBanners'
import { useHallSearch } from '../composables/useHallSearch'

/**
 * 路由实例
 */
const router = useRouter()
const route = useRoute()

/**
 * 用户信息 composable
 */
const { getUserId } = useUser()

/**
 * 产品分类 composable
 */
const { categoryGroups, getCategoryName, fetchCategories, loadError: categoryError } = useProductCategories()

/**
 * 显示的分类：接口二级分类动态归并为六组，「全部」固定在前
 */
const displayCategories = computed(() =>
  categoryGroups.value.map(group => ({
    id: group.key,
    name: group.name,
    value: group.key,
  }))
)

/**
 * 页面根节点与吸顶头部：供分类锚点联动查找滚动容器、计算遮挡高度
 */
const pageRef = ref<HTMLElement | null>(null)
const mastRef = ref<HTMLElement | null>(null)

/**
 * 顶部搜索入口的显示档位
 *
 * 断点与样式侧 @include desktop（min-width: 769px，见 styles/variables.scss）保持同一口径：
 * 桌面端保留顶部搜索入口；移动端搜索统一由底栏中间的搜索 FAB 唤起同一搜索面板，
 * 顶部入口直接不渲染，而不是视觉隐藏（避免残留一个可 Tab 聚焦的空入口）。
 */
const DESKTOP_VIEWPORT_QUERY = '(min-width: 769px)'
const isDesktopViewport = ref(false)
let desktopViewportQuery: MediaQueryList | null = null

/**
 * 同步视口档位：初始与 change 事件共用一套取值逻辑
 */
const syncDesktopViewport = (event?: MediaQueryListEvent): void => {
  isDesktopViewport.value = event ? event.matches : desktopViewportQuery?.matches === true
}

/**
 * 分类锚点联动：点击标签平滑滚动到分组，滚动时反向高亮标签
 */
const {
  activeKey: activeCategory,
  stickyTop,
  scrollToCategory,
  scrollToTop,
  refreshActive,
} = useCategoryAnchor({ root: pageRef, header: mastRef })

/**
 * 聚焦搜索面板：开关状态与底栏中间的搜索键共用（模块级状态）
 * openSearchPopup / closeSearchPopup 在开关面板的同时冻结 / 恢复背景滚动，
 * 移动端在面板内上下滑动时，背后的产品大厅不再跟着滚（滚动穿透）
 */
const { visible: searchVisible, open: openSearchPopup, close: closeSearchPopup } = useHallSearch()

/**
 * 面板自身的关闭（遮罩点击 / Esc / 软键盘搜索键）统一走 closeSearchPopup，
 * 不能直接写 searchVisible，否则背景滚动位置无法还原
 */
const handleSearchPanelShow = (value: boolean) => {
  if (value) {
    openSearchPopup()
    return
  }
  closeSearchPopup()
}

/**
 * 大厅轮播：数据完全来自后台「首页轮播」，空列表不展示轮播区
 */
const { banners, error: bannerError, loadBanners } = usePromoBanners()

/**
 * 轮播点击：意见反馈直达反馈页，攻略跳详情页，外链整页跳转；不可点击配置不响应
 */
const handleBannerClick = (banner: HomeBannerItem) => {
  if (!banner.clickable) return
  if (banner.isFeedback) {
    router.push({ name: 'Feedback' })
    return
  }
  if (banner.materialId) {
    router.push({ name: 'GuideDetail', params: { id: banner.materialId } })
    return
  }
  if (banner.linkUrl) {
    window.location.href = banner.linkUrl
  }
}

/**
 * 当前轮播下标（用于「1 / N」页码指示）
 */
const bannerIndex = ref(0)

/** 轮播数据变化（重试/刷新）后回到第一张，避免下标越界 */
watch(banners, () => {
  bannerIndex.value = 0
})

/** 轮播加载失败重试 */
const retryBanners = () => {
  void loadBanners()
}

onMounted(() => {
  void loadBanners()
  // 顶部搜索入口按现有 769px 断点只在桌面端渲染：无 matchMedia（老内核）时按移动端处理
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
  desktopViewportQuery = window.matchMedia(DESKTOP_VIEWPORT_QUERY)
  syncDesktopViewport()
  desktopViewportQuery.addEventListener?.('change', syncDesktopViewport)
})

onBeforeUnmount(() => {
  // 离开大厅时收起面板：返回大厅不应残留上次的搜索态（背景滚动同时解冻）
  closeSearchPopup()
  desktopViewportQuery?.removeEventListener?.('change', syncDesktopViewport)
  desktopViewportQuery = null
})

/**
 * 首页产品项（在 Product 基础上附加本地展示状态）
 * 访客脱敏时服务端返回 price=null + priceMasked=true
 */
type HomeProduct = Omit<Product, 'price' | 'originalPrice'> & {
  price: number | null
  originalPrice?: number | null
  priceMasked?: boolean
  cover?: string
  inCart?: boolean
  /** 服务端按派单批次下发的变更水印标签（无变更不下发） */
  dispatchTag?: DispatchChangeTag
  /** 对应的购物车条目 id：取消收藏（DELETE /cart/:id）时凭此定位 */
  cartItemId?: string
}

/**
 * 产品列表数据
 */
const products = ref<HomeProduct[]>([])

/**
 * 只看收藏：纯前端过滤，只隐藏当前已加载数据里未收藏的产品
 * （分组渲染、锚点联动、分页加载逻辑保持不变，关闭即恢复全部）
 */
const onlyFavorites = ref(false)

/**
 * 实际展示的产品：收藏筛选开启时只保留已收藏项
 * 收藏态来自每次加载产品后同步的 GET /cart（inCart / cartItemId），不额外预取
 */
const visibleProducts = computed(() =>
  onlyFavorites.value ? products.value.filter(product => product.inCart) : products.value
)

/**
 * 分组后的产品列表：按分类展示顺序归并，「全部」不单独成组
 * 分组容器即滚动锚点，id 形如 category-限三
 */
const productGroups = computed(() => {
  const groups = categoryGroups.value
    .filter(group => group.key !== 'all')
    .map(group => ({
      key: group.key,
      name: group.name,
      anchorId: `category-${group.name}`,
      products: [] as HomeProduct[],
    }))
  const groupByKey = new Map(groups.map(group => [group.key, group]))
  visibleProducts.value.forEach((product) => {
    // 分类名优先取产品快照，快照缺失时回落到分类接口数据
    const name = getCategoryName(product.category, product.categoryNameSnapshot)
    groupByKey.get(resolveCategoryGroupKey(name))?.products.push(product)
  })
  // 空分类不渲染容器，避免出现无内容的锚点
  return groups.filter(group => group.products.length > 0)
})

// 分组内容变化（首屏、翻页、搜索）后按当前滚动位置校正高亮
watch(productGroups, () => refreshActive(), { flush: 'post' })

/**
 * 产品总数（展示用，来自 /products 的 total）
 */
const totalCount = ref(0)

/**
 * 工具条上的件数：收藏筛选下按实际展示条数计，避免显示全量总数
 */
const displayedCount = computed(() =>
  onlyFavorites.value ? visibleProducts.value.length : totalCount.value
)

/**
 * 手动隐藏价格 / 预付比例：按账号存服务端，可各自独立切换
 */
const {
  priceHidden,
  prepayHidden,
  canToggle,
  setHidden,
  setPrepayHidden,
  load: loadPriceVisibility,
} = usePriceVisibility()

/**
 * 访客脱敏：服务端已在响应中标记价格不可见
 */
const guestPriceMasked = computed(() => products.value.some(product => product.priceMasked === true))

/**
 * 切换价格可见性：以服务端回显为准，成功后才提示，避免按钮状态与实际价格不一致
 */
const handleTogglePrice = async () => {
  const next = !priceHidden.value
  // 仅在切换到「隐藏」时二次确认，恢复显示直接生效
  if (next) {
    const confirmed = await showConfirmDialog({
      title: '隐藏价格',
      message: [
        '隐藏后：',
        '1. 产品大厅列表价格变为遮挡',
        '2. 产品详情页价格遮挡',
        '3. 收藏页价格遮挡',
        '4. 你的佣金、收益金额不受影响',
        '5. 设置跟随账号，换设备登录状态一致'
      ].join('\n'),
      messageAlign: 'left',
      confirmButtonText: '确认隐藏',
      cancelButtonText: '取消',
      teleport: 'body'
    })
      .then(() => true)
      .catch(() => false)
    if (!confirmed) return
  }
  const saved = await setHidden(next)
  if (!saved) {
    showToast('设置失败，请稍后重试')
    return
  }
  showToast(next ? '价格已隐藏，可在列表上方恢复' : '价格已显示')
}

/**
 * 切换预付比例显隐：只影响产品大厅卡片上的预付比例（飘带），
 * 价格、名称、分类等其它信息不受影响，详情页与收藏页也不跟随。
 * 与价格开关共用一个偏好接口，成功后才提示，避免按钮状态与卡片不一致。
 */
const handleTogglePrepay = async () => {
  const next = !prepayHidden.value
  const saved = await setPrepayHidden(next)
  if (!saved) {
    showToast('设置失败，请稍后重试')
    return
  }
  showToast(next ? '预付比例已隐藏，可在列表上方恢复' : '预付比例已显示')
}

/**
 * 只看收藏开关：登录用户本地过滤已加载数据；访客提示登录，不展示空列表
 */
const handleToggleOnlyFavorites = () => {
  if (!onlyFavorites.value && !localStorage.getItem('user_token')) {
    showConfirmDialog({
      title: '提示',
      message: '登录后可筛选自己收藏的产品',
      confirmButtonText: '去登录',
      cancelButtonText: '随便逛逛',
      teleport: 'body'
    })
      .then(() => {
        router.push('/login')
      })
      .catch(() => {})
    return
  }
  onlyFavorites.value = !onlyFavorites.value
}

/**
 * 加载状态
 */
const loading = ref(false)
const finished = ref(false)
/**
 * 列表加载失败状态：用于呈现独立错误态，避免伪装成空列表
 */
const listError = ref(false)

/**
 * 追加分页失败状态：列表尾部提供可点击重试，避免静默截断并伪装成「没有更多了」
 */
const loadMoreError = ref(false)

/**
 * 下拉刷新状态
 */
const refreshing = ref(false)

/**
 * 请求序号：搜索/下拉刷新时自增，用于丢弃过期响应
 */
let querySeq = 0

/**
 * 进行中的请求数量：分页追加时若有请求未完成则忽略，避免重复请求叠加
 */
let inFlightCount = 0

/**
 * 分页
 *
 * 每页条数取 30：大厅按分类分组展示，而服务端按创建时间倒序返回，
 * 同一分类的产品可能被页边界切开（线上实测：pageSize=10 时「综合」2 件中的 1 件落在第 2 页，
 * 首屏该组只画 1 张，滚动加载下一页才补齐）。首屏一页取够，分组才能一次成型。
 * 超过一页仍按原有滚动分页追加（后端单页上限 100）。
 */
const page = ref(1)
const pageSize = 30

/**
 * 加载产品列表
 * @param replace 为 true 时整体替换列表（下拉刷新、搜索）
 * @returns 请求是否成功（分页追加时若有请求进行中则跳过，避免重复请求）
 */
const loadProducts = async (replace = false): Promise<boolean> => {
  // 价格可见性取到值后这里立即返回；仍处于 pending（首屏失败等）时借列表加载重试一次
  void loadPriceVisibility()
  // 追加失败后等待用户点击重试：阻止 van-list 自动重复触发，避免失败请求循环
  if (!replace && loadMoreError.value) {
    loading.value = false
    return false
  }
  // 分页追加请求：已有请求未完成时忽略；首屏/刷新/搜索需要覆盖旧结果，允许并发发起
  if (!replace && inFlightCount > 0) {
    return true
  }
  if (replace) {
    querySeq += 1
  }
  const seq = querySeq
  inFlightCount += 1
  try {
    // 分类标签只做锚点联动，不参与服务端筛选：一次拉取全部分类再按分组展示
    // 关键词搜索已收进聚焦搜索面板，大厅列表始终是全量数据
    const res = await get<{ list: HomeProduct[]; total: number }>('/products', {
      page: page.value,
      pageSize,
    })
    // 请求期间切换了搜索或再次刷新，丢弃过期响应
    if (seq !== querySeq) {
      return true
    }
    listError.value = false
    loadMoreError.value = false
    const { list, total } = res.data
    totalCount.value = total
    // 检查产品在购物车中的状态
    const newProducts = list.map((p) => ({
      ...p,
      cover: p.coverImage || '',
      inCart: p.inCart || false
    }))

    if (replace) {
      // 下拉刷新：成功后整体替换列表，失败时由调用方保留原有数据
      products.value = newProducts
      page.value = 2
      finished.value = products.value.length >= total
      if (getUserId()) {
        await checkCartStatus()
      }
      return true
    }

    // 追加本页后按追加结果判断是否还有下一页：
    // 旧逻辑在 total 恰为 pageSize 整数倍时会多发一次空页请求
    products.value.push(...newProducts)
    page.value++
    if (newProducts.length === 0 || products.value.length >= total) {
      finished.value = true
    }

    // 收藏状态必须对「每一页」同步：产品列表按页追加，只在第一页同步会让
    // 第 2 页起（第 11 条及以后）的产品停留在服务端真实收藏态之外——图标显示空心，
    // 点击时后端却判定「已在购物车中」，既取消不掉也收藏不了。
    if (newProducts.length > 0 && getUserId()) {
      await checkCartStatus()
    }
    return true
  } catch (error) {
    // 过期请求的失败不打扰用户
    if (seq !== querySeq) {
      return true
    }
    logger.error('[HomeView] 加载产品失败:', error)
    // 首屏/刷新且无任何数据时进入错误态，由用户主动重试
    if (products.value.length === 0) {
      listError.value = true
    } else if (!replace) {
      // 追加失败：保留已有数据，尾部给出可点击重试，不能置 finished 伪装成「没有更多了」
      loadMoreError.value = true
    }
    return false
  } finally {
    inFlightCount -= 1
    if (inFlightCount === 0) {
      loading.value = false
    }
  }
}

/**
 * 检查产品在购物车中的状态（双向同步：收藏/取消收藏后刷新都以服务端为准）
 */
const checkCartStatus = async () => {
  const userId = getUserId()
  if (!userId) return

  try {
    const res = await get<CartItem[]>('/cart', { userId })
    if (res.code === 0 && res.data) {
      const cartItemIdByProductId = new Map(res.data.map((item) => [item.productId, item.id]))
      products.value.forEach(p => {
        const cartItemId = cartItemIdByProductId.get(p.id)
        p.inCart = !!cartItemId
        p.cartItemId = cartItemId
      })
    }
  } catch (error) {
    logger.error('[HomeView] 检查购物车状态失败:', error)
  }
}

/**
 * 重置分页并重新加载第一页（搜索后使用）
 */
const reloadProducts = async () => {
  products.value = []
  page.value = 1
  finished.value = false
  listError.value = false
  loadMoreError.value = false
  await loadProducts(true)
}

/**
 * 列表错误态重试
 */
const retryLoad = () => reloadProducts()

/**
 * 追加分页失败重试：失败时页码未推进，重试请求同一页
 */
const retryLoadMore = async () => {
  loadMoreError.value = false
  await loadProducts()
}

/**
 * 分类加载失败重试：成功后分组名称按最新分类归并（列表本身不再按分类筛选）
 */
const retryCategories = async () => {
  const success = await fetchCategories()
  if (!success) {
    showToast('分类加载失败，请稍后重试')
  }
}

/**
 * 选择分类：锚点联动，平滑滚动到对应分组；「全部」回到页面顶部
 */
const handleCategorySelect = (categoryId: string) => {
  if (categoryId === 'all') {
    scrollToTop()
    return
  }
  // 分类未加载成功时无法归并出分组，提示先重试分类
  if (categoryError.value) {
    showToast('分类加载失败，请先点击重试')
    return
  }
  // 该分类下暂无产品（没有对应分组容器）：不报错，只给出轻提示
  if (!scrollToCategory(categoryId)) {
    showToast('该分类暂无产品')
  }
}

/**
 * 面板里选中产品
 * 移动端登录用户：面板保持打开（仅让位隐藏），搜索结果卡片原位翻卡；
 * 桌面端与访客：保持原行为（先收起面板，再按大厅规则进入详情 / 引导登录）
 */
const handleSearchSelect = (payload: SearchSelectPayload) => {
  if (isDesktopViewport.value || !localStorage.getItem('user_token') || !payload.product) {
    closeSearchPopup()
    goToDetail(payload)
    return
  }
  openSearchFlip(payload)
}

/**
 * 跳转产品详情
 * 访客模式：不进入详情页，弹窗引导登录（做单业绩归属登录者）
 */
const goToDetail = (product: { id: string }) => {
  const loggedIn = !!localStorage.getItem('user_token')
  if (loggedIn) {
    router.push(`/product/${product.id}`)
    return
  }
  showConfirmDialog({
    title: '访客模式',
    message: '登录后做单或分享给兼职做单，业绩归属您',
    confirmButtonText: '去登录',
    cancelButtonText: '随便逛逛'
  })
    .then(() => {
      router.push('/login')
    })
    .catch(() => {})
}

// ============ 翻卡：移动端把卡片翻成详情背面 ============

/** 翻卡状态在 URL 上的参数名：一条记录对应一次翻卡，返回键/系统手势即翻回正面 */
const FLIP_QUERY_KEY = 'card'

/** 卡片来源：大厅网格 / 搜索面板结果（决定正面渲染与面板是否让位） */
const flipSource = ref<'hall' | 'search'>('hall')
/** 大厅网格里被翻开的卡片 */
const flipHallProduct = ref<HomeProduct | null>(null)
/** 搜索结果里被翻开的卡片 */
const flipSearchProduct = ref<PanelProduct | null>(null)
/** 当前翻开的卡片（null 表示正面朝上） */
const flipProduct = computed(
  () => flipHallProduct.value ?? flipSearchProduct.value ?? null
)
/** 卡片在视口中的起始矩形：正面从这里起翻，翻回时回到这里 */
const flipOrigin = ref<CardFlipOrigin | null>(null)
/** 已开始翻回正面：等翻卡组件播完收起动画再卸载 */
const flipClosing = ref(false)
/**
 * 搜索面板让位：翻卡时面板仍是「打开」状态（关键词、结果、滚动位置全保留），
 * 只做视觉隐藏 —— 面板层级 2200 高于翻卡覆盖层，不隐藏就会盖住详情
 */
const flipHidesSearchPanel = computed(() => !!flipProduct.value && flipSource.value === 'search')

/** 去掉翻卡参数后的 query：直链进入等无法后退的场景原地清理，不新增历史记录 */
const stripFlipQuery = (query: LocationQuery): LocationQueryRaw => {
  const next: LocationQueryRaw = { ...query }
  delete next[FLIP_QUERY_KEY]
  return next
}

/** 取卡片在视口中的矩形：翻卡正面必须与大厅里的卡片严丝合缝地重合 */
const measureCard = (productId: string): CardFlipOrigin | null => {
  const root = pageRef.value
  if (!root) return null
  const node = Array.from(root.querySelectorAll<HTMLElement>('[data-product-id]'))
    .find(item => item.dataset.productId === productId)
  if (!node) return null
  const rect = node.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

/**
 * 历史里是否还有可后退的记录。
 * vue-router 的 history.state.back 为空表示当前就是站点内的第一条记录，
 * 此时不能 back()（会直接退出站点），改为原地清理参数。
 */
const canGoBack = (): boolean => {
  const state = window.history.state as { back?: string | null } | null
  return !!state?.back
}

/**
 * 压入一条翻卡历史记录：一条记录对应一次翻卡，
 * 返回键 / 系统返回手势天然对应「翻回正面」，大厅与面板都不会被卸载重建
 */
const pushFlipHistory = (productId: string): void => {
  void Promise.resolve(
    router.push({ path: route.path, query: { ...route.query, [FLIP_QUERY_KEY]: productId } })
  ).catch(() => {})
}

/** 打开翻卡：大厅网格卡片，位置从卡片自身量出来 */
const openFlip = (product: HomeProduct): void => {
  if (flipProduct.value || flipClosing.value) return
  flipSource.value = 'hall'
  flipOrigin.value = measureCard(product.id)
  flipHallProduct.value = product
  pushFlipHistory(product.id)
}

/**
 * 打开翻卡：搜索结果卡片
 * 位置与产品数据都由搜索面板给出；面板保持挂载（仅隐藏），翻回后关键词、
 * 结果列表、面板与列表滚动位置原样恢复
 */
const openSearchFlip = (payload: SearchSelectPayload): void => {
  if (flipProduct.value || flipClosing.value || !payload.product) return
  flipSource.value = 'search'
  flipOrigin.value = payload.origin ?? null
  flipSearchProduct.value = payload.product
  pushFlipHistory(payload.id)
}

/** 请求翻回正面：先播收起动画，历史记录在这里一并消费掉 */
const requestFlipClose = (): void => {
  if (!flipProduct.value || flipClosing.value) return
  flipClosing.value = true
  if (typeof route.query[FLIP_QUERY_KEY] !== 'string') return
  if (canGoBack()) {
    router.back()
    return
  }
  void Promise.resolve(
    router.replace({ path: route.path, query: stripFlipQuery(route.query) })
  ).catch(() => {})
}

/** 收起动画结束：卸载翻卡，来源卡片恢复显示（大厅卡片 / 搜索面板），停留在原位置 */
const handleFlipClosed = (): void => {
  flipHallProduct.value = null
  flipSearchProduct.value = null
  flipOrigin.value = null
  flipClosing.value = false
}

/**
 * 按 URL 上的翻卡参数同步状态：
 * 系统返回手势、浏览器前进后退都只改 URL，这里负责翻回或重新翻开
 */
const syncFlipFromQuery = (): void => {
  const cardId = typeof route.query[FLIP_QUERY_KEY] === 'string' ? route.query[FLIP_QUERY_KEY] : ''
  if (!cardId) {
    if (flipProduct.value && !flipClosing.value) flipClosing.value = true
    return
  }
  if (flipProduct.value) return
  const target = products.value.find(item => item.id === cardId)
  if (!target) {
    // 列表已就绪却没有该产品（已下架/已删除，或来自搜索面板的历史记录）：
    // 原地清掉参数，不留下一条空记录
    if (!loading.value && products.value.length > 0) {
      void Promise.resolve(
        router.replace({ path: route.path, query: stripFlipQuery(route.query) })
      ).catch(() => {})
    }
    return
  }
  // 历史前进 / 直链进入：拿不到卡片位置，按视口中心起翻
  flipSource.value = 'hall'
  flipOrigin.value = null
  flipHallProduct.value = target
}

watch(() => route.query[FLIP_QUERY_KEY], syncFlipFromQuery, { immediate: true })
// 首屏列表晚于 URL 就绪（直链 ?card=xxx）：列表到达后再同步一次
watch(() => products.value.length, syncFlipFromQuery)

/**
 * 点击大厅卡片
 * 移动端：原地翻卡；桌面端（>=769px）：保持原有的整页跳转详情
 * 访客一律走 goToDetail 的登录引导，不进入翻卡
 */
const handleCardClick = (product: HomeProduct) => {
  if (!localStorage.getItem('user_token') || isDesktopViewport.value) {
    goToDetail(product)
    return
  }
  openFlip(product)
}

/** 收藏切换防重入：同一产品请求未返回前忽略重复点击，避免并发产生重复收藏/删错 */
const togglingFavoriteIds = new Set<string>()

/**
 * 我的排单：加载逻辑在组件内，页面只在需要时（下拉刷新、加入排单后）触发重载
 */
const orderQueueRef = ref<{ load: () => Promise<boolean> } | null>(null)

/**
 * 队列位次：productId → 1 起的序号，由 OrderQueue 在每次队列变化后下发，
 * 下方产品卡片据此把「排单」按钮换成序号（①②③）
 */
const queuePositions = ref<Record<string, number>>({})

const handleQueueChange = (positions: Record<string, number>) => {
  queuePositions.value = positions
}

/** 加入排单防重入：同一产品请求未返回前忽略重复点击（长按可能连续触发） */
const addingQueueIds = new Set<string>()

/**
 * 加入排单：已在队列中的产品直接提示位次，不再请求；
 * 成功后重新拉取队列，序号以服务端为准（与「已在队列显示序号」同一数据源）
 */
const handleAddToQueue = async (product: HomeProduct) => {
  const userId = getUserId()
  if (!userId) {
    showConfirmDialog({
      title: '提示',
      message: '访客模式不支持此功能，请登录后使用',
      confirmButtonText: '我知道了',
      teleport: 'body',
    })
      .catch(() => {})
    return
  }
  const position = queuePositions.value[product.id]
  if (position) {
    showToast(`已在排单第 ${position} 位`)
    return
  }
  if (addingQueueIds.has(product.id)) return
  addingQueueIds.add(product.id)
  try {
    const res = await post<{ id: string }>('/queue', { productId: product.id })
    if (res.code !== 0) {
      showToast(res.message || '加入排单失败')
      return
    }
    showToast('已加入排单')
    await orderQueueRef.value?.load()
  } catch (error) {
    logger.error('[HomeView] 加入排单失败:', error)
    showToast(getErrorMessage(error, '加入排单失败'))
  } finally {
    addingQueueIds.delete(product.id)
  }
}

/**
 * 搜索面板内加入排单成功：按既有范式重载队列。
 * 队列每次变化都会下发最新位次，排单区与大厅卡片的序号随之同步。
 */
const handleSearchQueueChange = () => {
  void orderQueueRef.value?.load()
}

/**
 * 收藏 / 取消收藏切换：已收藏时凭购物车条目 id 调用 DELETE /cart/:id
 */
const toggleFavorite = async (product: HomeProduct) => {
  const userId = getUserId()
  if (!userId) {
    const guestDialogOptions = {
      title: '提示',
      message: '访客模式不支持此功能，请登录后使用',
      confirmButtonText: '我知道了',
      teleport: 'body',
      safeAreaInsetBottom: true,
    }
    showConfirmDialog(guestDialogOptions)
    return
  }
  if (togglingFavoriteIds.has(product.id)) return
  togglingFavoriteIds.add(product.id)
  try {
    if (product.inCart) {
      // 取消收藏：条目 id 正常由 checkCartStatus / 收藏响应写入；
      // 缺失时（旧会话兜底）先向服务端同步一次再删
      if (!product.cartItemId) {
        await checkCartStatus()
      }
      if (!product.cartItemId) {
        showToast('操作失败，请刷新后重试')
        return
      }
      const res = await del(`/cart/${product.cartItemId}`)
      if (res.code === 0) {
        showToast('已取消收藏')
        product.inCart = false
        product.cartItemId = undefined
      } else {
        showToast(res.message || '取消收藏失败')
      }
      return
    }
    const res = await post<{ id: string }>('/cart', {
      userId,
      managerId: product.managerId || '',
      productId: product.id,
      productName: product.title || '',
      productPrice: product.price || 0,
      coverImage: product.coverImage || '',
      optionLabel: '',
      redirectUrl: ''
    })
    if (res.code === 0) {
      showToast('已收藏')
      product.inCart = true
      product.cartItemId = res.data?.id
    } else {
      showToast(res.message || '加入失败')
    }
  } catch (error) {
    logger.error('[HomeView] 收藏切换失败:', error)
    showToast(getErrorMessage(error, '操作失败'))
  } finally {
    togglingFavoriteIds.delete(product.id)
  }
}

/**
 * 下拉刷新：重新请求第一页数据，失败时保留已展示的数据
 */
const onRefresh = async () => {
  const prevPage = page.value
  const prevFinished = finished.value
  page.value = 1
  // 产品列表、分类、轮播与我的排单同时重新请求
  const [success] = await Promise.all([
    loadProducts(true),
    fetchCategories(),
    loadBanners(),
    orderQueueRef.value?.load() ?? Promise.resolve(true),
  ])
  if (!success) {
    // 刷新失败：回退分页状态，保留当前列表，并给出可见提示
    page.value = prevPage
    finished.value = prevFinished
    showToast('刷新失败，请稍后重试')
  }
  refreshing.value = false
}
</script>

<style scoped lang="scss">
.home-page {
  min-height: 100%;
  background-color: var(--paper);
}

// 分类/列表加载失败态
.category-error {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--mast-muted);
}

.retry-link {
  padding: 0;
  border: none;
  background: transparent;
  font-size: 12px;
  color: var(--mast-ink);
  text-decoration: underline;
}

.list-error {
  padding: 40px 16px;
  text-align: center;

  p {
    margin-bottom: 12px;
    font-size: 14px;
    color: var(--ink-2);
  }
}

.list-error--more {
  padding: 20px 16px;
}

// 浅色主视觉：吸顶固定，分类标签随页面滚动始终可点；锚点定位需减掉它的高度
// 层级高于吸顶的分组标题（10）：分组切换时旧标题被上推，从头部下方滑出而不是盖住头部
.home-mast {
  position: sticky;
  top: 0;
  z-index: 20;
  // 与产品卡片同为合成层，避免 iOS Safari 里已提层的卡片盖住吸顶头部
  -webkit-transform: translateZ(0);
  transform: translateZ(0);
  overflow: hidden;
  padding: 14px 14px 10px;
  background: var(--mast);
  border-bottom: 1px solid var(--mast-bottom);
  color: var(--mast-ink);

  &::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: repeating-linear-gradient(
      96deg,
      var(--stripe) 0 1px,
      transparent 1px 7px
    );
  }
}

.mast-inner {
  position: relative;
  z-index: 1;
}

// 搜索框与右上角使用说明图标同一行，留出明确间距；
// 移动端顶部搜索入口不渲染，行内只剩使用说明图标：靠右对齐、行高随图标收窄，
// 顶部区域按内容自然收拢，不会留下搜索框位置的空档
.mast-top-row {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
}

// 搜索入口与右上角使用说明图标同一行，留出明确间距；
// 入口本身只是触发器，真正的搜索在其中弹出的聚焦搜索面板里完成
.mast-search-trigger {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 7px;
  min-width: 0;
  height: 38px;
  padding: 0 12px;
  border: 1px solid var(--mast-search-line);
  border-radius: 10px;
  background: var(--mast-search-bg);
  font: inherit;
  font-size: 11.5px;
  text-align: left;
  color: var(--mast-muted);
  cursor: pointer;
  transition: all var(--duration) var(--ease);

  .van-icon {
    flex: 0 0 auto;
    font-size: 15px;
    color: var(--brand);
  }

  &:active {
    transform: scale(0.99);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

.mast-search-trigger__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hall-banner {
  padding: 10px 14px 0;
}

// 轮播加载失败态：与分类失败态一致的轻量提示，不占满屏
.banner-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px 0;
  font-size: 12px;
  color: var(--ink-2);
}

.banner-swipe {
  position: relative;
  aspect-ratio: 2 / 1;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  overflow: hidden;
  background: var(--surface-2);
  // 长按屏蔽 iOS 系统「保存图片/复制图片」菜单与选中高亮；
  // 写在容器上即可继承到 img 与文案，滑动与点击跳转不受影响
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
}

.banner-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  // 兜底：部分内核长按 img 直接触发图片菜单，不吃容器继承
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
  -webkit-user-drag: none;
}

.banner-card {
  position: relative;
  width: 100%;
  height: 100%;
}

.banner-card.is-clickable {
  cursor: pointer;
}

.banner-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 2px;
  padding: 12px 14px;
  // 左侧压暗保证白字可读，右侧保持底图干净
  background: linear-gradient(100deg, rgba(32, 22, 12, 0.55) 0%, rgba(32, 22, 12, 0.2) 46%, rgba(32, 22, 12, 0) 72%);
  color: #fff;
  pointer-events: none;
}

.banner-title {
  max-width: 62%;
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
  letter-spacing: 0.02em;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.28);
}

.banner-cta {
  font-size: 11px;
  line-height: 16px;
  opacity: 0.88;
  letter-spacing: 0.06em;
}

.banner-indicator {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 2px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.82);
  color: var(--ink-2);
  font-size: 10px;
  line-height: 15px;
  letter-spacing: 0.04em;
  font-variant-numeric: tabular-nums;
}

.product-list {
  padding: 12px 14px;
}

// Vant 下拉刷新容器默认 overflow: hidden，会把内部分组标题的 sticky 限制在自身盒子里（等于不吸顶）；
// overflow: clip 保留同样的裁剪效果但不建立滚动容器，标题才能相对页面滚动容器吸顶
// （旧内核不支持 clip 时该声明失效，自动退化为原来的随页滚动）
:deep(.van-pull-refresh) {
  overflow: clip;
}

// 列表头部工具条：左侧总数，右侧收藏筛选与价格可见性开关
.list-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 26px;
  margin-bottom: 8px;
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.list-count {
  font-size: 11px;
  color: var(--faint);
  letter-spacing: 0.04em;
  font-variant-numeric: tabular-nums;
}

// 收藏筛选、价格开关与预付开关共用同一套标签形态，只差一个语义化的类名
.price-toggle,
.prepay-toggle,
.favorite-toggle {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface);
  color: var(--ink-2);
  font-size: 11px;
  line-height: 1.3;
  cursor: pointer;
  transition: all var(--duration) var(--ease);

  &[aria-pressed='true'] {
    color: var(--brand);
    border-color: var(--brand);
    background: var(--surface-2);
  }

  &:active {
    transform: scale(0.96);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

// 收藏筛选后无结果：轻量提示，不占满屏
.list-empty {
  padding: 40px 16px;
  text-align: center;

  p {
    margin-bottom: 12px;
    font-size: 14px;
    color: var(--ink-2);
  }
}

.price-toggle-hint {
  font-size: 11px;
  color: var(--faint);
}

// 分类分组：每组一个锚点容器，组标题作为定位后的视觉落点
// 组间距加大，配合标题自身的「分组条」底色，滑动时组与组的分界更明确
.product-group + .product-group {
  margin-top: 22px;
}

// 分组条：浅底 + 上下内边距 + 底部细线，与下方白色产品卡片形成层级
// 吸顶：top 取吸顶头部实测高度（--hall-sticky-top 由 useCategoryAnchor 下发），与锚点落点一致
// 标题盒子顶部与分组容器顶部对齐（无上外边距），锚点落点仍落在标题上
.product-group__title {
  position: sticky;
  top: var(--hall-sticky-top, 0px);
  z-index: 10;
  // 与产品卡片同为合成层，避免 iOS Safari 里已提层的卡片盖住吸顶标题
  -webkit-transform: translateZ(0);
  transform: translateZ(0);
  display: flex;
  align-items: center;
  margin: 0 0 12px;
  padding: 10px 15px;
  border-bottom: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--surface-2);
  font-size: 16px;
  font-weight: bold;
  line-height: 1.4;
  letter-spacing: 0.02em;
  color: var(--ink);

  // 左侧装饰竖条：4px 宽、14px 高，强调分组起点
  &::before {
    content: '';
    flex: 0 0 auto;
    width: 4px;
    height: 14px;
    margin-right: 8px;
    border-radius: 2px;
    background: var(--brand);
  }
}

// 翻卡期间隐藏被翻开的卡片：翻卡组件的正面克隆精确覆盖在它上面，
// 用 visibility 而不是 display，避免卡片消失导致的网格重排
.is-flip-source {
  visibility: hidden;
}

// 移动端（<769px）：固定 3 列；卡片宽度随屏宽缩放，封面在 ProductCard 内按原比例等比缩放
.product-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 9px;
}

// 桌面 / 宽屏：内容限宽居中，产品列表按可用宽度自适应多列
@include desktop {
  .home-mast {
    padding: 18px 24px 14px;
  }

  .mast-inner,
  .hall-banner,
  .product-list {
    max-width: 1200px;
    margin: 0 auto;
  }

  .hall-banner {
    padding: 14px 24px 0;
  }

  // 宽屏下 2:1 横幅会占满首屏，压扁到 3:1
  .banner-swipe {
    aspect-ratio: 3 / 1;
  }

  .product-list {
    padding: 16px 24px;
  }

  .product-grid {
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 16px;
  }
}
</style>
