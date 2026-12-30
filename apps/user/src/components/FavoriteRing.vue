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
      tabindex="0"
      @pointerdown="handlePointerDown"
      @pointermove="handlePointerMove"
      @pointerup="handlePointerUp"
      @pointercancel="handlePointerCancel"
      @keydown.left.prevent="goPrev"
      @keydown.right.prevent="goNext"
    >
      <div
        class="fav-ring__ring"
        :style="{ '--ring-pitch': `${RING_PITCH}deg` }"
      >
        <!-- 占位卡：收藏不够撑满一圈时补足空缺，整圈始终是完整的一个圆 -->
        <div
          v-for="ghost in ghosts"
          :key="ghost.key"
          class="fav-ring__ghost"
          :style="ghost.style"
          aria-hidden="true"
        />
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
              <!-- 9 个槽位常驻 DOM，封面直接按需立即加载（等价于不限提前量的预加载），不再走 loading="lazy"：
                   懒加载的判定跟着 3D 变换后的位置走，快滑时卡片刚转到正面才开始下载，就露出空白 -->
              <img
                v-if="card.item.coverImage && !brokenCovers.has(card.item.id)"
                class="fav-ring__cover"
                :src="card.item.coverImage"
                :alt="card.item.productName || '收藏产品'"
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

/**
 * 槽角（deg）：等效 coverflow 的 rotate，一圈 9 个位。
 * 半径取「相邻卡片刚好相切」再放大 8%（留出连接处的边距），
 * 于是每张卡只做 rotateY(槽位×槽角) translateZ(R)，缩放与收窄全部交给浏览器做透视投影
 */
const STEP_ANGLE = 40
/** 相邻卡之间留 8% 的空隙 */
const CARD_GAP = 1.08
/** 圆环半径（单位：卡宽） */
const RING_RADIUS = (0.5 / Math.tan((STEP_ANGLE * Math.PI) / 360)) * CARD_GAP
/** 整环俯视倾角（deg）：父级绕水平轴前倾，正圆环被压成斜置椭圆，环的后半圈因此抬到画面上方 */
const RING_PITCH = -17
/**
 * 渲染范围（单侧槽位数）：±4.5 即整圈 9 个槽位。
 * 组件没有虚拟列表：收藏里的每一件都常驻 DOM（最多 9 张，不足 9 件时用占位卡补满），
 * 快速拖动时只改 3D 样式、不新建或销毁节点，卡面图片也就不会重新加载
 */
const RING_RANGE = 180 / STEP_ANGLE
/** 非居中卡的焦外模糊（px）：coverflow 景深的基准值，越靠环的后方越糊 */
const BLUR_OUT = 2.2
/** 非居中卡的透明度：只有停在中间的那张是「焦点内」的实卡 */
const OPACITY_OUT = 0.72
/** 居中卡的轻微放大，让焦点卡从环里「浮」出来 */
const ACTIVE_SCALE = 1.05
/** 指示点上限：超过这个数量改用序号，避免圆点挤成一条线 */
const DOT_LIMIT = 12
/** 拖动判定阈值（px）：小于该位移视为点击 */
const DRAG_START = 6
/** 抬手后抑制补发 click 的时长（ms） */
const CLICK_GUARD_MS = 320

const { priceHidden } = usePriceVisibility()

const deckRef = ref<HTMLElement | null>(null)
const brokenCovers = ref(new Set<string>())

/**
 * 虚拟轨道游标（可为小数）：卡片槽位由它对 n 取模算出，
 * 所以拖动时它跑多远都不会把卡片甩出渲染范围，只影响「哪一张转到正中」
 */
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

/**
 * 真实卡片在环上的范围（单侧槽位数）：收藏够多时整圈都是真卡，
 * 不够时（比如只有 5 件）只把最近的几张放上去，其余槽位用占位卡补满一圈
 */
const realRange = computed(() => {
  const n = count.value
  // 只有 1~2 件时，同一产品会绕到环的两侧重复出现，只留居中那一张
  if (n <= 2) return 0
  return Math.min(RING_RANGE, (n - 1) / 2)
})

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
 * 单张卡片的 3D 位置：只做「绕环心转到槽角 + 沿半径推到 R」两件事，
 * 近大远小、侧卡收窄、卡面在屏幕上的朝向，全部由浏览器按父级透视自己算
 */
const ringTransform = (slot: number, radiusScale = 1, scale = 1): string =>
  `translate(-50%, -50%) rotateY(${(slot * STEP_ANGLE).toFixed(3)}deg) translateZ(calc(var(--ring-card-w) * ${(RING_RADIUS * radiusScale).toFixed(4)})) scale(${scale})`

const cardStyle = (slot: number): Record<string, string> => {
  const angle = slot * STEP_ANGLE
  const rad = (angle * Math.PI) / 180
  // 深度系数：1 = 正对镜头（环的最前点），-1 = 环的正后方；
  // 只用来叠明暗/景深，位置与缩放已经交给 3D 变换
  const far = (1 - Math.cos(rad)) / 2
  // 停在中间的那张是焦点：不模糊、不透明、轻微放大
  const focused = Math.abs(slot) < 0.5
  // 离开「真实卡片范围」时淡出，交给占位卡接管，避免同一张卡在环上重复出现
  const fade = Math.min(1, Math.max(0, (realRange.value + 0.55 - Math.abs(slot)) / 0.55))
  // 侧卡的背光面在朝外的一侧；|sinθ| 越大（越转到侧面）背光越重
  const shade = Math.min(0.58, Math.abs(Math.sin(rad)) * 0.78)
  const innerShade = Math.min(0.34, Math.abs(Math.sin(rad)) * 0.5)
  // 景深：焦点外基准 2.2px，越靠环的后方再叠加一层，读到的是镜头焦点之外
  const blur = focused ? 0 : BLUR_OUT + far * 1.6
  return {
    transform: ringTransform(slot, 1, focused ? ACTIVE_SCALE : 1),
    opacity: ((focused ? 1 : OPACITY_OUT * (1 - far * 0.28)) * fade).toFixed(3),
    // 景深滤镜必须挂在 3D 变换元素本身上：挂到卡面子元素会触发 Chrome 把整个 3D 上下文拍平
    filter: `brightness(${(focused ? 1 : 0.96 - far * 0.34).toFixed(3)})${blur > 0.05 ? ` blur(${blur.toFixed(2)}px)` : ''}`,
    '--shade-dir': slot > 0 ? '270deg' : '90deg',
    '--shade-op': (shade * fade).toFixed(3),
    '--shade-dir-in': slot > 0 ? '90deg' : '270deg',
    '--shade-op-in': (innerShade * fade).toFixed(3),
    // 远处卡片的落地投影更小更淡
    '--elev': (focused ? 1 : 0.86 - far * 0.5).toFixed(3),
  }
}

/**
 * 占位卡：环上那些没有真实收藏的槽位。
 * 比真卡略往环心收一点，避免与真卡共面闪烁，同时读作「后面一层的空位」
 */
const ghostStyle = (slot: number): Record<string, string> => {
  const rad = (slot * STEP_ANGLE * Math.PI) / 180
  const far = (1 - Math.cos(rad)) / 2
  const fade = Math.min(1, Math.max(0, (Math.abs(slot) - realRange.value - 0.2) / 0.5))
  return {
    transform: ringTransform(slot, 0.94),
    opacity: ((1 - far * 0.55) * fade * 0.75).toFixed(3),
    filter: `brightness(${(1 - far * 0.45).toFixed(3)})${far > 0.08 ? ` blur(${(far * 3.4).toFixed(2)}px)` : ''}`,
  }
}

/** 环上一共多少个槽位（整圈） */
const SLOT_COUNT = Math.round(360 / STEP_ANGLE)

/** 占位卡槽位：把整圈铺满，收藏够多时被真卡的淡出自然盖掉 */
const ghosts = computed(() => {
  if (count.value < 3) return []
  const list: { key: string; style: Record<string, string> }[] = []
  for (let k = 0; k < SLOT_COUNT; k += 1) {
    // 让槽位随整圈一起转，转满一圈后回到同一组角度
    const slot = k - (((pos.value % SLOT_COUNT) + SLOT_COUNT) % SLOT_COUNT)
    const normalized = slot > SLOT_COUNT / 2 ? slot - SLOT_COUNT : slot
    if (Math.abs(normalized) > RING_RANGE) continue
    list.push({ key: `g${k}`, style: ghostStyle(normalized) })
  }
  return list
})

/**
 * 整圈要渲染的卡片：按「离镜头最近的槽位」折算每一件收藏的位置。
 *
 * 槽位对 n 取模，等于把虚拟轨道绕成环：游标 pos 快速拖动时即使越出 [n, 2n)，
 * 每件收藏也只是换到等价的槽位，不会像旧的「三份卡片虚拟轨道」那样整批落到渲染范围外
 * ——那正是快滑时环上突然空一片、停下才补回来的原因。
 * 同一件收藏在环上只出现一次，key 直接用它自己的 id，归一化平移 n 位也不会重建 DOM。
 */
const cards = computed<RingCard[]>(() => {
  const n = count.value
  if (n === 0) return []
  const selectedSet = new Set(props.selectedIds)
  const offlineSet = new Set(props.offlineIds)
  const list: RingCard[] = []
  for (let index = 0; index < n; index += 1) {
    const item = props.items[index]
    const raw = (((index - pos.value) % n) + n) % n
    // 折到 -n/2 ~ n/2：取离镜头最近的那一侧，永远走短路径
    const slot = raw > n / 2 ? raw - n : raw
    if (Math.abs(slot) > RING_RANGE) continue
    list.push({
      key: item.id,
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

/**
 * 拖动只在每一帧落一次账：
 * 高频 pointermove（120Hz 屏或鼠标高回报率下可达 200+ 次/秒）如果每次都写 pos，
 * 就要每帧重算 18 张卡的 3D 内联样式并读一次布局，主线程直接被打满、掉帧。
 * 这里把最新坐标存下来，用 requestAnimationFrame 合并到下一次绘制
 */
let moveRaf = 0
let latestX = 0
let latestY = 0
/** 拖动期间固定卡宽：避免每次换算都读 offsetWidth 触发强制同步布局 */
let dragCardWidth = 240

const cancelMoveRaf = () => {
  if (moveRaf) {
    window.cancelAnimationFrame(moveRaf)
    moveRaf = 0
  }
}

/** 相邻两张卡在环上的横向间距 ≈ 1.06 卡宽：手指拖多远卡片就转多远，不会拖不动/过冲 */
const applyDrag = () => {
  pos.value = startPos - (latestX - startX) / (dragCardWidth * 1.06)
}

const handlePointerDown = (event: PointerEvent) => {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  if (count.value <= 1) return
  cancelMoveRaf()
  pointerActive = true
  pointerId = event.pointerId
  startX = event.clientX
  startY = event.clientY
  latestX = startX
  latestY = startY
  startPos = Math.round(pos.value)
  dragCardWidth = cardWidth()
  cancelNormalize()
}

const handlePointerMove = (event: PointerEvent) => {
  if (!pointerActive || event.pointerId !== pointerId) return
  latestX = event.clientX
  latestY = event.clientY
  if (!dragging.value) {
    const deltaX = latestX - startX
    const deltaY = latestY - startY
    if (Math.abs(deltaX) < DRAG_START) return
    // 纵向滑动优先让给页面滚动，不抢手势
    if (Math.abs(deltaX) < Math.abs(deltaY)) {
      pointerActive = false
      return
    }
    dragging.value = true
    deckRef.value?.setPointerCapture?.(event.pointerId)
  }
  if (!moveRaf) {
    moveRaf = window.requestAnimationFrame(() => {
      moveRaf = 0
      applyDrag()
    })
  }
}

const handlePointerUp = (event: PointerEvent) => {
  if (!pointerActive || event.pointerId !== pointerId) return
  pointerActive = false
  cancelMoveRaf()
  if (!dragging.value) return
  dragging.value = false
  // 拖动结束浏览器仍会补发 click，这里压制一次，避免误触做单
  clickGuardUntil = Date.now() + CLICK_GUARD_MS
  latestX = event.clientX
  // 抬手这一下不丢：先补上最后一帧位移，再取整落位
  applyDrag()
  const deltaX = latestX - startX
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
  cancelMoveRaf()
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
  cancelMoveRaf()
  pointerActive = false
})
</script>

<style scoped lang="scss">
.fav-ring {
  // 卡片宽度是整圈环的基准：半径、卡片高度、舞台高度都由它等比推导
  --ring-card-w: clamp(96px, 26vw, 210px);
  // 透视距离：卡片的前后大小阶梯全由它决定，环上的旋转交给 3D 变换
  --ring-perspective: 1000px;

  padding: 4px 0 0;
}

.fav-ring__deck {
  position: relative;
  // 环被压成椭圆后的总高度：后半圈抬到画面上方，前景卡落到画面底部
  height: calc(var(--ring-card-w) * 2.95);
  overflow: hidden;
  perspective: var(--ring-perspective);
  perspective-origin: 50% 40%;
  touch-action: pan-y;
  cursor: grab;
  outline: none;

  // 台面光：环心一圈暖光，两侧压暗把椭圆的两端收进阴影
  &::before {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background:
      radial-gradient(56% 34% at 50% 58%, rgba(178, 138, 74, 0.2) 0%, rgba(178, 138, 74, 0) 74%),
      linear-gradient(
        90deg,
        rgba(52, 38, 20, 0.12) 0%,
        rgba(52, 38, 20, 0.03) 26%,
        rgba(52, 38, 20, 0) 50%,
        rgba(52, 38, 20, 0.03) 74%,
        rgba(52, 38, 20, 0.12) 100%
      );
  }

  // 台面：环心投在台面上的一枚椭圆阴影，把整圈卡片压在同一个平面上
  &::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 40%;
    width: calc(var(--ring-card-w) * 4.4);
    height: calc(var(--ring-card-w) * 1.5);
    transform: translate(-50%, -50%);
    border-radius: 50%;
    background: radial-gradient(closest-side, rgba(96, 72, 40, 0.16) 0%, rgba(96, 72, 40, 0.07) 58%, rgba(96, 72, 40, 0) 100%);
    pointer-events: none;
  }

  &.is-dragging {
    cursor: grabbing;

    .fav-ring__card,
    .fav-ring__ghost {
      transition: none;
    }
  }

  // 循环归一化的一帧：游标平移 n 位，关闭过渡让等价布局瞬间就位
  &.is-snapping .fav-ring__card,
  &.is-snapping .fav-ring__ghost {
    transition: none;
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 4px;
    border-radius: var(--r-lg);
  }
}

// 环本身：一个零尺寸的 3D 容器，整体前倾，正圆环因此被压成椭圆
.fav-ring__ring {
  position: absolute;
  left: 50%;
  top: 40%;
  width: 0;
  height: 0;
  transform-style: preserve-3d;
  transform: rotateX(var(--ring-pitch, -17deg));
}

.fav-ring__card,
.fav-ring__ghost {
  position: absolute;
  left: 0;
  top: 0;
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
}

// 占位卡：环上的空位，只留一圈淡淡的纸面与虚线边
.fav-ring__ghost {
  height: calc(var(--ring-card-w) * 1.42);
  border: 1px dashed var(--line);
  border-radius: var(--r-lg);
  background: linear-gradient(180deg, var(--surface-2) 0%, var(--surface) 100%);
  box-shadow: 0 calc(18px * var(--elev, 0.4)) calc(34px * var(--elev, 0.4)) -22px rgba(44, 31, 16, 0.4);
  pointer-events: none;
}

.fav-ring__card {
  // 卡片自己是 3D 变换元素：整段样式变化只走合成线程，快滑时不在主线程重排重绘
  backface-visibility: hidden;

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
  // 卡片内的字号随卡宽等比缩放：环变大变小，卡片内的排版比例始终一致
  font-size: calc(var(--ring-card-w) * 0.105);
  // 左侧留出竖排品牌名的书脊位
  padding-left: 1.9em;
  // GPU 合成：卡面单独成层，拖动时不在主线程重绘
  transform: translateZ(0);
  backface-visibility: hidden;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--surface);
  // 深投影：焦点卡投得最重，远处卡片收敛，读出「浮在台面上」
  box-shadow:
    0 calc(15px * var(--elev, 1)) calc(35px * var(--elev, 1)) rgba(24, 16, 8, 0.42),
    0 calc(4px * var(--elev, 1)) calc(10px * var(--elev, 1)) -5px rgba(24, 16, 8, 0.34);
  // 卡片自身的厚度：上缘一条浅色高光、下缘一道窄暗边，卡面才不像一张纸
  &::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: 4;
    border-radius: inherit;
    pointer-events: none;
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.9),
      inset 0 -1px 0 rgba(70, 52, 28, 0.16),
      inset 1px 0 0 rgba(255, 255, 255, 0.6);
  }

  // 背光面：外缘加深 + 内缘受影，把卡片「转过去」的那一面画出来（等效 slideShadow 暗角）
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
        rgba(14, 9, 4, var(--shade-op, 0)) 0%,
        rgba(14, 9, 4, 0) 56%
      ),
      linear-gradient(
        var(--shade-dir-in, 90deg),
        rgba(14, 9, 4, var(--shade-op-in, 0)) 0%,
        rgba(14, 9, 4, 0) 34%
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
  width: 1.9em;
  padding: 1em 0;
  border-right: 1px dashed var(--line);
  background: linear-gradient(180deg, var(--gold-soft) 0%, rgba(235, 217, 184, 0) 72%);
  writing-mode: vertical-rl;
  text-orientation: upright;
  font-size: 0.78em;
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
  padding: 1em 0.85em 0;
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
  font-size: 0.92em;
  letter-spacing: 0.1em;
  color: var(--faint);
}

// 已下架印章：深灰章条 + 细圆环衬底，与列表版同一套视觉语言
.fav-ring__stamp {
  position: absolute;
  top: 50%;
  left: 50%;
  padding: 0 0.6em;
  border-radius: 2px;
  background: rgba(46, 46, 46, 0.86);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.16);
  color: #fff;
  font-size: 0.88em;
  font-weight: 800;
  line-height: 1.45;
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
  margin: 0 1em 0 0;
  border-top: 1px dashed var(--line);
}

.fav-ring__info {
  flex: none;
  padding: 0.65em 1em 0.9em 0;
}

.fav-ring__eyebrow {
  margin: 0;
  font-size: 0.75em;
  line-height: 1.4;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--faint);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.fav-ring__name {
  margin: 0.2em 0 0;
  height: 2.56em;
  font-size: 1.22em;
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
  margin: 0.45em 0 0;
  color: var(--profit);
  font-variant-numeric: tabular-nums;

  .cur {
    font-size: 0.82em;
    font-weight: 600;
  }

  b {
    font-size: 1.55em;
    font-weight: 780;
    letter-spacing: -0.02em;
  }
}

.fav-ring__price-hidden {
  font-size: 0.9em;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--brand);
}

// 管理模式勾选点：右上角圆形指示，选中后实心打勾
.fav-ring__pick {
  position: absolute;
  top: 0.7em;
  right: 0.7em;
  z-index: 2;
  width: 1.6em;
  height: 1.6em;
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
      top: 18%;
      left: 34%;
      width: 26%;
      height: 48%;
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
    --ring-card-w: 240px;
    --ring-perspective: 1400px;
  }
}
</style>
