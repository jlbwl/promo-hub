<template>
  <!-- 通用底部弹层：遮罩轻微模糊、顶部圆角、底部上滑；标题栏固定，内容区独立滚动 -->
  <van-popup
    :show="show"
    position="bottom"
    round
    teleport="body"
    overlay-class="app-sheet-overlay"
    class="app-sheet-popup"
    :style="popupStyle"
    @update:show="onPopupShow"
  >
    <div
      class="app-sheet"
      :class="{ 'app-sheet--dragging': dragging }"
      :style="dragStyle"
    >
      <div
        class="app-sheet__header"
        @touchstart="onTouchStart"
        @touchmove="onTouchMove"
        @touchend="onTouchEnd"
        @touchcancel="onTouchEnd"
      >
        <h3 class="app-sheet__title">
          {{ title }}
        </h3>
        <van-icon
          name="cross"
          class="app-sheet__close"
          @click="requestClose"
        />
      </div>

      <div class="app-sheet__body">
        <slot />
      </div>

      <div
        v-if="$slots.footer"
        class="app-sheet__footer"
      >
        <slot name="footer" />
      </div>
    </div>
  </van-popup>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

defineProps<{
  show: boolean
  title: string
}>()

/**
 * 只发出关闭请求，不直接改 show：调用方可先做「未保存内容」确认，
 * 取消时保持弹层打开。遮罩点击、右上角 X、下滑都走这里。
 */
const emit = defineEmits<{ 'update:show': [value: boolean] }>()

/** 键盘高度超过该阈值才认为弹出了原生键盘 */
const KEYBOARD_MIN_OFFSET = 80
/** 下滑超过该距离松手即关闭 */
const SWIPE_CLOSE_THRESHOLD = 100

/** 原生键盘弹起时把弹层顶到可视区底部，输入框不被遮挡 */
const keyboardOffset = ref(0)

/** 下滑拖拽偏移：抬手后回弹或关闭 */
const dragY = ref(0)
const dragging = ref(false)
let dragStartY = 0

const popupStyle = computed(() => ({
  bottom: `${keyboardOffset.value}px`,
  maxHeight: `calc(100dvh - ${keyboardOffset.value}px - 8px)`,
}))

const dragStyle = computed(() =>
  dragY.value ? { transform: `translateY(${dragY.value}px)` } : undefined
)

const requestClose = () => {
  emit('update:show', false)
}

const onPopupShow = (value: boolean) => {
  emit('update:show', value)
}

const onTouchStart = (event: TouchEvent) => {
  dragStartY = event.touches[0]?.clientY ?? 0
  dragging.value = true
}

const onTouchMove = (event: TouchEvent) => {
  if (!dragging.value) return
  const currentY = event.touches[0]?.clientY ?? 0
  dragY.value = Math.max(0, currentY - dragStartY)
}

const onTouchEnd = () => {
  if (!dragging.value) return
  dragging.value = false
  const shouldClose = dragY.value > SWIPE_CLOSE_THRESHOLD
  dragY.value = 0
  if (shouldClose) requestClose()
}

const syncKeyboardOffset = () => {
  const viewport = window.visualViewport
  if (!viewport) return
  const offset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
  keyboardOffset.value = offset > KEYBOARD_MIN_OFFSET ? offset : 0
}

onMounted(() => {
  window.visualViewport?.addEventListener('resize', syncKeyboardOffset)
  window.visualViewport?.addEventListener('scroll', syncKeyboardOffset)
})

onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener('resize', syncKeyboardOffset)
  window.visualViewport?.removeEventListener('scroll', syncKeyboardOffset)
})
</script>

<style lang="scss">
// 遮罩由 Vant 渲染在弹层外层，无法使用 scoped：半透明 + 轻微模糊背景
.app-sheet-overlay {
  background: rgba(38, 29, 18, 0.55);
  backdrop-filter: blur(3px);
  -webkit-backdrop-filter: blur(3px);
}
</style>

<style scoped lang="scss">
.app-sheet-popup {
  overflow: hidden;
  background: transparent;
  border-radius: 16px 16px 0 0;
}

.app-sheet {
  display: flex;
  flex-direction: column;
  max-height: inherit;
  background: var(--surface);
  border-radius: 16px 16px 0 0;
  transition: transform 0.22s ease;

  &--dragging {
    transition: none;
  }
}

.app-sheet__header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  padding: 18px 20px;
  background: var(--mast);
  border-bottom: 1px solid var(--mast-bottom);
  // 下拉关闭：禁止浏览器接管标题栏的纵向手势
  touch-action: none;
}

.app-sheet__title {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
  letter-spacing: 0.01em;
  color: var(--mast-ink);
}

.app-sheet__close {
  padding: 4px;
  font-size: 20px;
  color: var(--mast-muted);
  cursor: pointer;
  transition: all 0.2s;

  &:hover {
    color: var(--mast-ink);
    transform: rotate(90deg);
  }
}

.app-sheet__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
  padding-bottom: 16px;
}

.app-sheet__footer {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
  background: var(--surface);

  :deep(.van-button) {
    height: 44px;
    font-size: 14px;
  }
}

@include desktop {
  .app-sheet {
    max-width: 640px;
    margin: 0 auto;
  }
}
</style>
