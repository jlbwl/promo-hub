import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'
import { resolve } from 'path'
import { devMockApiPlugin } from './dev/mockApi'

export default defineConfig(({ mode }) => {
  // 第三个参数传空字符串：同时读取 .env* 与进程环境变量（含 `DEV_MOCK=1 pnpm dev:manager`）
  const env = loadEnv(mode, __dirname, '')
  // 只有显式 DEV_MOCK=1 才挂载本地 mock 插件；默认关闭
  const enableDevMock = env.DEV_MOCK === '1'

  return {
    base: '/manager/',
    plugins: [
      vue(),
      // Element Plus 按需引入：仅打包模板中用到的组件及其样式
      Components({
        resolvers: [ElementPlusResolver()],
        dts: 'src/components.d.ts',
      }),
      // devMockApiPlugin 自身 apply: 'serve'，且需 DEV_MOCK=1 才挂载；生产构建不会包含
      ...(enableDevMock ? [devMockApiPlugin()] : []),
    ],
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            // 第三方 UI 依赖单独成块，改善缓存命中
            'element-plus': ['element-plus'],
            'element-plus-icons': ['@element-plus/icons-vue'],
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src'),
        '@promo/shared': resolve(__dirname, '../../packages/shared/src'),
      },
    },
    server: {
      port: 3002,
      proxy: {
        '/api': {
          target: 'http://localhost:3000',
          changeOrigin: true,
          // 与生产 Nginx 行为对齐：转发时剥离 /api 前缀（API 业务路由无 /api 前缀）
          rewrite: (path) => path.replace(/^\/api/, ''),
        },
        '/uploads': {
          target: 'http://localhost:3000',
          changeOrigin: true,
        },
      },
    },
    css: {
      preprocessorOptions: {
        scss: {
          additionalData: `@use "@/styles/variables.scss" as *;`,
        },
      },
    },
  }
})
