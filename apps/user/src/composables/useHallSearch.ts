import { ref } from 'vue'

/**
 * 产品大厅「聚焦搜索」面板的开关状态 + 背景滚动锁定。
 *
 * 触发入口在底部导航（TabbarLayout 中间凸起的搜索键）与大厅顶部搜索入口（HomeView，仅桌面端渲染），
 * 面板本体渲染在大厅页，两者不在同一条组件链上，因此用模块级状态共享，
 * 与 usePriceVisibility 采用同一套「模块级单例 + useXxx 读取」写法。
 */
const visible = ref(false)

/**
 * 背景滚动锁定的目标容器。
 *
 * 大厅页面本身不滚动：html / body / #app 都是 height: 100%，真正滚动的是布局层的
 * .tabbar-content 容器（见 TabbarLayout）。因此「记录 window.pageYOffset + 把 body
 * 设成 position: fixed / top: -偏移」这套经典写法在这里拿到的偏移恒为 0，冻结不住
 * 背景，还会打乱 100dvh 的弹性布局；这里把同一套「记录偏移 → 冻结 → 关闭时写回偏移」
 * 的思路落到真正的滚动容器上。
 */
const SCROLL_CONTAINER_SELECTOR = '.tabbar-content'

/** 被冻结的滚动容器（null 表示当前没有锁定）与冻结前的滚动位置 */
let lockedEl: HTMLElement | null = null
let lockedTop = 0
/** 文档级滚动位置：随窗口滚动一并记录 / 还原，覆盖文档本身滚动的场景 */
let lockedWindowTop = 0

/** 冻结背景滚动：关掉容器的滚动能力，弹层内的滑动不会再传给背后的产品列表 */
const freezeBackground = () => {
  // 面板已打开时重复调用（如搜索结果再触发一次 open）：沿用第一次记录的偏移
  if (lockedEl) return
  lockedWindowTop = window.pageYOffset
  const el = document.querySelector<HTMLElement>(SCROLL_CONTAINER_SELECTOR)
  if (!el) return
  lockedEl = el
  lockedTop = el.scrollTop
  el.style.overflowY = 'hidden'
  // 少数内核在 overflow 变化时会把 scrollTop 归零：立刻写回，避免打开弹层时背景跳到顶部
  if (el.scrollTop !== lockedTop) el.scrollTop = lockedTop
}

/** 解冻背景滚动：恢复容器样式，并把停留位置还原到打开弹层前 */
const unfreezeBackground = () => {
  const el = lockedEl
  if (!el) return
  lockedEl = null
  el.style.removeProperty('overflow-y')
  if (el.scrollTop !== lockedTop) el.scrollTop = lockedTop
  if (window.pageYOffset !== lockedWindowTop) window.scrollTo(0, lockedWindowTop)
  lockedTop = 0
  lockedWindowTop = 0
}

/**
 * 打开搜索弹层：冻结背景滚动后展开面板
 * 绑定：底栏中间凸起的搜索键（其他 Tab 页先跳回大厅）、大厅顶部搜索入口（桌面端）
 */
export const openSearchPopup = () => {
  freezeBackground()
  visible.value = true
}

/**
 * 关闭搜索弹层：收起面板并还原背景滚动位置
 * 绑定：遮罩点击、输入框 Esc、软键盘「搜索 / 完成」键（面板内 close() 抛出的 update:show）
 */
export const closeSearchPopup = () => {
  visible.value = false
  unfreezeBackground()
}

/** 离开大厅页 / 切换账号时收敛，避免下次进入大厅时残留打开态与锁定的背景 */
export const resetHallSearch = closeSearchPopup

export const useHallSearch = () => ({
  visible,
  open: openSearchPopup,
  close: closeSearchPopup,
})
