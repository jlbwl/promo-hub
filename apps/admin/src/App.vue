<template>
  <el-config-provider :locale="zhCn">
    <router-view />
  </el-config-provider>
</template>

<script setup lang="ts">
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import { useKeyboardInset } from './composables/useKeyboardInset'

// 全局监听软键盘，弹层与底部按钮据此让位
useKeyboardInset()
</script>
