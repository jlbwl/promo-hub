<template>
  <!-- 3D 环形轮播：卡片沿弧线立体排布，中间一张正对放大，两侧向内旋转、渐暗后退 -->
  <section
    class="fav-ring"
    aria-roledescription="轮播"
    aria-label="收藏产品"
  >
    <div
      ref="deckRef"
      class="fav-ring__deck"
      :class="{ 'is-dragging': dragging, 'is-snapping': snapping }"
      :style="{ '--ring-lift': stageLift }"
      tabindex="0"
      @pointerdown="handlePointerDown"
      @pointermove="handlePointerMove"
      @pointerup="handlePointerUp"
      @pointercancel="handlePointerCancel"
      @keydown.left.prevent="goPrev"
      @keydown.right.prevent="goNext"
    >
      <article
        v-for="card in cards"
        :key="card.key"
        class="fav-ring__card"
        :class="{ 'is-active': card.active, 'is-offline': card.offline }"
        :style="card.style"
        :role="manageMode ? 'checkbox' : 'button'"
        :aria-checked="manageMode ? card.selected : undefined"
        :aria-hidden="card.active ? undefined : 'true'"
        :tabindex="card.active ? 0 : -1"
        :aria-label="card.item.productName || '收藏产品'"
        @click="handleCardClick(card)"
        @keydown.enter.prevent="handleCardClick(card)"
        @keydown.space.prevent="handleCardClick(card)"
      >
        <div class="fav-ring__body">
          <span
            class="fav-ring__spine"
            aria-hidden="true"
          >{{ card.brand }}</span>

          <div class="fav-ring__media">
            <img
              v-if="card.item.coverImage && !brokenCovers.has(card.item.id)"
              class="fav-ring__cover"
              :src="card.item.coverImage"
              :alt="card.item.productName || '收藏产品'"
              loading="lazy"
              decoding="async"
              @error="markCoverBroken(card.item.id)"
            >
            <span
              v-else
              class="fav-ring__cover-empty"
            >暂无封面</span>

            <span
              v-if="card.offline"
              class="fav-ring__stamp"
              role="img"
              aria-label="已下架"
            >下线了</span>
          </div>

          <div
            class="fav-ring__divider"
            aria-hidden="true"
          />

          <div class="fav-ring__info">
            <p class="fav-ring__eyebrow">
              {{ card.eyebrow }}
            </p>
            <h3
              class="fav-ring__name"
              :title="card.item.productName"
            >
              {{ card.item.productName || '未命名产品' }}
            </h3>
            <p class="fav-ring__price">
              <span
                v-if="priceHidden"
                class="fav-ring__price-hidden"
              >价格已隐藏</span>
              <template v-else>
                <span class="cur">¥</span><b>{{ formatPrice(card.item.productPrice) }}</b>
              </template>
            </p>
          </div>

          <span
            v-if="manageMode"
            class="fav-ring__pick"
            :class="{ 'is-on': card.selected }"
            aria-hidden="true"
          />
        </div>
      </article>
    </div>

    <!-- 指示器：点数 + 序号，环形一次只居中一张，用户需要知道自己停在第几张 -->
    <div class="fav-ring__meta">
      <div
        v-if="items.length > 1 && items.length <= DOT_LIMIT"
        class="fav-ring__dots"
      >
        <button
          v-for="(item, index) in items"
          :key="item.id"
          type="button"
          class="fav-ring__dot"
          :class="{ 'is-on': index === activeIndex }"
          :aria-label="`查看第 ${index + 1} 个收藏`"
          @click="goTo(index)"
        />
      </div>
      <span
        v-if="items.length > 1"
        class="fav-ring__counter"
      >{{ activeIndex + 1 }} / {{ items.length }}</span>
    </div>

    <p
      v-if="items.length > 1"
      class="fav-ring__hint"
    >
      {{ manageMode ? '左右拖动切换，点卡片勾选' : '左右拖动切换，点中间卡片直接做单' }}
    </p>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { CartItem as CartItemEntity } from '@promo/shared/types'
import { usePriceVisibility } from '../composables/usePriceVisibility'

interface Props {
  /** 当前筛选下的收藏列表 */
  items: CartItemEntity[]
  /** 已下架收藏的 id：判定口径由页面统一给出（非 published 即下架） */
  offlineIds?: string[]
  /** 批量管理模式：卡片右上角出勾选点，点击卡片即切换勾选 */
  manageMode?: boolean
  /** 管理模式下已勾选的 id */
  selectedIds?: string[]
}

const props = withDefaults(defineProps<Props>(), {
  offlineIds: () => [],
  manageMode: false,
  selectedIds: () => [],
})

const emit = defineEmits<{
  (e: 'order', item: CartItemEntity): void
  (e: 'toggle-select', item: CartItemEntity): void
  (e: 'update:activeIndex', index: number): void
}>()

/** 同屏最多露出的单侧卡数：环形弧线只够这么宽，再多也看不清 */
const VISIBLE_SIDE = 2
/** 虚拟卡片份数：三份同序卡片拼成一条虚拟轨道，越界后平移 n 位实现首尾相接 */
const COPIES = 3
/**
 * 弧线半径（单位：卡宽）与每槽旋转角度。
 * 卡片落在半径 R 的圆上，正中一张在圆的最前点，越往两侧越靠后并向内旋转，
 * 配合父级的 perspective 自然产生「渐进缩小 + 侧壁」的立体观感
 */
const RADIUS = 1.45
const STEP_ANGLE = 36
/** 每个槽位后退的纵深（单位：卡宽）：比圆弧公式更陡，侧卡明显缩一档 */
const DEPTH = 0.56
/**
 * 俯视抬升量（单位：卡宽）：镜头在环面上方俯视，环线被压成一个斜置的椭圆，
 * 按环线的 (1-cosθ) 抬起——正中与紧邻的两张几乎等高，越绕到侧后方抬得越陡、顶边越露，
 * 读到的就是「一圈卡片立在倾斜台面上」而不是直视的正圆
 */
const TILT_LIFT = 1.6
/** 第 abs 个槽位的抬升量（单位：卡宽，取值越大越高） */
const liftOf = (abs: number): number => TILT_LIFT * (1 - Math.cos((abs * STEP_ANGLE * Math.PI) / 180))
/** 卡片随俯视产生的后仰角（deg）：顶面朝后退，越转到侧面的卡片仰得越多 */
const CARD_PITCH = 3
/**
 * 外侧槽位额外加深的系数：环线越转到侧面越「绕到后面去」，
 * 深度按平方递增，最外侧那张缩得更小，边缘不会留一条等高的「墙」
 */
const DEPTH_EASE = 0.45
/** 第 abs 个槽位的后退深度（单位：卡宽） */
const depthOf = (abs: number): number => DEPTH * abs + DEPTH_EASE * Math.max(0, abs - 1) ** 2
/** 指示点上限：超过这个数量改用序号，避免圆点挤成一条线 */
const DOT_LIMIT = 12
/** 拖动判定阈值（px）：小于该位移视为点击 */
const DRAG_START = 6
/** 抬手后抑制补发 click 的时长（ms） */
const CLICK_GUARD_MS = 320

const { priceHidden } = usePriceVisibility()

const deckRef = ref<HTMLElement | null>(null)
const brokenCovers = ref(new Set<string>())

/** 虚拟轨道游标（可为小数）：等于 items 下标偏移 + n，始终落在 [n, 2n) 区间内 */
const pos = ref(0)
const dragging = ref(false)
/** 归一化瞬间关闭过渡，平移 n 位时不产生可见跳动 */
const snapping = ref(false)
/** 已停稳的居中下标：列表增删后据此把游标拉回原来的位置 */
const settledIndex = ref(0)

let normalizeTimer: number | null = null
let clickGuardUntil = 0
let pointerActive = false
let pointerId = -1
let startX = 0
let startY = 0
let startPos = 0

const count = computed(() => props.items.length)

/** 单侧可见槽位：收藏少于 3 件时同一产品会在两侧重复出现，只保留居中卡 */
const maxSide = computed(() => Math.min(VISIBLE_SIDE, Math.floor((count.value - 1) / 2)))

/**
 * 舞台要在卡片高度之外多留出的抬升量（单位：卡宽）：
 * 按完整可见的那张侧卡（紧邻中间卡）算高度，更外侧只露一条边的余量卡交给舞台裁掉，
 * 否则为了那几像素的边缘会在顶部空出一大块
 */
const stageLift = computed(() => Number(liftOf(Math.min(maxSide.value, 1)).toFixed(4)))

/** 居中卡下标 */
const activeIndex = computed(() => {
  const n = count.value
  if (n === 0) return 0
  return ((Math.round(pos.value) % n) + n) % n
})

watch(activeIndex, (index) => emit('update:activeIndex', index), { immediate: true })

const cancelNormalize = () => {
  if (normalizeTimer !== null) {
    window.clearTimeout(normalizeTimer)
    normalizeTimer = null
  }
}

/** 关掉过渡的等价布局要连续两帧后才恢复，否则这一帧仍会走补间并露出跳帧 */
const restNextFrame = (callback: () => void) => {
  void nextTick().then(() => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(callback)
    })
  })
}

/** 列表变化（筛选 / 删除）后重算游标：保持在原来的居中位置，越界则收敛 */
watch(
  () => props.items.map(item => item.id).join('|'),
  () => {
    const n = count.value
    const prev = Math.min(settledIndex.value, Math.max(n - 1, 0))
    cancelNormalize()
    settledIndex.value = prev
    snapping.value = true
    pos.value = n + prev
    restNextFrame(() => {
      snapping.value = false
    })
  },
  { immediate: true }
)

interface RingCard {
  key: string
  item: CartItemEntity
  slot: number
  active: boolean
  offline: boolean
  selected: boolean
  brand: string
  eyebrow: string
  style: Record<string, string>
}

/**
 * 品牌名：收藏项只有产品名，取名称里的品牌段（顿号/短横前的部分）做卡片左缘的竖排标识。
 * 只是视觉标签，取不到就退回产品名，不额外造数据
 */
const brandOf = (item: CartItemEntity): string => {
  const head = (item.productName || '').split(/[-—·|/]/)[0].trim()
  const brand = head || item.productName || '收藏'
  return brand.length > 8 ? `${brand.slice(0, 8)}…` : brand
}

/** 卡片右上角的小标签：有规格用规格，没有就用固定文案，避免空行 */
const eyebrowOf = (item: CartItemEntity): string => item.optionLabel || '收藏产品'

const formatPrice = (raw: number): string => {
  const value = Number(raw)
  if (!Number.isFinite(value)) return String(raw ?? '')
  return String(value)
}

/**
 * 单张卡片的 3D 位置：x/z 由弧线半径算出，单位是「卡宽」，
 * 写成 var(--ring-card-w) * 系数，断点改卡宽时弧线自动等比缩放。
 * y 是俯视带来的抬升：卡片越靠后（z 越负）抬得越高，整圈因此读作斜置椭圆
 */
const cardStyle = (slot: number): Record<string, string> => {
  const abs = Math.abs(slot)
  const angle = slot * STEP_ANGLE
  const rad = (angle * Math.PI) / 180
  const x = Math.sin(rad) * RADIUS
  const z = -depthOf(abs)
  // 俯视抬升：越绕到侧后方抬得越高，卡片底部离开台面越高、顶边越露
  const lift = -liftOf(abs)
  // 后仰也按槽位递进：正中那张始终正对镜头，侧后才慢慢倒向后方
  const pitch = Math.min(6, abs * CARD_PITCH)
  // 进入视野前先在边缘淡出，卡片被移出渲染窗口时不会「啪」地消失
  const range = maxSide.value + 0.6
  const fade = Math.min(1, Math.max(0, (range - abs) / 0.6))
  // 更外侧的余量卡只作「环还在继续」的暗示：压得很低，边缘才不像半张卡被硬切
  const ghost = 1 - Math.min(0.6, Math.max(0, abs - 1) * 0.6)
  // 侧卡主要靠压暗后退（亮度递减），透明度只做轻微衰减，避免整张卡被洗白
  const opacity = Math.min(1, Math.max(0, 1 - abs * 0.1)) * fade * ghost
  // 景深：相邻那张轻微虚化但仍可读（它可能还要被点选），更要紧的最外侧直接推到焦外
  const blur = abs > 0.9 ? Math.min(2.8, (abs - 0.9) * 2.4) : 0
  // 背光侧阴影：卡片向外转开后，外缘处于背光面，用一层向外加深的渐变把转折画出来；
  // 内缘再压一道窄阴影（被中间卡挡住的受影面），两侧一暗一亮，卡片才像一块弧面上的板
  const shade = Math.min(0.46, abs * 0.24) * fade
  const innerShade = Math.min(0.3, abs * 0.16) * fade
  const outerDir = slot > 0 ? '270deg' : '90deg'
  const style: Record<string, string> = {
    transform: `translate3d(calc(-50% + var(--ring-card-w) * ${x.toFixed(4)}), calc(var(--ring-card-w) * ${lift.toFixed(4)}), calc(var(--ring-card-w) * ${z.toFixed(4)})) rotateY(${angle.toFixed(2)}deg) rotateX(${pitch.toFixed(2)}deg)`,
    zIndex: String(60 - Math.round(abs * 10)),
    opacity: opacity.toFixed(3),
    filter: `brightness(${(1 - Math.min(abs, 2.2) * 0.11).toFixed(3)})${blur ? ` blur(${blur.toFixed(2)}px)` : ''}`,
    // 卡片离视线越远投影越小，避免两侧卡片「飘」在纸面上
    '--shade-dir': outerDir,
    '--shade-op': shade.toFixed(3),
    '--shade-dir-in': slot > 0 ? '90deg' : '270deg',
    '--shade-op-in': innerShade.toFixed(3),
    '--elev': (1 - Math.min(abs, 2) * 0.32).toFixed(3),
  }
  // 余量卡被抬到舞台顶边之外，上缘会被舞台硬切；用一层自上而下的遮罩把切边化成渐隐
  if (abs > 1.2) {
    style['--ghost-mask'] = 'linear-gradient(to bottom, rgba(0, 0, 0, 0) 0%, rgba(0, 0, 0, 0.5) 36%, #000 64%)'
  }
  return style
}

/** 虚拟轨道上当前需要渲染的卡片（只渲染视野附近，避免 3 份卡片全挂到 DOM） */
const cards = computed<RingCard[]>(() => {
  const n = count.value
  if (n === 0) return []
  const range = maxSide.value + 0.6
  const selectedSet = new Set(props.selectedIds)
  const offlineSet = new Set(props.offlineIds)
  const list: RingCard[] = []
  for (let copy = 0; copy < COPIES; copy += 1) {
    for (let index = 0; index < n; index += 1) {
      const item = props.items[index]
      const slot = copy * n + index - pos.value
      if (Math.abs(slot) > range) continue
      list.push({
        key: `${copy}-${item.id}`,
        item,
        slot,
        active: Math.abs(slot) < 0.5,
        offline: offlineSet.has(item.id),
        selected: selectedSet.has(item.id),
        brand: brandOf(item),
        eyebrow: eyebrowOf(item),
        style: cardStyle(slot),
      })
    }
  }
  return list
})

/**
 * 循环归一化：游标越出 [n, 2n) 时平移 n 位。
 * 平移前后可见卡片是同一批产品、同一槽位，这一帧关闭过渡即可无感跳回
 */
const normalizePos = () => {
  const n = count.value
  if (n <= 1) return
  let next = pos.value
  while (next >= 2 * n) next -= n
  while (next < n) next += n
  if (next === pos.value) return
  snapping.value = true
  pos.value = next
  restNextFrame(() => {
    snapping.value = false
  })
}

const scheduleNormalize = () => {
  cancelNormalize()
  normalizeTimer = window.setTimeout(() => {
    normalizeTimer = null
    normalizePos()
  }, 600)
}

/** 步进：带过渡地移到目标槽位 */
const moveTo = (target: number) => {
  const n = count.value
  if (n <= 1) return
  dragging.value = false
  pos.value = target
  settledIndex.value = ((Math.round(target) % n) + n) % n
  scheduleNormalize()
}

const goNext = () => moveTo(Math.round(pos.value) + 1)
const goPrev = () => moveTo(Math.round(pos.value) - 1)

const goTo = (index: number) => {
  if (count.value <= 1) return
  moveTo(Math.round(pos.value) + (index - activeIndex.value))
}

/** 实测卡片宽度：拖动位移换算槽位时用真实像素，避免不同断点手感不一致 */
const cardWidth = (): number => {
  const card = deckRef.value?.querySelector('.fav-ring__card') as HTMLElement | null
  return card?.offsetWidth || 240
}

const handlePointerDown = (event: PointerEvent) => {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  if (count.value <= 1) return
  pointerActive = true
  pointerId = event.pointerId
  startX = event.clientX
  startY = event.clientY
  startPos = Math.round(pos.value)
  cancelNormalize()
}

const handlePointerMove = (event: PointerEvent) => {
  if (!pointerActive || event.pointerId !== pointerId) return
  const deltaX = event.clientX - startX
  const deltaY = event.clientY - startY
  if (!dragging.value) {
    if (Math.abs(deltaX) < DRAG_START) return
    // 纵向滑动优先让给页面滚动，不抢手势
    if (Math.abs(deltaX) < Math.abs(deltaY)) {
      pointerActive = false
      return
    }
    dragging.value = true
    deckRef.value?.setPointerCapture?.(event.pointerId)
  }
  // 位移换算按「投影后的相邻间距」走，手指拖多远卡片就转多远，不会出现拖不动/过冲
  pos.value = startPos - deltaX / (cardWidth() * 0.75)
}

const handlePointerUp = (event: PointerEvent) => {
  if (!pointerActive || event.pointerId !== pointerId) return
  pointerActive = false
  if (!dragging.value) return
  dragging.value = false
  // 拖动结束浏览器仍会补发 click，这里压制一次，避免误触做单
  clickGuardUntil = Date.now() + CLICK_GUARD_MS
  const deltaX = event.clientX - startX
  let target = Math.round(pos.value)
  // 位移不足半张但有明确方向意图时，也走一格
  if (target === startPos && Math.abs(deltaX) > 24) target = startPos + (deltaX < 0 ? 1 : -1)
  const n = count.value
  pos.value = target
  settledIndex.value = ((target % n) + n) % n
  scheduleNormalize()
}

const handlePointerCancel = () => {
  if (!pointerActive) return
  pointerActive = false
  if (dragging.value) {
    dragging.value = false
    const n = count.value
    const target = Math.round(pos.value)
    pos.value = target
    settledIndex.value = ((target % n) + n) % n
  }
}

const handleCardClick = (card: RingCard) => {
  if (Date.now() < clickGuardUntil) return
  if (props.manageMode) {
    emit('toggle-select', card.item)
    return
  }
  // 点侧卡先把它转到正中；点中间卡才是做单
  if (!card.active) {
    moveTo(Math.round(pos.value) + Math.round(card.slot))
    return
  }
  emit('order', card.item)
}

const markCoverBroken = (id: string) => {
  brokenCovers.value.add(id)
}

onBeforeUnmount(() => {
  cancelNormalize()
  pointerActive = false
})
</script>

<style scoped lang="scss">
.fav-ring {
  // 卡片宽度是整条弧线的基准：弧线半径、纵深、卡片高度都由它等比推导
  --ring-card-w: clamp(160px, 48vw, 248px);
  // 透视距离越小、弧线越明显：侧卡的收窄与后退幅度都靠它放大
  --ring-perspective: 520px;

  padding: 4px 0 0;
}

.fav-ring__deck {
  position: relative;
  // 卡片高度 + 俯视抬升量 + 投影留白：椭圆上半圈（被抬高的侧卡）必须留在舞台内
  height: calc(var(--ring-card-w) * (1.42 + var(--ring-lift, 0)) + 34px);
  padding-bottom: 22px;
  overflow: hidden;
  perspective: var(--ring-perspective);
  // 镜头略高于环心：消失点压在环线上方，俯视的倾斜感才立得住
  perspective-origin: 50% 42%;
  touch-action: pan-y;
  cursor: grab;
  outline: none;

  // 台面光：环心一圈暖光落在倾斜的台面上，两侧压暗把椭圆的两端收进阴影
  &::before {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background:
      radial-gradient(58% 40% at 50% 62%, rgba(178, 138, 74, 0.2) 0%, rgba(178, 138, 74, 0) 74%),
      linear-gradient(
        90deg,
        rgba(52, 38, 20, 0.13) 0%,
        rgba(52, 38, 20, 0.03) 26%,
        rgba(52, 38, 20, 0) 50%,
        rgba(52, 38, 20, 0.03) 74%,
        rgba(52, 38, 20, 0.13) 100%
      );
  }

  // 台面：卡片立在倾斜的圆台上，台面本身画成一枚淡色椭圆盘，
  // 盘子的前沿落在中间卡底部，两侧随着卡片一起抬高，俯视的倾斜才有个实物兜底
  &::after {
    content: '';
    position: absolute;
    left: 50%;
    bottom: 10px;
    width: calc(var(--ring-card-w) * 2.45);
    height: calc(var(--ring-card-w) * 0.72);
    transform: translateX(-50%);
    border-radius: 50%;
    background:
      radial-gradient(closest-side, rgba(120, 92, 52, 0.16) 0%, rgba(120, 92, 52, 0.07) 62%, rgba(120, 92, 52, 0) 100%);
    pointer-events: none;
  }

  &.is-dragging {
    cursor: grabbing;

    .fav-ring__card {
      transition: none;
    }
  }

  // 循环归一化的一帧：游标平移 n 位，关闭过渡让等价布局瞬间就位
  &.is-snapping .fav-ring__card {
    transition: none;
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 4px;
    border-radius: var(--r-lg);
  }
}

.fav-ring__card {
  position: absolute;
  // 以舞台底边（台面）为基准落卡：中间卡贴着台面，越靠后的卡片抬得越高
  bottom: 22px;
  left: 50%;
  width: var(--ring-card-w);
  transform-origin: 50% 50%;
  // 3D 位置、明暗、景深模糊都由这一段过渡补间
  transition: transform 560ms var(--ease), opacity 560ms var(--ease), filter 560ms var(--ease);
  will-change: transform, opacity, filter;
  // 卡片也要声明纵向可滚：否则子元素默认 touch-action: auto，
  // 横滑会被浏览器当成滚动手势吞掉，拖拽切卡失效
  touch-action: pan-y;
  -webkit-tap-highlight-color: transparent;
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
  // 只有余量卡带遮罩（--ghost-mask 为空时整条声明无效，不影响正常卡片）
  -webkit-mask-image: var(--ghost-mask, none);
  mask-image: var(--ghost-mask, none);

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 3px;
    border-radius: var(--r-lg);
  }
}

.fav-ring__body {
  position: relative;
  display: flex;
  flex-direction: column;
  height: calc(var(--ring-card-w) * 1.42);
  // 左侧留出竖排品牌名的书脊位
  padding-left: 25px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--surface);
  // 投影随槽位收敛：中间卡贴得最近，投影最大；投影会落到两侧被压住的卡片上，形成层次
  box-shadow:
    0 calc(26px * var(--elev, 1)) calc(48px * var(--elev, 1)) -24px rgba(44, 31, 16, 0.52),
    0 calc(4px * var(--elev, 1)) calc(10px * var(--elev, 1)) -5px rgba(44, 31, 16, 0.3);

  // 背光面：外缘加深 + 内缘受影，把卡片「转过去」的那一面画出来
  &::after {
    content: '';
    position: absolute;
    inset: 0;
    z-index: 3;
    border-radius: inherit;
    pointer-events: none;
    background:
      linear-gradient(
        var(--shade-dir, 90deg),
        rgba(38, 28, 16, var(--shade-op, 0)) 0%,
        rgba(38, 28, 16, 0) 54%
      ),
      linear-gradient(
        var(--shade-dir-in, 90deg),
        rgba(38, 28, 16, var(--shade-op-in, 0)) 0%,
        rgba(38, 28, 16, 0) 32%
      );
  }
}

// 左缘竖排品牌名：书脊式窄条，虚线分隔，与参考图的侧边标识同一位置
.fav-ring__spine {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 25px;
  padding: 12px 0;
  border-right: 1px dashed var(--line);
  background: linear-gradient(180deg, var(--gold-soft) 0%, rgba(235, 217, 184, 0) 72%);
  writing-mode: vertical-rl;
  text-orientation: upright;
  font-size: 9.5px;
  font-weight: 650;
  letter-spacing: 0.22em;
  color: var(--mast-muted);
  white-space: nowrap;
  overflow: hidden;
  pointer-events: none;
}

.fav-ring__media {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px 10px 0;
  background: radial-gradient(120% 84% at 50% 26%, #fff 0%, var(--surface-2) 100%);
}

.fav-ring__cover {
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
}

.fav-ring__cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: 11px;
  letter-spacing: 0.1em;
  color: var(--faint);
}

// 已下架印章：深灰章条 + 细圆环衬底，与列表版同一套视觉语言
.fav-ring__stamp {
  position: absolute;
  top: 50%;
  left: 50%;
  padding: 0 7px;
  border-radius: 2px;
  background: rgba(46, 46, 46, 0.86);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.16);
  color: #fff;
  font-size: 10.5px;
  font-weight: 800;
  line-height: 16px;
  letter-spacing: 0.1em;
  white-space: nowrap;
  transform: translate(-50%, -50%) rotate(-8deg);
  pointer-events: none;
}

.fav-ring__card.is-offline {
  .fav-ring__cover {
    filter: grayscale(1);
    opacity: 0.55;
  }

  .fav-ring__name {
    color: var(--muted);
  }

  .fav-ring__price {
    color: var(--faint);
  }
}

// 虚分隔线：图与文字之间的票据分割，与参考图同一手法
.fav-ring__divider {
  flex: none;
  height: 0;
  margin: 0 12px 0 0;
  border-top: 1px dashed var(--line);
}

.fav-ring__info {
  flex: none;
  padding: 8px 12px 12px 0;
}

.fav-ring__eyebrow {
  margin: 0;
  font-size: 9px;
  line-height: 1.4;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--faint);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.fav-ring__name {
  margin: 3px 0 0;
  height: 2.56em;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.28;
  letter-spacing: 0.01em;
  color: var(--ink);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.fav-ring__price {
  display: flex;
  align-items: baseline;
  justify-content: flex-end;
  margin: 6px 0 0;
  color: var(--profit);
  font-variant-numeric: tabular-nums;

  .cur {
    font-size: 10px;
    font-weight: 600;
  }

  b {
    font-size: 19px;
    font-weight: 780;
    letter-spacing: -0.02em;
  }
}

.fav-ring__price-hidden {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--brand);
}

// 管理模式勾选点：右上角圆形指示，选中后实心打勾
.fav-ring__pick {
  position: absolute;
  top: 9px;
  right: 9px;
  z-index: 2;
  width: 19px;
  height: 19px;
  border: 1.5px solid var(--line);
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.92);
  transition: border-color var(--duration) var(--ease), background var(--duration) var(--ease);

  &.is-on {
    border-color: var(--brand);
    background: var(--brand);

    &::after {
      content: '';
      position: absolute;
      top: 3px;
      left: 6px;
      width: 4px;
      height: 8px;
      border: solid #fff;
      border-width: 0 1.5px 1.5px 0;
      transform: rotate(45deg);
    }
  }
}

.fav-ring__meta {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 14px;
  margin-top: 2px;
}

.fav-ring__dots {
  display: flex;
  align-items: center;
  gap: 5px;
}

.fav-ring__dot {
  width: 5px;
  height: 5px;
  padding: 0;
  border: none;
  border-radius: var(--r-full);
  background: var(--line);
  cursor: pointer;
  transition: width var(--duration) var(--ease), background var(--duration) var(--ease);

  &.is-on {
    width: 14px;
    background: var(--gold);
  }
}

.fav-ring__counter {
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--faint);
  font-variant-numeric: tabular-nums;
}

.fav-ring__hint {
  margin: 4px 0 0;
  text-align: center;
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--faint);
}

@include desktop {
  .fav-ring {
    --ring-card-w: 282px;
    --ring-perspective: 950px;
  }
}
</style>
