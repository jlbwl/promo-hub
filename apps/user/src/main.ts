import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
// 函数式组件（showToast/showConfirmDialog）的样式不会被 VantResolver 自动按需引入，需在入口显式引入
import 'vant/es/toast/style'
import 'vant/es/dialog/style'
import 'vant/es/image-preview/style'
// 图片懒加载指令：van-image 的 lazy-load 依赖全局注册的 v-lazy，VantResolver 不会自动注册指令
import Lazyload from 'vant/es/lazyload'
import { showToast } from 'vant'
import { setSessionExpiredHandler } from '@promo/shared/utils/request'
import './styles/theme.scss'
import './styles/global.scss'

/**
 * 真实可视高度（--vh = 1vh 对应的 px）：移动端浏览器 / 微信地址栏、工具栏未收起时，
 * 100vh 按包含工具栏的大视口计算，页面会比可视区高，顶部内容被顶出屏幕。
 * 把 window.innerHeight 写入 CSS 变量，CSS 用 calc(var(--vh, 1vh) * 100) 兜底；
 * 统一在入口挂一次监听（横竖屏切换、地址栏收展、键盘弹起都会触发 resize），避免各页面重复挂。
 */
const syncViewportHeight = (): void => {
  document.documentElement.style.setProperty('--vh', `${window.innerHeight * 0.01}px`)
}

// 挂载前先算一次，首屏即按真实可视高度布局
syncViewportHeight()
window.addEventListener('resize', syncViewportHeight)

// 创建应用实例
const app = createApp(App)

// 注册路由
app.use(router)

// 注册图片懒加载（默认 preLoad 1.3，提前视口约 30% 预加载，滚动时无明显闪烁）
app.use(Lazyload)

// 会话彻底失效时走路由跳转登录页，避免整页刷新丢失正在填写的内容
setSessionExpiredHandler(() => {
  const current = router.currentRoute.value
  if (current.path === '/login') return
  showToast('登录已过期，请重新登录')
  router.replace({ path: '/login', query: { redirect: current.fullPath } })
})

// 挂载到 DOM
app.mount('#app')
