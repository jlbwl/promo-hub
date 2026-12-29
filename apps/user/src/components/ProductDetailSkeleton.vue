<template>
  <!--
    产品详情骨架占位：翻卡背面在详情接口返回前展示，
    结构与详情页首屏一致（浅色主视觉 + 白色正文卡片），避免翻过来先看到空白
  -->
  <div
    class="detail-skeleton"
    aria-hidden="true"
  >
    <div
      v-if="nav"
      class="detail-skeleton__nav"
    />
    <div class="detail-skeleton__mast">
      <span class="ph ph--price" />
      <span class="ph ph--title" />
      <span class="ph ph--title ph--short" />
      <span class="ph ph--meta" />
    </div>
    <div class="detail-skeleton__card">
      <span class="ph ph--caption" />
      <span class="ph" />
      <span class="ph" />
      <span class="ph ph--short" />
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 骨架是否自带顶部导航条占位：
 * 翻卡背面在异步组件就绪前还没有真实导航条，需要自己补一条；
 * 详情页内部的占位则落在真实导航条下方，不再重复画。
 */
withDefaults(defineProps<{ nav?: boolean }>(), { nav: false })
</script>

<style scoped lang="scss">
.detail-skeleton {
  min-height: 100%;
  background: var(--paper);
}

// 导航条占位：与 Vant 导航栏同高，左上角给一个返回箭头形状的灰块
.detail-skeleton__nav {
  position: relative;
  height: 46px;
  background: var(--surface);
  border-bottom: 1px solid var(--line);

  &::before {
    content: '';
    position: absolute;
    top: 50%;
    left: 16px;
    width: 10px;
    height: 10px;
    border-bottom: 2px solid var(--line);
    border-left: 2px solid var(--line);
    transform: translateY(-50%) rotate(45deg);
  }
}

.detail-skeleton__mast {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 18px 16px;
  background: var(--mast);
  border-bottom: 1px solid var(--mast-bottom);
}

.detail-skeleton__card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 12px 14px 0;
  padding: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--r-md);
}

.ph {
  display: block;
  height: 12px;
  border-radius: 4px;
  background: linear-gradient(
    100deg,
    var(--surface-2) 0%,
    rgba(180, 134, 63, 0.14) 42%,
    var(--surface-2) 72%
  );
  background-size: 220% 100%;
  animation: detail-skeleton-shimmer 1.4s linear infinite;
}

.ph--price {
  width: 34%;
  height: 22px;
}

.ph--title {
  width: 86%;
  height: 15px;
}

.ph--meta {
  width: 28%;
  height: 10px;
}

.ph--caption {
  width: 30%;
  height: 14px;
}

.ph--short {
  width: 52%;
}

// 减少动态效果：骨架只保留静态灰块，不再扫光
@media (prefers-reduced-motion: reduce) {
  .ph {
    animation: none;
  }
}

@keyframes detail-skeleton-shimmer {
  from {
    background-position: 120% 0;
  }

  to {
    background-position: -120% 0;
  }
}
</style>
