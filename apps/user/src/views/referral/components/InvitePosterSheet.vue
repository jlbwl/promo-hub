<template>
  <van-popup
    :show="show"
    round
    position="center"
    class="poster-popup"
    @update:show="handleShow"
  >
    <div class="poster-container">
      <div class="poster-header">
        <span class="poster-title">邀请海报</span>
        <button
          type="button"
          class="poster-close"
          aria-label="关闭海报"
          @click="handleShow(false)"
        >
          <van-icon
            name="cross"
            size="16"
          />
        </button>
      </div>

      <div
        v-if="loading"
        class="poster-state"
      >
        <van-loading size="22" />
        <p>海报生成中…</p>
      </div>
      <img
        v-else-if="image"
        :src="image"
        alt="邀请海报"
        class="poster-image"
      >
      <div
        v-else
        class="poster-state"
      >
        <p>海报生成失败</p>
        <van-button
          size="small"
          plain
          @click="emit('retry')"
        >
          重新生成
        </van-button>
      </div>

      <p
        v-if="image"
        class="poster-tip"
      >
        长按图片保存，或截图分享给好友
      </p>
    </div>
  </van-popup>
</template>

<script setup lang="ts">
defineProps<{
  show: boolean
  image: string
  loading: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'retry'): void
}>()

const handleShow = (value: boolean) => {
  emit('update:show', value)
}
</script>

<style scoped lang="scss">
.poster-container {
  width: min(78vw, 360px);
  padding: 16px 16px 18px;
  background: var(--paper);
}

.poster-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.poster-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
}

.poster-close {
  display: grid;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--muted);
  background: transparent;
  border: 0;
  place-items: center;
}

.poster-image {
  display: block;
  width: 100%;
  border-radius: var(--r-md);
  box-shadow: var(--shadow-pop);
}

.poster-state {
  display: grid;
  min-height: 300px;
  color: var(--muted);
  font-size: 12px;
  place-content: center;
  justify-items: center;
  gap: 12px;
}

.poster-tip {
  margin: 10px 0 0;
  text-align: center;
  font-size: 11px;
  color: var(--muted);
}
</style>