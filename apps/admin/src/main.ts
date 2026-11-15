import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { ElLoading } from 'element-plus'
// 按需引入模式下，服务类组件（Message/MessageBox）与指令需手动引入样式
import 'element-plus/es/components/loading/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'
import App from './App.vue'
import router from './router'
import { setSessionExpiredHandler } from '@promo/shared/utils/request'
import './styles/global.scss'

const app = createApp(App)
app.use(createPinia())
app.use(router)

// 会话彻底失效时走路由跳转：redirect 用 router 内部路径（不含 /admin 基路径），
// 避免基路径被 LoginView 再次拼接成 /admin/admin/dashboard
setSessionExpiredHandler(() => {
  const current = router.currentRoute.value
  if (current.path === '/login') return
  router.replace({ path: '/login', query: { redirect: current.fullPath } })
})
// 全局注册 v-loading 指令
app.use(ElLoading)
app.mount('#app')
