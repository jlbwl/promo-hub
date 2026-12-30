<template>
  <!--
    产品卡片翻卡：正面由调用方给出（大厅卡片 / 搜索结果卡片），绕竖轴翻出后露出背面的产品详情。
    背面是完整的详情页（复用 ProductDetailView），全屏铺满可视区并内部独立滚动。
  -->
  <Teleport to="body">
    <div
      class="card-flip"
      :class="{ 'is-open': isOpen, 'is-interactive': interactive, 'is-opaque': opaqueBackdrop }"
      :style="stageStyle"
      role="dialog"
      aria-modal="true"
      :aria-label="`${product.title || '产品'} 详情`"
    >
      <!-- 纸色底衬：翻到一半时挡住大厅，避免卡片背后透出列表 -->
      <div
        class="card-flip__backdrop"
        aria-hidden="true"
      />

      <!-- 正面：与来源卡片同款渲染，只作视觉，不接收任何交互 -->
      <div
        class="card-flip__face card-flip__face--front"
        aria-hidden="true"
        inert
      >
        <slot name="front" />
      </div>

      <!-- 背面：产品详情本体 -->
      <div class="card-flip__face card-flip__face--back">
        <div class="card-flip__scroll">
          <Suspense>
            <ProductDetailView
              :product-id="product.id"
              embedded
              @close="requestClose"
            />
            <template #fallback>
              <ProductDetailSkeleton nav />
            </template>
          </Suspense>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script lang="ts">
/**
 * 卡片在视口中的位置与尺寸（getBoundingClientRect 口径），用于让正面从原位置起翻
 */
export interface CardFlipOrigin {
  left: number
  top: number
  width: number
  height: number
}
</script>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ProductDetailSkeleton from './ProductDetailSkeleton.vue'

/**
 * 详情页按需加载：大厅首屏不因为这次改造多背一份详情代码，
 * 首次翻卡时才拉取（加载期间由 Suspense 的骨架占位兜底）
 */
const ProductDetailView = defineAsyncComponent(() => import('../views/ProductDetailView.vue'))

interface CardFlipProps {
  /** 被翻开的卡片（只用 id 取详情、title 作无障碍名称；正面由 front 插槽渲染） */
  product: { id: string; title?: string }
  /** 卡片当前位置：缺省（历史前进/直链进入）时按视口中心起翻 */
  origin?: CardFlipOrigin | null
  /** 由父级通知「开始翻回正面」，动画结束后 emit('closed') 供父级卸载 */
  closing?: boolean
  /**
   * 底衬一上来就不透明：翻卡来自悬浮面板（搜索面板）时，底下不是大厅而是被隐藏的面板，
   * 必须立刻用纸色铺满，避免翻到一半透出大厅
   */
  opaqueBackdrop?: boolean
}

const props = withDefaults(defineProps<CardFlipProps>(), {
  origin: null,
  closing: false,
  opaqueBackdrop: false
})

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'closed'): void
}>()

/** 与样式里的过渡时长保持一致（正面翻出 / 背面翻入同一时长） */
const FLIP_MS = 440
/** 关尾兜底：过渡未触发 transitionend 时按超时收尾，避免父级永远等不到 closed */
const CLOSE_GRACE_MS = 60

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

/** 是否已翻到背面（驱动两侧的 transform 过渡） */
const isOpen = ref(false)
/** 是否已翻完、可以操作背面：动画过程中背面不接点击，防止误触「去做单」 */
const interactive = ref(false)
/** 系统「减少动态效果」：直接落位、不做 3D 过渡 */
const reducedMotion = ref(false)

let reducedMotionQuery: MediaQueryList | null = null
let openTimer: ReturnType<typeof setTimeout> | null = null
let closeTimer: ReturnType<typeof setTimeout> | null = null
let closeRequested = false
let closedEmitted = false

/**
 * 卡片位置换算成 CSS 变量：
 * 正面按原矩形定位；背面以卡片中心为 transform-origin，从卡片大小展开到全屏
 */
const stageStyle = computed<Record<string, string>>(() => {
  const viewportWidth = typeof window === 'undefined' ? 375 : window.innerWidth || 375
  const viewportHeight = typeof window === 'undefined' ? 667 : window.innerHeight || 667
  // 没有卡片位置时按视口中心给一个默认起点，保证仍是从「一张卡」展开
  const box = props.origin ?? {
    left: (viewportWidth - Math.min(240, viewportWidth * 0.64)) / 2,
    top: (viewportHeight - Math.min(320, viewportHeight * 0.4)) / 2,
    width: Math.min(240, viewportWidth * 0.64),
    height: Math.min(320, viewportHeight * 0.4),
  }
  const centerX = box.left + box.width / 2
  const centerY = box.top + box.height / 2
  return {
    '--flip-left': `${box.left}px`,
    '--flip-top': `${box.top}px`,
    '--flip-width': `${box.width}px`,
    '--flip-height': `${box.height}px`,
    '--flip-origin-x': `${centerX}px`,
    '--flip-origin-y': `${centerY}px`,
    '--flip-scale': String(Math.min(1, Math.max(0.16, box.width / viewportWidth))),
  }
})

/** 同步系统动效偏好：初始值与 change 事件共用一套取值逻辑 */
const syncReducedMotion = (event?: MediaQueryListEvent): void => {
  reducedMotion.value = event ? event.matches : reducedMotionQuery?.matches === true
}

/**
 * 请求翻回正面：只发一次，实际关闭动作交给父级（含历史记录处理）
 */
const requestClose = (): void => {
  if (closeRequested || props.closing) return
  closeRequested = true
  emit('close')
}

/** 收起动画结束：通知父级卸载，父级卸载后再恢复大厅卡片的显示 */
const finishClose = (): void => {
  if (closedEmitted) return
  closedEmitted = true
  emit('closed')
}

const clearTimers = (): void => {
  if (openTimer !== null) {
    clearTimeout(openTimer)
    openTimer = null
  }
  if (closeTimer !== null) {
    clearTimeout(closeTimer)
    closeTimer = null
  }
}

/** Esc 关闭：键盘用户与桌面调试的兜底出口 */
const handleKeydown = (event: KeyboardEvent): void => {
  if (event.key !== 'Escape') return
  event.stopPropagation()
  requestClose()
}

// 动效偏好在挂载前先取一次，保证「减少动态效果」下首帧就是背面
if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  reducedMotionQuery = window.matchMedia(REDUCED_MOTION_QUERY)
  syncReducedMotion()
}

onMounted(() => {
  reducedMotionQuery?.addEventListener?.('change', syncReducedMotion)
  document.addEventListener('keydown', handleKeydown)

  if (reducedMotion.value) {
    // 无动画降级：直接呈现背面
    isOpen.value = true
    interactive.value = true
    return
  }
  // 双 rAF：先让浏览器提交「未翻转」的初始样式，过渡才会真正播放
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      isOpen.value = true
      openTimer = setTimeout(() => {
        openTimer = null
        interactive.value = true
      }, FLIP_MS)
    })
  })
})

watch(
  () => props.closing,
  (closing) => {
    if (!closing) return
    clearTimers()
    // 动画进行中再次触发：直接改回未翻转状态，过渡会从当前帧自然回退
    isOpen.value = false
    interactive.value = false
    if (reducedMotion.value) {
      finishClose()
      return
    }
    closeTimer = setTimeout(() => {
      closeTimer = null
      finishClose()
    }, FLIP_MS + CLOSE_GRACE_MS)
  }
)

onBeforeUnmount(() => {
  clearTimers()
  reducedMotionQuery?.removeEventListener?.('change', syncReducedMotion)
  document.removeEventListener('keydown', handleKeydown)
})
</script>

<style scoped lang="scss">
$flip-duration: 440ms;
$flip-ease: cubic-bezier(0.33, 0.78, 0.3, 1);

.card-flip {
  position: fixed;
  inset: 0;
  // 底栏（500/501）、大厅吸顶（20）之上，Vant 弹层（2000+）之下
  z-index: 900;
  perspective: 1400px;
  perspective-origin: 50% 45%;
  overflow: hidden;
  -webkit-tap-highlight-color: transparent;
  // 注意：这里不能写 touch-action: none —— 它会连背面内部的上下滚动一起禁掉
}

.card-flip__backdrop {
  position: absolute;
  inset: 0;
  background: var(--paper);
  opacity: 0;
  transition: opacity 200ms var(--ease, ease);
  pointer-events: none;
}

.card-flip.is-open .card-flip__backdrop {
  opacity: 1;
}

// 来自悬浮面板：底衬立即不透明（面板已让位，不能透出大厅）
.card-flip.is-opaque .card-flip__backdrop {
  opacity: 1;
  transition: none;
}

// 两张面孔都不接交互：交互只在翻完后交给背面（is-interactive）
.card-flip__face {
  position: absolute;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  will-change: transform, opacity;
  pointer-events: none;
}

// 正面：落在卡片原位置，绕自身竖轴翻出
.card-flip__face--front {
  left: var(--flip-left);
  top: var(--flip-top);
  width: var(--flip-width);
  height: var(--flip-height);
  transform-origin: 50% 50%;
  transform: rotateY(0deg) scale(1);
  transition: transform $flip-duration $flip-ease;

  // 正面插槽内容按正面矩形铺满：大厅卡片撑满高度，搜索结果行宽度随矩形
  :deep(.product-card) {
    height: 100%;
  }

  :deep(.result-row) {
    width: 100%;
    height: 100%;
  }
}

.card-flip.is-open .card-flip__face--front {
  transform: rotateY(-96deg) scale(1.04);
}

// 背面：全屏，以卡片中心为轴从卡片尺寸展开
.card-flip__face--back {
  inset: 0;
  transform-origin: var(--flip-origin-x, 50%) var(--flip-origin-y, 50%);
  transform: rotateY(90deg) scale(var(--flip-scale, 0.32));
  opacity: 0;
  overflow: hidden;
  background: var(--paper);
  transition: transform $flip-duration $flip-ease, opacity 220ms var(--ease, ease);
}

.card-flip.is-open .card-flip__face--back {
  transform: rotateY(0deg) scale(1);
  opacity: 1;
}

.card-flip.is-interactive .card-flip__face--back {
  pointer-events: auto;
}

// 背面内部滚动容器：详情页的导航栏 / 底部操作栏是 fixed，会固定在背面面板上，
// 只有正文在这里滚动，滚到底不会把滚动链传回大厅
.card-flip__scroll {
  position: absolute;
  inset: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  touch-action: pan-y;
}

// 系统开启「减少动态效果」：不做位移动画，直接落位
@media (prefers-reduced-motion: reduce) {
  .card-flip__backdrop,
  .card-flip__face {
    transition: none;
  }
}
</style>
