import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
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
app.use(ElementPlus, { locale: zhCn })
app.mount('#app')
