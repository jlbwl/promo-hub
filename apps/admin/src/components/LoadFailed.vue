<template>
  <!-- 列表加载失败：整块失败态给重试入口；已有数据时退化为顶部提示条 -->
  <div
    class="load-failed"
    :class="{ 'is-compact': compact }"
    role="alert"
  >
    <el-icon class="load-failed__icon">
      <WarningFilled />
    </el-icon>
    <div class="load-failed__content">
      <p class="load-failed__title">
        {{ message }}
      </p>
      <p
        v-if="hint"
        class="load-failed__hint"
      >
        {{ hint }}
      </p>
    </div>
    <el-button
      class="load-failed__retry"
      size="small"
      type="primary"
      plain
      :loading="retrying"
      @click="emit('retry')"
    >
      重试
    </el-button>
  </div>
</template>

<script setup lang="ts">
import { WarningFilled } from '@element-plus/icons-vue'

withDefaults(defineProps<{
  /** 失败说明 */
  message?: string
  /** 补充提示，留空只显示标题 */
  hint?: string
  /** 重试请求进行中 */
  retrying?: boolean
  /** 紧凑模式：列表已有旧数据时只在顶部提示 */
  compact?: boolean
}>(), {
  message: '数据加载失败',
  hint: '请检查网络连接后重试',
  retrying: false,
  compact: false,
})

const emit = defineEmits<{
  retry: []
}>()
</script>

<style lang="scss" scoped>
.load-failed {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px 20px;
  text-align: center;
}

.load-failed__icon {
  font-size: 32px;
  color: var(--el-color-danger);
}

.load-failed__content {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.load-failed__title {
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.load-failed__hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.load-failed__retry {
  min-width: 88px;
  margin-top: 4px;
}

/* 紧凑模式：横向一行，放在列表上方提示刷新失败但保留旧数据 */
.load-failed.is-compact {
  flex-direction: row;
  gap: 8px;
  justify-content: flex-start;
  padding: 10px 12px;
  margin-bottom: 12px;
  text-align: left;
  background-color: var(--el-color-danger-light-9);
  border: 1px solid var(--el-color-danger-light-7);
  border-radius: 8px;
}

.load-failed.is-compact .load-failed__icon {
  flex: none;
  font-size: 18px;
}

.load-failed.is-compact .load-failed__content {
  flex: 1;
  min-width: 0;
}

.load-failed.is-compact .load-failed__title {
  font-size: 13px;
}

.load-failed.is-compact .load-failed__retry {
  flex: none;
  min-width: 0;
  margin-top: 0;
}
</style>
