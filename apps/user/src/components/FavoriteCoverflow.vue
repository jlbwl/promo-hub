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

    <!-- 景深环形轮播：coverflow + perspective，两侧卡片缩小并做景深模糊 -->
    <div
      v-else
      class="fav-cf__stage"
      @touchstart.passive="pauseAutoplay"
      @touchend="resumeAutoplay"
      @touchcancel="resumeAutoplay"
    >
      <Swiper
        :modules="swiperModules"
        effect="coverflow"
        :coverflow-effect="coverflowEffect"
        :slides-per-view="1.6"
        :space-between="12"
        :centered-slides="true"
        :initial-slide="initialSlide"
        :speed="520"
        :rewind="true"
        :autoplay="autoplayOptions"
        :grab-cursor="true"
        @swiper="handleSwiper"
      >
        <SwiperSlide
          v-for="item in items"
          :key="item.id"
        >
          <article
            class="fav-card"
            role="button"
            tabindex="0"
            :aria-label="item.productName || '收藏产品'"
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
        </SwiperSlide>
      </Swiper>
    </div>
  </section>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { computed, onMounted, ref } from 'vue'
import { get } from '@promo/shared/utils/request'
import type { CartItem } from '@promo/shared/types'
import { Swiper, SwiperSlide } from 'swiper/vue'
import { Autoplay, EffectCoverflow } from 'swiper/modules'
import type { Swiper as SwiperInstance } from 'swiper'
import 'swiper/css'
import 'swiper/css/effect-coverflow'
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

const swiperModules = [Autoplay, EffectCoverflow]

/**
 * 环形景深参数：rotate 让两侧卡片向内翻转，depth 拉开前后层，
 * scale 让两侧卡片缩小，slideShadows 关闭（阴影由卡片自身投影承担，避免叠出脏边）
 */
const coverflowEffect = {
  rotate: 30,
  stretch: 4,
  depth: 150,
  scale: 0.86,
  modifier: 1.15,
  slideShadows: false,
}

/**
 * 自动播放：触摸时由容器事件显式暂停 / 恢复；
 * disableOnInteraction 关闭，避免手动滑动一次后永久停播
 */
const autoplayOptions = {
  delay: 3600,
  disableOnInteraction: false,
  pauseOnMouseEnter: true,
}

const { getUserId } = useUser()

/**
 * 登录态即展示（收藏依赖账号）；访客不请求接口、不渲染占位
 */
const visible = ref(!!getUserId())

type LoadState = 'loading' | 'ready' | 'empty' | 'error'

const items = ref<FavoriteSlide[]>([])
const state = ref<LoadState>('loading')
const brokenCovers = ref(new Set<string>())

let requestSeq = 0

/**
 * 加载真实收藏：只有首次（无数据）才进入骨架 / 失败态，
 * 已有数据时刷新失败只保留旧内容，避免把已展示的轮播换成报错块
 */
const load = async (): Promise<boolean> => {
  const userId = getUserId()
  if (!userId) {
    items.value = []
    state.value = 'empty'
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
    items.value = list
    state.value = list.length > 0 ? 'ready' : 'empty'
    return true
  } catch (error) {
    if (seq !== requestSeq) return false
    logger.error('[FavoriteCoverflow] 加载收藏失败:', error)
    if (items.value.length === 0) state.value = 'error'
    return false
  }
}

let swiperRef: SwiperInstance | null = null

/**
 * 首屏落在第二张：左右两侧同时有邻卡，一开始就能看到环形景深，
 * 收藏只有 1 件时仍从第一张开始，避免下标越界
 */
const initialSlide = computed(() => (items.value.length > 1 ? 1 : 0))

const handleSwiper = (swiper: SwiperInstance) => {
  swiperRef = swiper
}

/** 手指按下时暂停自动播放，抬手后从暂停处继续 */
const pauseAutoplay = () => {
  swiperRef?.autoplay?.pause()
}

const resumeAutoplay = () => {
  swiperRef?.autoplay?.resume()
}

const handleSelect = (item: FavoriteSlide) => {
  emit('select', item)
}

/** 失败态重试：重新请求收藏接口 */
const handleRetry = () => {
  void load()
}

const markCoverBroken = (id: string) => {
  brokenCovers.value.add(id)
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

defineExpose({ load })
</script>

<style scoped lang="scss">
.fav-cf {
  // 移动端优先：左右留白与大厅卡片一致，横屏时让开安全区
  padding: 12px max(14px, env(safe-area-inset-right)) 0 max(14px, env(safe-area-inset-left));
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
  width: 62%;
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
  // 环形透视：覆盖 Swiper 3D 默认 1200px，透视更平缓，两侧卡片不至于过度变形
  :deep(.swiper-3d) {
    perspective: 1500px;
  }

  // 两侧卡片景深模糊 + 压暗：中心卡片保持清晰锐利
  :deep(.swiper-slide:not(.swiper-slide-active)) .fav-card {
    filter: blur(1.6px) saturate(0.9) brightness(0.96);
  }

  // 触摸滑动与页面纵向滚动共存：横向手势交给 Swiper，纵向仍可滚动页面
  :deep(.swiper) {
    overflow: hidden;
    touch-action: pan-y;
  }

  :deep(.swiper-slide) {
    height: auto;
    // 给卡片投影与缩放留出上下呼吸空间
    padding: 4px 0 10px;
  }
}

.fav-card {
  position: relative;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--surface);
  overflow: hidden;
  // 小半径投影：移动端长列表滚动时大 blur 阴影会逐卡重绘
  box-shadow: 0 1px 2px rgba(60, 45, 25, 0.08), 0 10px 22px -18px rgba(60, 45, 25, 0.42);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
  transition: transform var(--duration) var(--ease), box-shadow var(--duration) var(--ease);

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
    transition: box-shadow var(--duration) var(--ease);
  }

  &:active {
    transform: scale(0.98);

    .fav-card__content {
      box-shadow: 0 0 6px rgba(230, 162, 60, 0.55);
    }
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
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

  .fav-cf__stage {
    max-width: 720px;
    margin: 0 auto;
  }
}
</style>
