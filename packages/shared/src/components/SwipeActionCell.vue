<template>
  <!-- 左滑露出操作：受控展开，同一列表由父级保证只展开一个 -->
  <div
    ref="cellRef"
    class="swipe-cell"
    :class="{ 'is-open': open, 'is-revealing': revealing }"
    :style="cellVars"
    role="group"
    :tabindex="disabled ? -1 : 0"
    :aria-label="ariaLabel"
    @keydown="handleKeydown"
    @focusin="handleFocusIn"
  >
    <!-- 展开控件：唯一承载 aria-expanded 的元素，视觉隐藏且不进 Tab 序列；
         读屏浏览到它时可读出「已展开 / 已折叠」，键盘仍由行根统一接管 -->
    <button
      v-if="!disabled"
      type="button"
      class="swipe-a11y-toggle"
      tabindex="-1"
      :aria-expanded="open"
      :aria-controls="actionsId"
      :aria-label="open ? '收起操作菜单' : '展开操作菜单'"
      @click="emit('update:open', !open)"
    />
    <div
      ref="contentRef"
      class="swipe-cell-content"
      :class="{ 'is-dragging': dragging }"
      :style="contentStyle"
      @pointerdown="handlePointerDown"
      @pointermove="handlePointerMove"
      @pointerup="handlePointerUp"
      @pointercancel="handlePointerUp"
      @click.capture="handleClickCapture"
      @transitionend="handleTransitionEnd"
      @dragstart.prevent
    >
      <slot />
    </div>
    <div
      :id="actionsId"
      ref="actionsRef"
      class="swipe-cell-actions"
      role="group"
      aria-label="操作"
      :inert="!(open || dragging)"
    >
      <slot
        name="actions"
        :open="open"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { SWIPE, swipeStyleVars } from '@promo/shared/utils/ui-tokens'

const props = withDefaults(defineProps<{
  /** 是否展开（受控） */
  open?: boolean
  /** 禁用滑动 */
  disabled?: boolean
  /** 无障碍名称；不传时读取行内容首段文本 */
  label?: string
}>(), {
  open: false,
  disabled: false,
  label: ''
})

const emit = defineEmits<{
  (event: 'update:open', value: boolean): void
}>()

// 操作区容器的稳定唯一 id：供隐藏展开控件的 aria-controls 引用
const actionsId = `swipe-actions-${useId()}`

// 左缘起手交给系统/页面返回手势，卡片滑动不从边缘起手
const EDGE_GUARD = SWIPE.edgeGuard
const AXIS_LOCK_DISTANCE = SWIPE.axisDeadZone

// 手势参数下发给样式，避免同一数值在脚本与 SCSS 各写一份
const cellVars = swipeStyleVars()

const cellRef = ref<HTMLElement | null>(null)
const contentRef = ref<HTMLElement | null>(null)
const actionsRef = ref<HTMLElement | null>(null)
const actionsWidth = ref(0)
const offset = ref(0)
const dragging = ref(false)

// 无障碍名称：优先用调用方传入的 label，否则在行获得焦点时读取内容首段文本
const focusedLabel = ref('')
const ariaLabel = computed(() => props.label || focusedLabel.value || '左滑操作')

const handleFocusIn = () => {
  if (props.label) return
  const text = contentRef.value?.innerText?.replace(/\s+/g, ' ').trim() || ''
  if (text && text !== focusedLabel.value) focusedLabel.value = text.slice(0, 40)
}

/**
 * 键盘开合：← 展开、→ 收起、Enter/Space 切换、Esc 收起。
 * 只在行本身获得焦点时接管方向键，内部按钮/输入框的按键不受影响。
 */
const handleKeydown = (event: KeyboardEvent) => {
  if (props.disabled) return
  const target = event.target as HTMLElement | null
  if (target?.closest('input, textarea, [contenteditable="true"]')) return
  if (event.key === 'Escape' && props.open) {
    event.preventDefault()
    emit('update:open', false)
    cellRef.value?.focus()
    return
  }
  if (event.target !== cellRef.value) return
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    if (!props.open) emit('update:open', true)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    if (props.open) emit('update:open', false)
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    emit('update:open', !props.open)
  }
}

let startX = 0
let startY = 0
let startOffset = 0
let axis: 'x' | 'y' | null = null
let pointerId: number | null = null
let moved = false
let suppressClick = false
let suppressTimer: ReturnType<typeof setTimeout> | null = null
let resizeObserver: ResizeObserver | null = null

// 收起动画结束后彻底移除 transform，让内容层回到非合成层
const settled = ref(true)

const contentStyle = computed(() => {
  const shouldAnimate = !dragging.value
  // 静止收起时不下发 transform，避免常驻合成层在滚动回弹时脱离裁切露出操作层
  const hasTransform = dragging.value || offset.value !== 0 || !settled.value
  return {
    transform: hasTransform ? `translate3d(${offset.value}px, 0, 0)` : 'none',
    transition: shouldAnimate ? `transform ${SWIPE.duration}s ${SWIPE.easing}` : 'none'
  }
})

// 操作层是否允许绘制：拖动中、有位移或已展开时才显示，
// 收起后延迟到收起动画结束再隐藏，避免回弹/惯性滚动时操作项闪现
const revealing = computed(() => dragging.value || offset.value !== 0 || props.open)

// 位移变化即进入合成层，直到收起动画结束后再释放
watch(offset, (value) => {
  if (value !== 0) settled.value = false
})

const handleTransitionEnd = (event: TransitionEvent) => {
  if (event.propertyName !== 'transform') return
  if (!dragging.value && offset.value === 0) settled.value = true
}

// 渲染后测量操作区宽度，操作按钮数量变化时同步
const measure = () => {
  actionsWidth.value = actionsRef.value?.offsetWidth || 0
  if (props.open && !dragging.value) offset.value = -actionsWidth.value
  else if (!props.open && !dragging.value) offset.value = 0
}

const suppressNextClick = () => {
  suppressClick = true
  if (suppressTimer) clearTimeout(suppressTimer)
  suppressTimer = setTimeout(() => {
    suppressClick = false
    suppressTimer = null
  }, SWIPE.clickSuppressMs)
}

const handleClickCapture = (event: MouseEvent) => {
  if (!suppressClick) return
  event.preventDefault()
  event.stopPropagation()
}

const resetDrag = () => {
  if (pointerId !== null && contentRef.value?.hasPointerCapture(pointerId)) {
    contentRef.value.releasePointerCapture(pointerId)
  }
  pointerId = null
  axis = null
  moved = false
  dragging.value = false
}

const handlePointerDown = (event: PointerEvent) => {
  if (props.disabled) return
  if (event.pointerType === 'mouse' && event.button !== 0) return
  // 左缘起手交给页面返回手势，避免与返回冲突
  if (event.clientX <= EDGE_GUARD) return
  const target = event.target as HTMLElement | null
  if (target?.closest('input, textarea, [contenteditable="true"]')) return

  startX = event.clientX
  startY = event.clientY
  startOffset = offset.value
  axis = null
  pointerId = event.pointerId
  moved = false
}

const handlePointerMove = (event: PointerEvent) => {
  if (pointerId === null || event.pointerId !== pointerId) return
  const dx = event.clientX - startX
  const dy = event.clientY - startY

  if (!axis) {
    if (Math.abs(dx) < AXIS_LOCK_DISTANCE && Math.abs(dy) < AXIS_LOCK_DISTANCE) return
    if (Math.abs(dx) > Math.abs(dy) * SWIPE.axisRatio) {
      // 关闭态右滑：不拦截，交给左缘返回或页面自身
      if (dx > 0 && startOffset === 0) {
        axis = 'y'
        return
      }
      axis = 'x'
      dragging.value = true
      contentRef.value?.setPointerCapture(event.pointerId)
    } else {
      // 纵向滚动/下拉刷新开始，展开的卡片自动收起
      axis = 'y'
      if (props.open) emit('update:open', false)
      return
    }
  }

  if (axis !== 'x' || actionsWidth.value === 0) return
  moved = true
  if (event.cancelable) event.preventDefault()

  // 两侧轻微阻尼，避免硬边界
  let next = startOffset + dx
  if (next > 0) next *= SWIPE.damping
  const min = -actionsWidth.value
  if (next < min) next = min + (next - min) * SWIPE.damping
  offset.value = next
}

const handlePointerUp = () => {
  if (pointerId === null) return
  if (axis === 'x') {
    const shouldOpen = offset.value < -actionsWidth.value * SWIPE.thresholdRatio
    offset.value = shouldOpen ? -actionsWidth.value : 0
    emit('update:open', shouldOpen)
    if (moved) suppressNextClick()
  } else if (!moved && props.open) {
    // 展开态轻点卡片：收起，并吞掉这次点击
    emit('update:open', false)
    suppressNextClick()
  }
  resetDrag()
}

// 外部收起（点其它区域、滚动、切换卡片）时跟随动画
watch(() => props.open, (open) => {
  if (dragging.value) return
  offset.value = open ? -actionsWidth.value : 0
})

// 展开态的统一收起：落到本卡片以外的按下，或任意滚动容器发生滚动，都收回。
// 各端原先每个列表各写一份 window pointerdown/scroll 监听，这里收敛为组件行为。
const handleOutsidePointerDown = (event: PointerEvent) => {
  const root = cellRef.value
  if (!root || root.contains(event.target as Node | null)) return
  emit('update:open', false)
}

const handleScrollClose = () => {
  emit('update:open', false)
}

let outsideCloseBound = false

const bindOutsideClose = (bind: boolean) => {
  if (typeof window === 'undefined' || outsideCloseBound === bind) return
  // 捕获阶段：滚动容器不是 window 时也要收到，点击被内部元素 stopPropagation 时也要收到
  if (bind) {
    window.addEventListener('pointerdown', handleOutsidePointerDown, true)
    window.addEventListener('scroll', handleScrollClose, true)
  } else {
    window.removeEventListener('pointerdown', handleOutsidePointerDown, true)
    window.removeEventListener('scroll', handleScrollClose, true)
  }
  outsideCloseBound = bind
}

watch(() => props.open, bindOutsideClose, { immediate: true })

onMounted(() => {
  measure()
  if (typeof ResizeObserver !== 'undefined' && actionsRef.value) {
    resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(actionsRef.value)
  }
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (suppressTimer) clearTimeout(suppressTimer)
  bindOutsideClose(false)
  resetDrag()
})
</script>

<style lang="scss" scoped>
.swipe-cell {
  position: relative;
  /* 卡片外观的唯一出口：圆角写在根节点，内容层与操作层一起被硬裁切，
     页面不要再各写一份 border-radius / clip-path */
  overflow: hidden;
  border-radius: var(--swipe-radius);
  /* 底色可被宿主覆写：admin/manager 走 Element Plus 白底，user 端可换成自己的纸色 */
  background-color: var(--swipe-cell-bg, #ffffff);
  /* 硬裁切操作层：滚动/回弹时合成层不会越过圆角裁切区露出来 */
  contain: paint;
  isolation: isolate;

  /* 键盘聚焦时给出可见焦点环，避免行进入 Tab 序列后无反馈 */
  &:focus-visible {
    outline: 2px solid var(--el-color-primary, #409eff);
    outline-offset: -2px;
  }

  /* 按压流光框：与用户端产品大厅同一套金色（#e6a23c + #f5c77e）、2px 边缘框；
     mask 合成只画边框不遮内容；根节点 contain: paint 会裁掉外发光，故不叠加 box-shadow */
  &::before {
    content: '';
    position: absolute;
    z-index: 2;
    inset: 0;
    padding: 2px;
    border-radius: inherit;
    background: conic-gradient(from var(--press-flow-angle, 0deg), #e6a23c, #f5c77e 90deg, #e6a23c 180deg, #f5c77e 270deg, #e6a23c 360deg);
    -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
    -webkit-mask-composite: xor;
    mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
    mask-composite: exclude;
    opacity: 0;
    transition: opacity 0.15s ease;
    pointer-events: none;
  }

  &:active::before {
    opacity: 1;
    animation: swipe-cell-press-flow 1.6s linear infinite;
  }

  /* 触屏按压体验：长按不弹系统菜单、不选中文字；桌面端保留文字选择能力 */
  @media (hover: none) {
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
  }

  /* 视觉隐藏的展开控件：保留在可访问性树中，不参与布局，也不进入 Tab 序列 */
  .swipe-a11y-toggle {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    white-space: nowrap;
    border: 0;
    clip-path: inset(50%);
  }
}

.swipe-cell-content {
  position: relative;
  z-index: 1;
  /* 内容层自身不透底，圆角卡片的四个角不会透出下方操作色块 */
  background-color: var(--swipe-cell-bg, #ffffff);
  touch-action: pan-y;
}

.swipe-cell-content.is-dragging {
  will-change: transform;
  user-select: none;
}

.swipe-cell-actions {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 0;
  display: flex;
  align-items: stretch;
  /* 收起后不绘制操作层，滚动/回弹/合成时不可能露出；展开时立即可见 */
  visibility: hidden;
  transition: visibility 0s linear var(--swipe-duration);
}

.swipe-cell.is-revealing .swipe-cell-actions {
  visibility: visible;
  transition: visibility 0s;
}

.swipe-cell-actions :deep(.swipe-action) {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--swipe-action-width);
  min-height: 44px;
  height: 100%;
  padding: 0 8px;
  border: none;
  color: #ffffff;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.2;
  text-align: center;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  &:active {
    filter: brightness(0.94);
  }

  &.is-edit {
    background-color: var(--el-color-primary, #409eff);
  }

  /* 只读查看类操作：与编辑同为主色蓝 */
  &.is-payment {
    background-color: var(--el-color-primary, #409eff);
  }

  &.is-publish,
  &.is-success {
    background-color: var(--el-color-success, #67c23a);
  }

  &.is-offline {
    background-color: var(--el-color-warning, #e6a23c);
  }

  &.is-danger {
    background-color: var(--el-color-danger, #f56c6c);
  }

  /* 每日收单：标记/取消文案较长，加宽保证可读 */
  &.is-received,
  &.is-unmarked {
    width: var(--swipe-action-width-long);
  }

  /* 不可用操作：保留在菜单中但置灰，点击时由列表说明原因
     user 端没有 Element Plus，fallback 保证同一灰阶在三端成立 */
  &.is-disabled {
    background-color: var(--el-fill-color-dark, #f5f7fa);
    color: var(--el-text-color-placeholder, #c0c4cc);
    cursor: not-allowed;

    &:active {
      filter: none;
    }
  }
}

/* scoped 块内声明并引用同名 keyframes：编译器会一起哈希改名，引用不会失配 */
@keyframes swipe-cell-press-flow {
  to {
    --press-flow-angle: 360deg;
  }
}
</style>

<style lang="scss">
/* 流光角度变量注册为 <angle> 才能平滑插值（全局规则，custom property 不参与 scoped 改名）；
   不支持 @property 的旧浏览器退化为静态金框 */
@property --press-flow-angle {
  syntax: '<angle>';
  initial-value: 0deg;
  inherits: false;
}
</style>
