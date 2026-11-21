import { ref } from 'vue'

/** 触发刷新的下拉距离（指示器高度） */
export const PULL_THRESHOLD = 64

/**
 * 移动端下拉刷新（仅移动端使用，桌面端不挂载）
 *
 * - 只在下拉方向、且所在滚动容器已在顶部时生效
 * - 横向手势不触发，避免与卡片左滑冲突
 * - 触底后松手：达到阈值调用 onRefresh，返回后收起指示器
 */
export function usePullRefresh(onRefresh: () => Promise<unknown>) {
  const pulling = ref(false)
  const refreshing = ref(false)
  const distance = ref(0)
  let startX = 0
  let startY = 0
  let active = false

  const scrollTopOf = (el: HTMLElement | null): number => {
    let node: HTMLElement | null = el
    while (node) {
      const style = getComputedStyle(node)
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) {
        return node.scrollTop
      }
      node = node.parentElement
    }
    return window.scrollY || document.documentElement.scrollTop
  }

  const reset = () => {
    pulling.value = false
    distance.value = 0
  }

  const onTouchStart = (event: TouchEvent) => {
    if (refreshing.value) return
    // 仅移动端断点生效，避免触屏桌面端出现无提示刷新
    if (!window.matchMedia('(max-width: 768px)').matches) return
    if (scrollTopOf(event.currentTarget as HTMLElement) > 0) return
    const touch = event.touches[0]
    startX = touch.clientX
    startY = touch.clientY
    active = true
    reset()
  }

  const onTouchMove = (event: TouchEvent) => {
    if (!active || refreshing.value) return
    const touch = event.touches[0]
    const dy = touch.clientY - startY
    const dx = touch.clientX - startX
    if (dy <= 0) {
      active = false
      reset()
      return
    }
    // 横向意图优先，交给卡片左滑
    if (dy <= Math.abs(dx)) return
    if (scrollTopOf(event.currentTarget as HTMLElement) > 0) {
      active = false
      reset()
      return
    }
    pulling.value = true
    // 阻尼：手指移动的 1/2 作为指示器高度，上限 96px
    distance.value = Math.min(96, Math.round(dy / 2))
    if (event.cancelable) event.preventDefault()
  }

  const onTouchEnd = async () => {
    if (!active) return
    active = false
    pulling.value = false
    if (distance.value < PULL_THRESHOLD || refreshing.value) {
      reset()
      return
    }
    refreshing.value = true
    distance.value = PULL_THRESHOLD
    try {
      await onRefresh()
    } finally {
      refreshing.value = false
      reset()
    }
  }

  return { pulling, refreshing, distance, onTouchStart, onTouchMove, onTouchEnd }
}
