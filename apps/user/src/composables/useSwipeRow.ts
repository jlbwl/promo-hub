import { ref, useId } from 'vue'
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
 *    页面不要再写死死区或横轴权重；
 * 6. 键盘可达性与 SwipeActionCell 对齐：行可聚焦，左右方向键开合，Esc 收起；
 *    展开状态由行内视觉隐藏的展开控件通过 aria-expanded 暴露；
 * 7. 左缘 24px 内起手不参与滑动，让位给系统/页面返回手势。
 */

/** 行实例只需 open()/close()，真实实例由 Vant SwipeCell 提供（本项目只用右侧菜单） */
export interface SwipeRowCell {
  open: (side: 'left' | 'right') => void
  close: (side: 'left' | 'right') => void
  $el?: HTMLElement
}

export function useSwipeRow () {
  /** 当前展开的行 id，空字符串表示全部收起 */
  const openId = ref('')
  /** 正在横向拖拽的行 id，用于临时放行菜单绘制 */
  const draggingId = ref('')

  // 本列表实例的唯一前缀：区别于同页其它列表，保证操作区 id 全局唯一且稳定
  const instanceId = useId()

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

  /** 该行是否已展开（供 aria-expanded 使用，不含拖拽态） */
  const isRowOpen = (id: string): boolean => openId.value === id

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

  /** 键盘/程序化展开：同步 Vant 位移与页面级展开标记 */
  const openRow = (id: string) => {
    handleOpen(id)
    cells[id]?.open('right')
  }

  /** 键盘/程序化收起：同步 Vant 位移与页面级展开标记 */
  const closeRow = (id: string) => {
    cells[id]?.close('right')
    handleClose(id)
  }

  /**
   * 行级键盘操作：← 展开、→/Esc 收起、Enter/Space 切换。
   * 输入框内不接管按键，避免影响资金号等表单输入。
   */
  const handleRowKeydown = (id: string, event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null
    if (target?.closest('input, textarea, [contenteditable="true"]')) return
    const open = openId.value === id
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (!open) openRow(id)
    } else if (event.key === 'ArrowRight' || event.key === 'Escape') {
      if (open) {
        event.preventDefault()
        closeRow(id)
        cells[id]?.$el?.focus()
      }
    } else if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
      event.preventDefault()
      if (open) {
        closeRow(id)
      } else {
        openRow(id)
      }
    }
  }

  /** 触摸开始：记录起点，等待轴判定 */
  const handleTouchStart = (id: string, event: TouchEvent) => {
    if (event.touches.length !== 1) return
    // 左缘起手交给页面/系统返回手势，不进入滑动判定
    if (event.touches[0].clientX <= SWIPE.edgeGuard) return
    touchId = id
    startX = event.touches[0].clientX
    startY = event.touches[0].clientY
    axis = 'pending'
  }

  /**
   * 捕获阶段拦截左缘起手：Vant SwipeCell 自带触摸监听，
   * 仅在页面级停止判定无法阻止位移，需要在列表容器捕获阶段终止事件。
   */
  const handleEdgeTouchCapture = (event: TouchEvent) => {
    if (event.touches.length !== 1) return
    if (event.touches[0].clientX > SWIPE.edgeGuard) return
    event.stopImmediatePropagation()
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

  /** 操作区容器的稳定唯一 id：行 id 只保留合法字符，前缀区分列表实例 */
  const rowActionsId = (id: string): string =>
    `swipe-actions-${instanceId}-${id.replace(/[^\w-]/g, '_')}`

  /**
   * 绑定到 van-swipe-cell 根节点的辅助属性：组名 + 单一 Tab 停靠点。
   * 展开状态不放在 group 上，改由行内隐藏展开控件承载。
   */
  const swipeRowAttrs = (label: string, disabled = false) => ({
    role: 'group',
    tabindex: disabled ? undefined : 0,
    'aria-label': label,
  })

  /**
   * 行内视觉隐藏的展开控件属性：承载 aria-expanded 与 aria-controls。
   * tabindex=-1 保证不新增 Tab 停靠点；读屏双击时走 click 事件开合。
   */
  const swipeToggleAttrs = (id: string) => {
    const open = openId.value === id
    return {
      type: 'button' as const,
      tabindex: -1,
      'aria-controls': rowActionsId(id),
      'aria-expanded': open,
      'aria-label': open ? '收起操作菜单' : '展开操作菜单',
    }
  }

  /** 隐藏展开控件的激活：与键盘 Enter/Space 共用同一套开合逻辑 */
  const toggleRow = (id: string) => {
    if (openId.value === id) {
      closeRow(id)
    } else {
      openRow(id)
    }
  }

  return {
    openId,
    draggingId,
    /** 绑定在列表容器上的手势变量，行内样式通过继承取同一组数值 */
    styleVars: swipeStyleVars(),
    /** van-swipe-cell 的吸附阈值，与 SwipeActionCell 的 thresholdRatio 同值 */
    threshold: SWIPE.thresholdRatio,
    /** 与 SwipeActionCell 共用的操作按钮宽度 */
    actionWidth: SWIPE.actionWidth,
    actionWidthLong: SWIPE.actionWidthLong,
    registerCell,
    unregisterCell,
    isActive,
    isRowOpen,
    swipeRowAttrs,
    rowActionsId,
    swipeToggleAttrs,
    toggleRow,
    handleOpen,
    handleClose,
    openRow,
    closeRow,
    handleRowKeydown,
    handleTouchStart,
    handleEdgeTouchCapture,
    handleTouchMove,
    handleTouchEnd,
    reset,
  }
}
