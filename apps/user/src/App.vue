<template>
  <router-view />
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { onMounted } from 'vue'
import { useAuth } from './composables/useAuth'
import { loadPriceVisibility } from './composables/usePriceVisibility'

// 初始化认证状态
const { checkAuth } = useAuth()

// 页面加载时检查认证状态
onMounted(async () => {
  logger.debug('[App] 初始化，检查认证状态...')
  await checkAuth()
  logger.debug('[App] 认证状态检查完成')
  // 价格可见性尽早取：列表渲染前拿到值，避免价格先显示再被遮掉
  void loadPriceVisibility()
})
</script>

<style>
/* 根组件无需额外样式，全局样式在 global.scss 中定义 */
</style>
