<template>
  <!-- 顶部标题头：纹理卡 + 标题区 + 分割线 + 统计标签（收藏 / 交单 / 佣金三页共用） -->
  <div class="page-mast-wrap">
    <section class="page-mast">
      <div
        v-if="$slots.actions"
        class="page-mast__actions"
      >
        <slot name="actions" />
      </div>
      <div class="page-mast__inner">
        <div class="page-mast__head">
          <slot name="title" />
        </div>
        <slot name="subtitle" />
        <template v-if="$slots.stats">
          <div class="page-mast__divider" />
          <slot name="stats" />
        </template>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
/**
 * 顶部标题头容器（纯展示）
 *
 * 结构对齐佣金概览卡：右上操作绝对定位、分割线以上为标题、以下为统计标签。
 * 版心由父级用 --mast-max 覆写（默认 1180，收藏页 880），保证卡片边缘与下方列表同一列。
 */
</script>

<style scoped lang="scss">
.page-mast-wrap {
  padding: 12px 14px 4px;
}

.page-mast {
  position: relative;
  overflow: hidden;
  padding: 18px 16px 16px;
  border-radius: 14px;
  color: var(--mast-ink);
  background: var(--mast);
  border: 1px solid var(--mast-line);

  &::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: repeating-linear-gradient(
      96deg,
      var(--stripe) 0 1px,
      transparent 1px 7px
    );
  }
}

.page-mast__inner {
  position: relative;
  z-index: 1;
}

.page-mast__actions {
  position: absolute;
  top: 12px;
  right: 14px;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 10px;
}

// 分割线：与佣金概览卡的统计行上边线同一位置
.page-mast__divider {
  height: 1px;
  background: var(--mast-line);
}

@include desktop {
  .page-mast-wrap {
    max-width: var(--mast-max, 1180px);
    margin: 0 auto;
    padding: 16px 24px 4px;
  }
}
</style>
