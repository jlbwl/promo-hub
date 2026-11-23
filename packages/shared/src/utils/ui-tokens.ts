/**
 * 移动端交互手势的唯一参数源。
 *
 * 左滑操作菜单（SwipeActionCell）与各页面共用这里的常量，
 * 页面内不得再自定义同类阈值或另写一套 offset/触摸判定逻辑，
 * 否则同一项目里会出现多种「滑多远才展开」「多快回弹」的手感。
 */
export const SWIPE = {
  /** 左缘让位距离（px）：范围内起手交给页面/系统返回手势 */
  edgeGuard: 24,
  /** 轴判定死区（px）：小于该位移视为点击抖动，不判定方向 */
  axisDeadZone: 6,
  /** 横向接管权重：|dx| > |dy| × 该值才认定为横向意图，否则交还纵向滚动 */
  axisRatio: 1.2,
  /** 吸附阈值：位移超过操作区宽度的该比例即展开，否则回弹 */
  thresholdRatio: 0.5,
  /** 越界阻尼系数：边界外的位移按比例衰减，避免硬截断 */
  damping: 0.3,
  /** 吸附/回弹动画时长（秒）：SwipeActionCell 与 Vant van-swipe-cell 共用 */
  duration: 0.25,
  /** 吸附/回弹缓动曲线 */
  easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
  /** 单个操作按钮宽度（px）：三端统一基准值 */
  actionWidth: 72,
  /** 长文案操作按钮宽度（px）：在基准值上增加 16px，保证 5 字标签不换行 */
  actionWidthLong: 88,
  /** 拖拽结束后吞掉误点击的时间窗口（ms） */
  clickSuppressMs: 300,
  /**
   * 左滑卡片圆角：由容器统一裁切，页面不再各写一份 border-radius。
   * 需要异形外观时覆写 --swipe-radius，不要在页面里补 clip-path。
   */
  cardRadius: '12px',
} as const

/**
 * 左滑手势的 CSS 变量下发。
 *
 * SwipeActionCell 在根节点上绑定这组变量；仍在使用 Vant van-swipe-cell 的列表
 * （apps/user）把它绑定在列表容器上，行内样式通过继承读取，
 * 这样三端的动画时长、缓动、按钮宽度、圆角都只有一份数值来源。
 */
export const swipeStyleVars = (): Record<string, string> => ({
  '--swipe-duration': `${SWIPE.duration}s`,
  '--swipe-easing': SWIPE.easing,
  '--swipe-action-width': `${SWIPE.actionWidth}px`,
  '--swipe-action-width-long': `${SWIPE.actionWidthLong}px`,
  '--swipe-radius': SWIPE.cardRadius
})
