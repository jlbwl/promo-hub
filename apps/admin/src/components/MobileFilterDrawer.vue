<template>
  <el-drawer
    v-model="visible"
    direction="btt"
    :size="size"
    class="mobile-filter-drawer"
    append-to-body
  >
    <template #header>
      <span class="mobile-filter-drawer__title">{{ title }}</span>
    </template>
    <div class="mobile-filter-drawer__body">
      <slot />
    </div>
    <template #footer>
      <div class="mobile-filter-drawer__footer">
        <el-button
          class="filter-reset-btn"
          @click="emit('reset')"
        >
          重置
        </el-button>
        <el-button
          type="primary"
          class="filter-confirm-btn"
          @click="handleConfirm"
        >
          确定
        </el-button>
      </div>
    </template>
  </el-drawer>
</template>

<script setup lang="ts">
// 移动端筛选抽屉：由筛选按钮触发，内容按视口高度滚动，底部固定确定/重置
import { ref } from 'vue'

withDefaults(defineProps<{
  title?: string
  size?: string
}>(), {
  title: '筛选',
  size: '80%',
})

const emit = defineEmits<{
  confirm: []
  reset: []
}>()

const visible = ref(false)

const open = () => {
  visible.value = true
}

const close = () => {
  visible.value = false
}

const handleConfirm = () => {
  emit('confirm')
  visible.value = false
}

defineExpose({ open, close })
</script>

<style lang="scss">
// 抽屉 teleport 到 body，样式不能 scoped
.mobile-filter-drawer {
  /* 键盘弹起时整体上移并按遮挡高度收缩，确定/重置按钮始终可见。
     bottom 需覆盖 Element Plus 的 .el-drawer.btt { bottom: 0 } */
  bottom: var(--admin-keyboard-height, 0px) !important;
  max-height: calc(88vh - var(--admin-keyboard-height, 0px));

  .el-drawer__header {
    margin-bottom: 0;
    padding: 14px 16px 10px;
    color: #303133;
  }

  .mobile-filter-drawer__title {
    font-size: 16px;
    font-weight: 600;
  }

  .el-drawer__body {
    padding: 4px 16px 16px;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  .mobile-filter-drawer__body {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .el-drawer__footer {
    padding: 12px 16px calc(12px + env(safe-area-inset-bottom, 0px));
    border-top: 1px solid #ebeef5;
  }

  .mobile-filter-drawer__footer {
    display: flex;
    gap: 10px;
  }

  .mobile-filter-drawer__footer .el-button {
    flex: 1;
    margin-left: 0;
    min-height: 44px;
  }

  // 抽屉内控件统一满宽，避免沿用桌面固定宽度导致裁切
  .el-input,
  .el-select,
  .el-date-editor {
    width: 100% !important;
    max-width: none;
  }

  .el-form-item {
    margin-bottom: 0;
  }
}

// 抽屉内日期面板固定 322px 宽且随 popper 定位，窄屏会超出视口；
// 统一改为视口居中浮层，保证 320 宽下也能完整看到日历
.admin-date-popper {
  position: fixed !important;
  top: 50% !important;
  left: 50% !important;
  transform: translate(-50%, -50%) !important;
  max-width: calc(100vw - 8px);
}
</style>
