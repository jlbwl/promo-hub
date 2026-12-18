<template>
  <!-- 导出 Excel：交单中心与佣金信息共用同一套按钮呈现，避免两处样式漂移 -->
  <van-button
    class="export-excel-button"
    size="mini"
    plain
    type="primary"
    icon="down"
    :loading="props.loading"
    :disabled="props.disabled"
    @click="emit('click')"
  >
    导出 Excel
  </van-button>
</template>

<script setup lang="ts">
const props = defineProps<{
  /** 导出进行中：按钮进入 loading 态并阻止重复点击 */
  loading?: boolean
  /** 无数据可导出时禁用 */
  disabled?: boolean
}>()

const emit = defineEmits<{
  (e: 'click'): void
}>()
</script>

<style scoped lang="scss">
.export-excel-button {
  flex-shrink: 0;
}
</style>
