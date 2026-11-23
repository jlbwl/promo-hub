import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { ElLoading } from 'element-plus'
// 按需引入模式下，服务类 API（Message/MessageBox）与 v-loading 指令需手动引入样式
import 'element-plus/es/components/loading/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'
import App from './App.vue'
import router from './router'
import { setSessionExpiredHandler } from '@promo/shared/utils/request'
import { redirectToLoginOnSessionExpired } from './router/sessionExpired'
import './styles/global.scss'

const app = createApp(App)
app.use(createPinia())
app.use(router)

// 会话彻底失效走路由跳转：不整页刷新（避免丢表单与刷新循环），
// 登录页据 expired=1 显示过期提示，redirect 保留失效前的页面供登录后回跳
setSessionExpiredHandler(() => redirectToLoginOnSessionExpired(router))
// 全局注册 v-loading 指令
app.use(ElLoading)
app.mount('#app')
