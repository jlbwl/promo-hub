<template>
  <ProfileView v-if="signedIn" />
  <GuestProfileView v-else />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import ProfileView from '../ProfileView.vue'
import GuestProfileView from './GuestProfileView.vue'

/**
 * 「我的」入口：按当前是否有登录态分流
 * - 已登录（主账户/员工）：渲染原有 ProfileView，行为完全不变
 * - 访客（无 token）：渲染暖米白访客页，不再跳登录页
 * 这里只读一次 localStorage：登录/退出都会伴随路由跳转，组件会重新挂载。
 */
const signedIn = computed(() => !!localStorage.getItem('user_token') || !!localStorage.getItem('employee_token'))
</script>
