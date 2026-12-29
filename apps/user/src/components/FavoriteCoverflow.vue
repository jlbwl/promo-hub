<template>
  <section
    v-if="visible"
    class="fav-cf"
    aria-label="我的收藏轮播"
  >
    <header class="fav-cf__head">
      <h2 class="fav-cf__title">
        我的收藏
      </h2>
      <span
        v-if="state === 'ready'"
        class="fav-cf__count"
      >{{ items.length }} 件</span>
      <button
        v-if="state === 'ready'"
        type="button"
        class="fav-cf__all"
        @click="emit('view-all')"
      >
        查看全部
      </button>
    </header>

    <!-- 加载中：用卡片骨架占位，首屏不出现空白区 -->
    <div
      v-if="state === 'loading'"
      class="fav-cf__skeleton"
      aria-busy="true"
      aria-label="收藏加载中"
    >
      <div class="skeleton-card" />
    </div>

    <!-- 接口失败：轻量降级 + 重试，不白屏 -->
    <div
      v-else-if="state === 'error'"
      class="fav-cf__fallback"
    >
      <span>收藏加载失败</span>
      <button
        type="button"
        class="fav-cf__retry"
        @click="handleRetry"
      >
        重试
      </button>
    </div>

    <!-- 收藏为空：给出下一步指引，不占用过多首屏 -->
    <div
      v-else-if="state === 'empty'"
      class="fav-cf__fallback"
    >
      <span>还没有收藏的产品，去下方挑一个加入收藏吧</span>
    </div>

    <!-- 景深环形轮播：手写 3D 变换，不依赖原生 CSS 嵌套，兼容旧版 X5 / iOS WebView -->
    <div
      v-else
      class="fav-cf__stage"
      @touchstart.passive="handleTouchStart"
      @touchend="handleTouchEnd"
      @touchcancel="handleTouchEnd"
    >
      <div
        class="fav-cf__ring"
        role="group"
        aria-roledescription="轮播"
      >
        <!-- 占位卡：绝对定位的卡片不撑高容器，用一张等尺寸的隐藏卡确定舞台高度 -->
        <div
          class="fav-card fav-card--spacer"
          aria-hidden="true"
        >
          <div class="fav-card__content">
            <div class="fav-card__media" />
            <div class="fav-card__info">
              <h3 class="fav-card__name">
                占位
              </h3>
              <p class="fav-card__price">
                <span class="cur">¥</span><b>0</b>
              </p>
            </div>
          </div>
        </div>

        <article
          v-for="(item, index) in items"
          :key="item.id"
          class="fav-card fav-slide"
          :class="{
            'is-active': index === current,
            'is-side': Math.abs(index - current) === 1,
            'is-far': Math.abs(index - current) > 1,
          }"
          :style="slideStyle(index)"
          :aria-label="item.productName || '收藏产品'"
          :aria-hidden="index === current ? undefined : 'true'"
          :tabindex="index === current ? 0 : -1"
          role="button"
          @click="handleSelect(item)"
          @keydown.enter="handleSelect(item)"
          @keydown.space.prevent="handleSelect(item)"
        >
          <div class="fav-card__content">
            <div class="fav-card__media">
              <img
                v-if="item.coverImage && !brokenCovers.has(item.id)"
                class="fav-card__cover"
                :src="item.coverImage"
                :alt="item.productName || '收藏产品'"
                loading="lazy"
                decoding="async"
                @error="markCoverBroken(item.id)"
              >
              <div
                v-else
                class="fav-card__cover fav-card__cover--empty"
              >
                收藏
              </div>
              <span class="fav-card__badge">已收藏</span>
            </div>
            <div class="fav-card__info">
              <h3 class="fav-card__name">
                {{ item.productName || '未命名产品' }}
              </h3>
              <p class="fav-card__price">
                <template v-if="maskPrice">
                  <span class="fav-card__price-hidden">价格已隐藏</span>
                </template>
                <template v-else>
                  <span class="cur">¥</span><b>{{ formatPrice(item.productPrice) }}</b>
                </template>
              </p>
            </div>
          </div>
        </article>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { get } from '@promo/shared/utils/request'
import type { CartItem } from '@promo/shared/types'
import { useUser } from '../composables/useLocalStorage'

/**
 * 收藏轮播项：字段直接来自 GET /cart，不构造额外的本地假数据
 */
interface FavoriteSlide {
  id: string
  productId: string
  productName: string
  coverImage: string
  productPrice: number
  /** 产品当前状态：非 published（含已删除的空串）视为已下架，由父页面决定是否可跳转 */
  productStatus?: string
}

interface Props {
  /** 登录用户手动隐藏价格：与产品大厅 / 收藏页同一套可见性口径 */
  maskPrice?: boolean
}

withDefaults(defineProps<Props>(), {
  maskPrice: false,
})

const emit = defineEmits<{
  (e: 'select', item: FavoriteSlide): void
  (e: 'view-all'): void
}>()

/** 自动播放间隔，与改造前的 Swiper autoplay 保持一致 */
const AUTOPLAY_DELAY = 3600
/** 判定为横向滑动的最小位移（px），小于该值视为点击 */
const SWIPE_THRESHOLD = 36
/** 相邻卡片中心间距占卡片宽度的比例：留出与改造前一致的卡片间隙 */
const SIDE_OFFSET_PERCENT = 105

const { getUserId } = useUser()

/**
 * 登录态即展示（收藏依赖账号）；访客不请求接口、不渲染占位
 */
const visible = ref(!!getUserId())

type LoadState = 'loading' | 'ready' | 'empty' | 'error'

const items = ref<FavoriteSlide[]>([])
const state = ref<LoadState>('loading')
const current = ref(0)
const brokenCovers = ref(new Set<string>())

let requestSeq = 0
let autoplayTimer: number | null = null

/**
 * 加载真实收藏：只有首次（无数据）才进入骨架 / 失败态，
 * 已有数据时刷新失败只保留旧内容，避免把已展示的轮播换成报错块
 */
const load = async (): Promise<boolean> => {
  const userId = getUserId()
  if (!userId) {
    items.value = []
    state.value = 'empty'
    stopAutoplay()
    return false
  }
  requestSeq += 1
  const seq = requestSeq
  if (items.value.length === 0) state.value = 'loading'
  try {
    const res = await get<CartItem[]>('/cart', { userId })
    if (seq !== requestSeq) return true
    const list = (res.data || []).map(item => ({
      id: item.id,
      productId: item.productId,
      productName: item.productName,
      coverImage: item.coverImage || '',
      productPrice: item.productPrice,
      productStatus: item.productStatus,
    }))
    const isFirstLoad = items.value.length === 0
    items.value = list
    state.value = list.length > 0 ? 'ready' : 'empty'
    // 首屏落在第二张：左右两侧同时有邻卡，一开始就能看到环形景深；
    // 刷新后只在原有下标越界时收敛，避免下拉刷新把用户正在看的卡片重置
    if (list.length === 0) current.value = 0
    else if (isFirstLoad && list.length > 1) current.value = 1
    else current.value = Math.min(current.value, list.length - 1)
    if (state.value === 'ready') startAutoplay()
    else stopAutoplay()
    return true
  } catch (error) {
    if (seq !== requestSeq) return false
    logger.error('[FavoriteCoverflow] 加载收藏失败:', error)
    if (items.value.length === 0) {
      state.value = 'error'
      stopAutoplay()
    }
    return false
  }
}

/**
 * 单张卡片的 3D 位置：中心卡正对屏幕，两侧卡片后移、翻转、缩小并做景深模糊，
 * 再外侧的卡片淡出，形成批量卡片环绕的观感（transform 由 CSS 过渡补间）
 */
const slideStyle = (index: number): Record<string, string> => {
  const delta = index - current.value
  const abs = Math.abs(delta)
  if (abs > 2) {
    return {
      transform: 'translateX(-50%) translateZ(-320px) scale(0.72)',
      opacity: '0',
      filter: 'blur(3px)',
      zIndex: '0',
      pointerEvents: 'none',
    }
  }
  const translateX = delta * SIDE_OFFSET_PERCENT
  const translateZ = -abs * 150
  const rotateY = delta * 28
  const scale = 1 - abs * 0.14
  const opacity = abs === 0 ? 1 : abs === 1 ? 0.94 : 0.55
  const blur = abs === 0 ? 0 : abs === 1 ? 1.6 : 2.8
  return {
    transform: `translateX(calc(-50% + ${translateX}%)) translateZ(${translateZ}px) rotateY(${rotateY}deg) scale(${scale})`,
    opacity: String(opacity),
    filter: blur ? `blur(${blur}px) saturate(0.9) brightness(0.96)` : 'none',
    zIndex: String(3 - abs),
    pointerEvents: 'auto',
  }
}

const goTo = (index: number) => {
  const total = items.value.length
  if (total === 0) return
  current.value = ((index % total) + total) % total
}

const goNext = () => goTo(current.value + 1)
const goPrev = () => goTo(current.value - 1)

const stopAutoplay = () => {
  if (autoplayTimer !== null) {
    window.clearInterval(autoplayTimer)
    autoplayTimer = null
  }
}

const startAutoplay = () => {
  stopAutoplay()
  if (items.value.length <= 1) return
  autoplayTimer = window.setInterval(goNext, AUTOPLAY_DELAY)
}

/**
 * 触摸手势：按下即暂停自动播放，抬手后恢复；
 * 横向位移超过阈值切上一张 / 下一张，并抑制紧随其后的点击跳转
 */
let touchStartX = 0
let touchStartY = 0
let suppressClick = false
let suppressTimer: number | null = null

const handleTouchStart = (event: TouchEvent) => {
  stopAutoplay()
  const touch = event.touches[0]
  if (!touch) return
  touchStartX = touch.clientX
  touchStartY = touch.clientY
}

const handleTouchEnd = (event: TouchEvent) => {
  const touch = event.changedTouches[0]
  if (touch) {
    const deltaX = touch.clientX - touchStartX
    const deltaY = touch.clientY - touchStartY
    if (Math.abs(deltaX) > SWIPE_THRESHOLD && Math.abs(deltaX) > Math.abs(deltaY)) {
      suppressClick = true
      if (suppressTimer !== null) window.clearTimeout(suppressTimer)
      suppressTimer = window.setTimeout(() => {
        suppressClick = false
        suppressTimer = null
      }, 320)
      if (deltaX < 0) goNext()
      else goPrev()
    }
  }
  startAutoplay()
}

const handleSelect = (item: FavoriteSlide) => {
  // 滑动结束浏览器仍会补发 click，这里按标记丢弃，避免误跳详情
  if (suppressClick) return
  emit('select', item)
}

const markCoverBroken = (id: string) => {
  brokenCovers.value.add(id)
}

/** 失败态重试：重新请求收藏接口 */
const handleRetry = () => {
  void load()
}

/** 价格按实际值展示，去掉末尾多余的 0（与 ProductCard 同口径） */
const formatPrice = (raw: number): string => {
  const value = Number(raw)
  if (!Number.isFinite(value)) return String(raw ?? '')
  return String(value)
}

onMounted(() => {
  void load()
})

onBeforeUnmount(() => {
  stopAutoplay()
  if (suppressTimer !== null) window.clearTimeout(suppressTimer)
})

defineExpose({ load })
</script>

<style scoped lang="scss">
.fav-cf {
  // 移动端优先：轮播满宽（两侧卡片贴边裁切），文字区域单独让开屏幕安全区
  padding: 12px 0 0;
  // 卡片宽度：与改造前 Swiper 的 slidesPerView 1.6 观感对齐（两侧各露出小半张卡）
  --fav-card-w: 57%;
}

.fav-cf__head,
.fav-cf__fallback,
.fav-cf__skeleton {
  margin-inline: max(14px, env(safe-area-inset-left)) max(14px, env(safe-area-inset-right));
}

.fav-cf__head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.fav-cf__title {
  font-size: 15px;
  font-weight: 700;
  line-height: 1.4;
  letter-spacing: 0.02em;
  color: var(--ink);

  // 左侧装饰竖条：与大厅分类分组标题同一套视觉语言
  &::before {
    content: '';
    display: inline-block;
    width: 4px;
    height: 13px;
    margin-right: 7px;
    border-radius: 2px;
    background: var(--gold);
    vertical-align: -1px;
  }
}

.fav-cf__count {
  font-size: 11px;
  color: var(--faint);
  letter-spacing: 0.04em;
  font-variant-numeric: tabular-nums;
}

.fav-cf__all {
  margin-left: auto;
  padding: 3px 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface);
  font: inherit;
  font-size: 11px;
  line-height: 1.3;
  color: var(--ink-2);
  cursor: pointer;
  transition: all var(--duration) var(--ease);

  &:active {
    transform: scale(0.96);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

// 加载骨架：与真实卡片同高，避免加载完成后首屏跳动
.fav-cf__skeleton {
  display: flex;
  justify-content: center;
  padding: 4px 0 10px;
}

.skeleton-card {
  width: var(--fav-card-w);
  aspect-ratio: 63 / 52;
  border-radius: var(--r-lg);
  background: linear-gradient(100deg, var(--surface-2) 0%, var(--line-soft) 42%, var(--surface-2) 78%);
  background-size: 220% 100%;
  animation: fav-cf-skeleton 1.4s var(--ease) infinite;
}

@keyframes fav-cf-skeleton {
  from {
    background-position: 120% 0;
  }

  to {
    background-position: -40% 0;
  }
}

// 空态 / 失败态：轻量横条，保持与大厅卡片同样的描边与纸感背景
.fav-cf__fallback {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 10px 12px;
  border: 1px dashed var(--line);
  border-radius: var(--r-md);
  background: var(--surface-2);
  font-size: 12px;
  color: var(--ink-2);
}

.fav-cf__retry {
  margin-left: auto;
  padding: 0;
  border: none;
  background: transparent;
  font: inherit;
  font-size: 12px;
  color: var(--brand);
  text-decoration: underline;
  cursor: pointer;
}

.fav-cf__stage {
  position: relative;
  // 两侧卡片超出容器时裁掉，避免撑出横向滚动
  overflow: hidden;
  padding: 4px 0 10px;
}

.fav-cf__ring {
  position: relative;
  // 环形透视：与改造前的 Swiper 3D 观感对齐
  perspective: 1500px;
  perspective-origin: 50% 46%;
  touch-action: pan-y;
}

.fav-card {
  position: absolute;
  top: 4px;
  left: 50%;
  width: var(--fav-card-w);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--surface);
  overflow: hidden;
  // 小半径投影：移动端长列表滚动时大 blur 阴影会逐卡重绘
  box-shadow: 0 1px 2px rgba(60, 45, 25, 0.08), 0 10px 22px -18px rgba(60, 45, 25, 0.42);
  cursor: pointer;
  transform: translateX(-50%) translateZ(-320px) scale(0.72);
  transform-origin: 50% 50%;
  opacity: 0;
  // 3D 位置与景深模糊都由这两个过渡补间
  transition: transform 520ms var(--ease), opacity 520ms var(--ease), filter 520ms var(--ease);
  will-change: transform, opacity, filter;
  -webkit-tap-highlight-color: transparent;
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;

  // 金色流光：与产品大厅卡片同一套锥形渐变，按压时沿边框扫过
  &:active::before {
    content: '';
    position: absolute;
    inset: -150%;
    background: conic-gradient(from 0deg, #e6a23c, #f5c77e 90deg, #e6a23c 180deg, #f5c77e 270deg, #e6a23c 360deg);
    animation: fav-card-flow 1.6s linear infinite;
    pointer-events: none;
  }

  .fav-card__content {
    position: relative;
    z-index: 1;
    margin: 1px;
    overflow: hidden;
    border-radius: calc(var(--r-lg) - 2px);
    background: var(--surface);
    transition: transform var(--duration) var(--ease), box-shadow var(--duration) var(--ease);
  }

  &:active .fav-card__content {
    transform: scale(0.98);
    box-shadow: 0 0 6px rgba(230, 162, 60, 0.55);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

// 占位卡：参与文档流撑高舞台，不参与透视与点击
.fav-card--spacer {
  position: relative;
  top: auto;
  left: auto;
  width: var(--fav-card-w);
  margin: 0 auto;
  visibility: hidden;
  transform: none;
  opacity: 1;
  transition: none;
  pointer-events: none;
}

@keyframes fav-card-flow {
  to {
    transform: rotate(360deg);
  }
}

.fav-card__media {
  position: relative;
  aspect-ratio: 16 / 10;
  background: var(--surface-2);
  overflow: hidden;
}

.fav-card__cover {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}

.fav-card__cover--empty {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  letter-spacing: 0.08em;
  color: var(--faint);
  background: linear-gradient(150deg, var(--surface-2) 0%, var(--line-soft) 100%);
}

// 收藏角标：与大厅封面的信息胶囊同一套配色
.fav-card__badge {
  position: absolute;
  top: 7px;
  left: 7px;
  padding: 2px 6px;
  border: 1px solid var(--tag-overlay-line);
  border-radius: var(--r-xs);
  background: var(--tag-overlay-bg);
  font-size: 9px;
  line-height: 1.5;
  letter-spacing: 0.04em;
  color: var(--tag-overlay-ink);
  pointer-events: none;
}

.fav-card__info {
  padding: 8px 10px 10px;
}

.fav-card__name {
  font-size: 12.5px;
  font-weight: 650;
  line-height: 1.4;
  color: var(--ink);
  height: 35px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.fav-card__price {
  display: flex;
  align-items: baseline;
  padding-top: 6px;
  color: var(--profit);
  font-variant-numeric: tabular-nums;

  .cur {
    font-size: 9.5px;
    font-weight: 600;
  }

  b {
    font-size: var(--fs-price-card);
    font-weight: 750;
    letter-spacing: -0.02em;
  }
}

.fav-card__price-hidden {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--brand);
}

// 桌面 / 宽屏：与大厅内容区同宽居中，轮播收窄避免单卡过大
@include desktop {
  .fav-cf {
    max-width: 1200px;
    margin: 0 auto;
    padding: 16px 24px 0;
  }

  .fav-cf__head,
  .fav-cf__fallback,
  .fav-cf__skeleton {
    margin-inline: 0;
  }

  .fav-cf__stage {
    max-width: 720px;
    margin: 0 auto;
  }
}
</style>
