import { onBeforeUnmount, onMounted } from 'vue'

/** 键盘遮挡高度写入的 CSS 变量，默认 0px（未弹键盘时不影响布局） */
const KEYBOARD_VAR = '--admin-keyboard-height'

/**
 * 由布局视口与可视视口差值推算软键盘遮挡高度。
 * iOS 键盘只缩小 visualViewport，Android 还会缩小 innerHeight，
 * 因此取两者差值中仍被遮挡的部分；小于阈值视为浏览器工具栏等噪声。
 */
export function computeKeyboardInset(params: {
  innerHeight: number
  viewportHeight: number
  viewportOffsetTop?: number
}): number {
  const offsetTop = params.viewportOffsetTop || 0
  const obscured = params.innerHeight - params.viewportHeight - offsetTop
  return obscured > 120 ? Math.round(obscured) : 0
}

/**
 * 软键盘让位：监听 visualViewport 变化，把键盘遮挡高度写进 CSS 变量，
 * 供弹窗、底部抽屉与底部操作条收缩让位；键盘收起后自动归零恢复。
 */
export function useKeyboardInset() {
  const viewport = typeof window !== 'undefined' ? window.visualViewport : null
  if (!viewport) return

  let frame = 0

  const apply = () => {
    frame = 0
    const inset = computeKeyboardInset({
      innerHeight: window.innerHeight,
      viewportHeight: viewport.height,
      viewportOffsetTop: viewport.offsetTop,
    })
    document.documentElement.style.setProperty(KEYBOARD_VAR, `${inset}px`)
  }

  const schedule = () => {
    if (frame) return
    frame = window.requestAnimationFrame(apply)
  }

  const reset = () => {
    if (frame) {
      window.cancelAnimationFrame(frame)
      frame = 0
    }
    document.documentElement.style.setProperty(KEYBOARD_VAR, '0px')
  }

  onMounted(() => {
    apply()
    viewport.addEventListener('resize', schedule)
    viewport.addEventListener('scroll', schedule)
    // 旋转屏幕时键盘必然收起，直接归零避免残留
    window.addEventListener('orientationchange', reset)
  })

  onBeforeUnmount(() => {
    viewport.removeEventListener('resize', schedule)
    viewport.removeEventListener('scroll', schedule)
    window.removeEventListener('orientationchange', reset)
    reset()
  })
}
