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
      <span
        v-if="locked"
        class="fav-cf__locked"
        role="status"
      >
        已锁定
      </span>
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
      @touchmove.passive="handleTouchMove"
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
          v-for="slide in slides"
          :key="slide.key"
          class="fav-card fav-slide"
          :class="{
            'is-active': slide.slot === 0,
            'is-side': Math.abs(slide.slot) === 1,
            'is-hidden': !isVisibleSlot(slide.slot),
            'is-snapping': snapping,
          }"
          :style="slideStyle(slide.slot)"
          :aria-label="slide.item.productName || '收藏产品'"
          :aria-hidden="slide.slot === 0 ? undefined : 'true'"
          :tabindex="slide.slot === 0 ? 0 : -1"
          role="button"
          @click="handleSelect(slide.item)"
          @keydown.enter="handleSelect(slide.item)"
          @keydown.space.prevent="handleSelect(slide.item)"
        >
          <div class="fav-card__content">
            <div class="fav-card__media">
              <img
                v-if="slide.item.coverImage && !brokenCovers.has(slide.item.id)"
                class="fav-card__cover"
                :src="slide.item.coverImage"
                :alt="slide.item.productName || '收藏产品'"
                loading="lazy"
                decoding="async"
                @error="markCoverBroken(slide.item.id)"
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
                {{ slide.item.productName || '未命名产品' }}
              </h3>
              <p class="fav-card__price">
                <template v-if="maskPrice">
                  <span class="fav-card__price-hidden">价格已隐藏</span>
                </template>
                <template v-else>
                  <span class="cur">¥</span><b>{{ formatPrice(slide.item.productPrice) }}</b>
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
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
/** 长按判定时长（ms）与手指容差（px）：移动超出容差即取消长按 */
const LONG_PRESS_MS = 500
const MOVE_TOLERANCE = 10
/** 相邻卡片中心间距占卡片宽度的比例：留出与改造前一致的卡片间隙 */
const SIDE_OFFSET_PERCENT = 105
/** 单次切换的过渡时长（ms），归一化时刻比它略晚，确保动画已结束 */
const TRANSITION_MS = 520
/**
 * 虚拟卡片份数：三份同序卡片刻在一条虚拟轨道上，
 * 切到边界后把游标平移 n 位（视觉完全等价），即可实现首尾相接的无限循环，
 * 不会出现回退跳帧、重复卡或索引错位
 */
const COPIES = 3

const { getUserId } = useUser()

/**
 * 登录态即展示（收藏依赖账号）；访客不请求接口、不渲染占位
 */
const visible = ref(!!getUserId())

type LoadState = 'loading' | 'ready' | 'empty' | 'error'

const items = ref<FavoriteSlide[]>([])
const state = ref<LoadState>('loading')
/** 虚拟轨道游标：指向当前居中卡片在 3 份卡片中的下标，始终保持在 [n, 2n) 区间内 */
const pos = ref(0)
/** 归一化瞬间关闭过渡，把游标平移 n 位时不产生可见跳动 */
const snapping = ref(false)
/** 长按锁定：停止自动轮播，保留手动横滑 */
const locked = ref(false)
const brokenCovers = ref(new Set<string>())

let requestSeq = 0
let autoplayTimer: number | null = null
let normalizeTimer: number | null = null

/**
 * 仅 ±1 槽位可见：三张卡片（居中 + 左右各一张）
 * 收藏只有 1–2 件时不显示邻卡，避免同一产品在两侧重复出现
 */
const maxSlot = computed(() => (items.value.length >= 3 ? 1 : 0))

/** 虚拟轨道上的全部卡片段（3 份），slot 即相对居中卡的位置 */
const slides = computed(() => {
  const n = items.value.length
  if (n === 0) return []
  return Array.from({ length: COPIES }).flatMap((_, copy) =>
    items.value.map((item, index) => ({
      key: `${copy}-${item.id}`,
      item,
      slot: copy * n + index - pos.value,
    }))
  )
})

const isVisibleSlot = (slot: number) => Math.abs(slot) <= maxSlot.value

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
    // 刷新时重算游标（保持当前居中产品），避免旧下标越界
    const n = list.length
    if (n === 0) pos.value = 0
    else if (isFirstLoad) pos.value = n + (n > 1 ? 1 : 0)
    else pos.value = n + Math.min(Math.max(pos.value - n, 0), n - 1)
    // 只剩 0–1 件时轮播本身没有动画，锁定状态一并复位，避免残留「已锁定」提示
    if (n <= 1) locked.value = false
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
 * 再外侧的卡片隐藏，形成卡片环绕的观感（transform 由 CSS 过渡补间）
 */
const slideStyle = (slot: number): Record<string, string> => {
  const abs = Math.abs(slot)
  if (!isVisibleSlot(slot)) {
    // 未进入视野的卡片停在自己那一侧的更远处（限幅到 ±3 槽，避免无意义的大位移），
    // 这样它升入 ±1 槽时是从屏幕外滑进来，而不是从中间凭空冒出来
    const hiddenSlot = Math.sign(slot || 1) * Math.min(abs, 3)
    return {
      transform: `translateX(calc(-50% + ${hiddenSlot * SIDE_OFFSET_PERCENT}%)) translateZ(-320px) scale(0.72)`,
      opacity: '0',
      filter: 'blur(3px)',
      zIndex: '0',
      pointerEvents: 'none',
    }
  }
  const translateX = slot * SIDE_OFFSET_PERCENT
  const translateZ = -abs * 150
  const rotateY = slot * 28
  const scale = 1 - abs * 0.14
  const opacity = abs === 0 ? 1 : 0.94
  const blur = abs === 0 ? 0 : 1.6
  return {
    transform: `translateX(calc(-50% + ${translateX}%)) translateZ(${translateZ}px) rotateY(${rotateY}deg) scale(${scale})`,
    opacity: String(opacity),
    filter: blur ? `blur(${blur}px) saturate(0.9) brightness(0.96)` : 'none',
    zIndex: String(3 - abs),
    pointerEvents: 'auto',
  }
}

/**
 * 循环归一化：游标越出 [n, 2n) 时平移 n 位。
 * 平移前后可见卡片是同一批产品、同一槽位，所以这一帧关闭过渡即可无感跳回，
 * 视觉上永远朝同一方向继续滚动（自动播放与手动横滑都适用）
 */
const normalizePos = () => {
  const n = items.value.length
  if (n === 0) return
  let next = pos.value
  while (next >= 2 * n) next -= n
  while (next < n) next += n
  if (next === pos.value) return
  snapping.value = true
  pos.value = next
  void nextTick().then(() => {
    // 连续两帧后再恢复过渡：保证「关闭过渡 + 等价布局」这一帧真正被绘制出来，
    // 否则类名在同一帧内被移除，位移仍会走过渡而露出跳帧
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        snapping.value = false
      })
    })
  })
}

const scheduleNormalize = () => {
  if (normalizeTimer !== null) window.clearTimeout(normalizeTimer)
  normalizeTimer = window.setTimeout(() => {
    normalizeTimer = null
    normalizePos()
  }, TRANSITION_MS + 30)
}

/** 游标步进：正数向后、负数向前，首尾自然相接，不存在回退 */
const moveBy = (step: number) => {
  const n = items.value.length
  // 单张收藏没有可切换的邻卡，滑动与自动播放都不产生位移
  if (n <= 1) return
  pos.value += step
  scheduleNormalize()
}

const goNext = () => moveBy(1)
const goPrev = () => moveBy(-1)

const stopAutoplay = () => {
  if (autoplayTimer !== null) {
    window.clearInterval(autoplayTimer)
    autoplayTimer = null
  }
}

const startAutoplay = () => {
  stopAutoplay()
  if (locked.value) return
  if (items.value.length <= 1) return
  autoplayTimer = window.setInterval(goNext, AUTOPLAY_DELAY)
}

/**
 * 长按锁定：锁定后停止自动轮播，仅保留手动横滑；
 * 再次长按解锁并恢复自动播放
 */
const toggleLock = () => {
  // 只有 1 件时没有可轮播的内容，锁定没有意义
  if (items.value.length <= 1) return
  locked.value = !locked.value
  if (locked.value) stopAutoplay()
  else startAutoplay()
}

/**
 * 触摸手势（优先级从低到高）：点击进详情 < 长按锁定 < 横向滑动切卡
 * - 按下即暂停自动播放，抬手且未锁定时恢复
 * - 位移超过 MOVE_TOLERANCE 立即取消长按，因此滑动过程中不会误触锁定
 * - 位移超过 SWIPE_THRESHOLD 判定为切卡；任何超过容差的位移都不再算点击
 * - 长按触发后抑制本次点击，避免锁定后仍跳详情
 */
let touchStartX = 0
let touchStartY = 0
let suppressClick = false
let suppressTimer: number | null = null
let pressTimer: number | null = null
let pressMoved = false
let longPressFired = false

/** 长按触发后对本次手势补发的 click 持续抑制，避免锁定时误跳详情 */
const suppressUpcomingClick = () => {
  suppressClick = true
  if (suppressTimer !== null) window.clearTimeout(suppressTimer)
  suppressTimer = window.setTimeout(() => {
    suppressClick = false
    suppressTimer = null
  }, 350)
}

const clearPressTimer = () => {
  if (pressTimer !== null) {
    window.clearTimeout(pressTimer)
    pressTimer = null
  }
}

const handleTouchStart = (event: TouchEvent) => {
  stopAutoplay()
  const touch = event.touches[0]
  if (!touch) return
  touchStartX = touch.clientX
  touchStartY = touch.clientY
  pressMoved = false
  longPressFired = false
  clearPressTimer()
  pressTimer = window.setTimeout(() => {
    pressTimer = null
    if (pressMoved) return
    longPressFired = true
    suppressUpcomingClick()
    toggleLock()
  }, LONG_PRESS_MS)
}

const handleTouchMove = (event: TouchEvent) => {
  const touch = event.touches[0]
  if (!touch) return
  const deltaX = Math.abs(touch.clientX - touchStartX)
  const deltaY = Math.abs(touch.clientY - touchStartY)
  // 手指一旦移动出容差范围，本次手势就不再是长按（继续交给滑动 / 点击判定）
  if (deltaX > MOVE_TOLERANCE || deltaY > MOVE_TOLERANCE) {
    pressMoved = true
    clearPressTimer()
  }
}

const handleTouchEnd = (event: TouchEvent) => {
  clearPressTimer()
  const touch = event.changedTouches[0]
  let swiped = false
  if (touch) {
    const deltaX = touch.clientX - touchStartX
    const deltaY = touch.clientY - touchStartY
    if (Math.abs(deltaX) > SWIPE_THRESHOLD && Math.abs(deltaX) > Math.abs(deltaY)) {
      swiped = true
      suppressUpcomingClick()
      if (deltaX < 0) goNext()
      else goPrev()
    } else if (Math.abs(deltaX) > MOVE_TOLERANCE || Math.abs(deltaY) > MOVE_TOLERANCE) {
      // 轻微拖动：既不算切卡，也不允许落成点击
      suppressUpcomingClick()
    }
  }
  if (longPressFired) {
    // 长按后抬手仍会补发 click，确保它被丢弃
    suppressUpcomingClick()
    longPressFired = false
  }
  if (!swiped) {
    // 锁定期间抬手不恢复自动播放；未锁定时从暂停处继续
    startAutoplay()
  } else if (!locked.value) {
    startAutoplay()
  }
}

const handleSelect = (item: FavoriteSlide) => {
  // 滑动 / 长按结束浏览器仍会补发 click，这里按标记丢弃，避免误跳详情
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

/** 页面切到后台时暂停自动播放，回到前台且未锁定时继续 */
const handleVisibilityChange = () => {
  if (document.hidden) stopAutoplay()
  else startAutoplay()
}

onMounted(() => {
  document.addEventListener('visibilitychange', handleVisibilityChange)
  void load()
})

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  stopAutoplay()
  clearPressTimer()
  if (suppressTimer !== null) window.clearTimeout(suppressTimer)
  if (normalizeTimer !== null) window.clearTimeout(normalizeTimer)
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

// 长按锁定提示：小尺寸金色胶囊，出现时轻微弹入，不抢卡片视觉
.fav-cf__locked {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border: 1px solid var(--tag-overlay-line);
  border-radius: 999px;
  background: var(--tag-overlay-bg);
  font-size: 10px;
  line-height: 1.6;
  letter-spacing: 0.04em;
  color: var(--tag-overlay-ink);
  animation: fav-cf-lock-in 180ms var(--ease);
}

@keyframes fav-cf-lock-in {
  from {
    opacity: 0;
    transform: scale(0.92);
  }

  to {
    opacity: 1;
    transform: scale(1);
  }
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

  // 循环归一化的一帧：游标平移 n 位，关闭过渡让等价布局瞬间就位，避免可见跳动
  &.is-snapping {
    transition: none;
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
