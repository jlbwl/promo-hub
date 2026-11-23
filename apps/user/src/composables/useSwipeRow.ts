import { ref } from 'vue'
import { SWIPE, swipeStyleVars } from '@promo/shared/utils/ui-tokens'

/**
 * 左滑行列表的页面级状态与触摸轴判定。
 *
 * 设计约束：
 * 1. 「哪一行展开」只在这里保存（openId），行内不保存，保证同一时间只有一行展开；
 * 2. 关闭态菜单用 visibility: hidden 不参与绘制，拖拽期间通过 draggingId 放行；
 * 3. 触摸监听只做横/纵轴判定，不改位移；位移仍由 Vant（transform）或行组件完成；
 * 4. 监听以 passive 方式绑定（由模板上的 .passive 修饰符声明），不阻塞原生滚动；
 * 5. 轴判定参数取自 SWIPE，与 SwipeActionCell（admin/manager）同一套手感，
 *    页面不要再写死死区或横轴权重。
 */

/** 行实例只需 close()，真实实例由 Vant SwipeCell 提供（本项目只用右侧菜单） */
export interface SwipeRowCell {
  close: (side: 'left' | 'right') => void
}

export function useSwipeRow () {
  /** 当前展开的行 id，空字符串表示全部收起 */
  const openId = ref('')
  /** 正在横向拖拽的行 id，用于临时放行菜单绘制 */
  const draggingId = ref('')

  // 行实例注册表：用于「打开一行时收起其它行」
  const cells: Record<string, SwipeRowCell> = {}

  let touchId = ''
  let startX = 0
  let startY = 0
  let axis: 'pending' | 'x' | 'y' = 'pending'

  const registerCell = (id: string, cell: SwipeRowCell) => {
    cells[id] = cell
  }

  /** 行卸载时移除实例，避免向已卸载组件发起 close() */
  const unregisterCell = (id: string) => {
    delete cells[id]
  }

  /** 该行是否需要绘制菜单（展开或拖拽中） */
  const isActive = (id: string): boolean => openId.value === id || draggingId.value === id

  /** 打开某一行，并收起其它行 */
  const handleOpen = (id: string) => {
    const previous = openId.value
    openId.value = id
    if (previous && previous !== id) {
      cells[previous]?.close('right')
    }
  }

  /** 行关闭：只有当前展开行才清除标记，避免收起其它行时误清 */
  const handleClose = (id: string) => {
    if (openId.value === id) {
      openId.value = ''
    }
  }

  /** 触摸开始：记录起点，等待轴判定 */
  const handleTouchStart = (id: string, event: TouchEvent) => {
    if (event.touches.length !== 1) return
    touchId = id
    startX = event.touches[0].clientX
    startY = event.touches[0].clientY
    axis = 'pending'
  }

  /** 触摸移动：只判定主方向，横向时放行菜单绘制 */
  const handleTouchMove = (event: TouchEvent) => {
    if (!touchId || axis !== 'pending' || event.touches.length !== 1) return
    const dx = event.touches[0].clientX - startX
    const dy = event.touches[0].clientY - startY
    if (Math.abs(dx) < SWIPE.axisDeadZone && Math.abs(dy) < SWIPE.axisDeadZone) return
    axis = Math.abs(dx) > Math.abs(dy) * SWIPE.axisRatio ? 'x' : 'y'
    if (axis === 'x') {
      draggingId.value = touchId
    }
  }

  /** 触摸结束/取消：清空拖拽标记，收起态由 CSS 延迟隐藏 */
  const handleTouchEnd = () => {
    touchId = ''
    axis = 'pending'
    draggingId.value = ''
  }

  /** 列表结构变化（如切换管理模式）时整体复位 */
  const reset = () => {
    touchId = ''
    axis = 'pending'
    draggingId.value = ''
    openId.value = ''
  }

  return {
    openId,
    draggingId,
    /** 绑定在列表容器上的手势变量，行内样式通过继承取同一组数值 */
    styleVars: swipeStyleVars(),
    /** van-swipe-cell 的吸附阈值，与 SwipeActionCell 的 thresholdRatio 同值 */
    threshold: SWIPE.thresholdRatio,
    registerCell,
    unregisterCell,
    isActive,
    handleOpen,
    handleClose,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    reset,
  }
}
