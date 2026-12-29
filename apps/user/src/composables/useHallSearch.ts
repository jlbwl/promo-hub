import { ref } from 'vue'

/**
 * 产品大厅「聚焦搜索」面板的开关状态。
 *
 * 触发入口在底部导航（TabbarLayout 中间凸起的搜索键）与大厅顶部搜索入口（HomeView，仅桌面端渲染），
 * 面板本体渲染在大厅页，两者不在同一条组件链上，因此用模块级状态共享，
 * 与 usePriceVisibility 采用同一套「模块级单例 + useXxx 读取」写法。
 */
const visible = ref(false)

/** 打开面板（底部导航从其他页面唤起时，由调用方先跳回大厅） */
export const openHallSearch = () => {
  visible.value = true
}

/** 收起面板 */
export const closeHallSearch = () => {
  visible.value = false
}

/** 离开大厅页 / 切换账号时收敛，避免下次进入大厅时残留打开态 */
export const resetHallSearch = () => {
  visible.value = false
}

export const useHallSearch = () => ({
  visible,
  open: openHallSearch,
  close: closeHallSearch,
})
