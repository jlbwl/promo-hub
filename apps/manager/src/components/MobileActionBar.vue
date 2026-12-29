<template>
  <!-- 页面移动端贴底操作栏：teleport 到布局层（.mobile-main 之外），
       随骨架 flex 排在 Tabbar 之上，不使用 position: fixed，
       规避 iOS 下 -webkit-overflow-scrolling 容器成为 fixed 包含块的问题 -->
  <Teleport to="#mobile-action-host">
    <div
      class="mobile-action-bar"
      :class="{ 'is-stretch': stretch }"
    >
      <slot />
    </div>
  </Teleport>
</template>

<script setup lang="ts">
// 按钮默认右对齐紧凑排列；stretch 时按钮均分整行（多按钮详情页用）
withDefaults(defineProps<{
  stretch?: boolean
}>(), {
  stretch: false
})
</script>

<style lang="scss" scoped>
.mobile-action-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  background-color: #ffffff;
  box-shadow: 0 -2px 8px rgba(0, 0, 0, 0.06);

  :deep(.el-button) {
    flex: none;
    min-width: 88px;
    min-height: 44px;
    margin-left: 0;
  }

  &.is-stretch :deep(.el-button) {
    flex: 1;
    min-width: 0;
  }
}
</style>
