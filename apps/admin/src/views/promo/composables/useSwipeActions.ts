import { reactive, ref } from 'vue'

/** 左滑操作面板宽度：纵向按钮条固定宽度，需与样式中的 .swipe-actions 宽度保持一致 */
export const SWIPE_ACTION_WIDTH = 70

/**
 * 移动端卡片左滑操作（与仪表盘页手势规则一致）
 *
 * - 8px 内不判定方向；横向位移大于纵向才接管
 * - 松手位移过半展开，否则回弹；已展开右滑收起
 * - 同一列表同时只展开一张，点正文收起
 */
export function useSwipeActions() {
  const openId = ref<string | null>(null)
  const dragState = reactive({ id: '', startX: 0, startY: 0, dx: 0, tracking: false })

  const offsetOf = (id: string): number => {
    const base = openId.value === id ? -SWIPE_ACTION_WIDTH : 0
    const drag = dragState.tracking && dragState.id === id ? dragState.dx : 0
    return Math.min(0, Math.max(-SWIPE_ACTION_WIDTH, base + drag))
  }

  const onTouchStart = (id: string, event: TouchEvent) => {
    if (openId.value && openId.value !== id) openId.value = null
    const touch = event.touches[0]
    dragState.id = id
    dragState.startX = touch.clientX
    dragState.startY = touch.clientY
    dragState.dx = 0
    dragState.tracking = false
  }

  const onTouchMove = (id: string, event: TouchEvent) => {
    if (dragState.id !== id) return
    const touch = event.touches[0]
    const dx = touch.clientX - dragState.startX
    const dy = touch.clientY - dragState.startY
    if (!dragState.tracking) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
      // 纵向意图优先：交还页面滚动，不劫持
      if (Math.abs(dy) >= Math.abs(dx)) {
        dragState.id = ''
        return
      }
      dragState.tracking = true
    }
    dragState.dx = dx
    if (event.cancelable) event.preventDefault()
  }

  const onTouchEnd = (id: string) => {
    if (dragState.id !== id) return
    const dx = dragState.dx
    const tracked = dragState.tracking
    dragState.id = ''
    dragState.tracking = false
    dragState.dx = 0
    if (!tracked) return
    const base = openId.value === id ? -SWIPE_ACTION_WIDTH : 0
    const finalOffset = Math.min(0, Math.max(-SWIPE_ACTION_WIDTH, base + dx))
    openId.value = finalOffset <= -SWIPE_ACTION_WIDTH / 2 ? id : null
  }

  /** 点击卡片正文收起；执行操作后也用它收起 */
  const close = () => {
    openId.value = null
  }

  return { openId, dragState, offsetOf, onTouchStart, onTouchMove, onTouchEnd, close }
}
