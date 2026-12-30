<template>
  <!--
    搜索结果行：搜索面板的结果列表与翻卡正面共用同一份渲染，
    翻卡正面因此和面板里的卡片像素级一致
  -->
  <button
    type="button"
    class="result-row"
  >
    <img
      v-if="product.cover"
      class="result-thumb"
      :src="product.cover"
      :alt="product.title"
      loading="lazy"
    >
    <span
      v-else
      class="result-thumb result-thumb--empty"
    />
    <span class="result-main">
      <span class="result-title">{{ product.title }}</span>
      <span class="result-meta">{{ product.category || '产品' }}</span>
    </span>
    <span
      v-if="showPrice"
      class="result-price"
    ><span class="cur">¥</span>{{ product.price }}</span>
    <span
      v-else-if="product.priceMasked"
      class="result-price result-price--guest"
    >登录后查看</span>
  </button>
</template>

<script lang="ts">
/**
 * 搜索结果条目数据：/products 搜索结果在面板里的展示口径
 */
export interface PanelProduct {
  id: string
  title: string
  category: string
  cover: string
  price: number | null
  priceMasked: boolean
}
</script>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    product: PanelProduct
    /** 登录用户手动隐藏价格 */
    maskPrice?: boolean
  }>(),
  { maskPrice: false }
)

// 价格三种状态：正常展示 / 访客脱敏 / 手动隐藏
const showPrice = computed(
  () => !props.maskPrice && !props.product.priceMasked && props.product.price !== null
)
</script>

<style scoped lang="scss">
.result-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 8px;
  border: none;
  border-radius: 10px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background var(--duration) var(--ease);

  &:active {
    background: var(--surface-2);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: -2px;
  }
}

.result-thumb {
  flex: 0 0 auto;
  width: 48px;
  height: 36px;
  border-radius: 6px;
  object-fit: cover;
  background: var(--surface-2);
}

.result-thumb--empty {
  border: 1px solid var(--line-soft);
}

.result-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.result-title {
  overflow: hidden;
  font-size: 13px;
  font-weight: 650;
  color: var(--ink);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.result-meta {
  font-size: 10.5px;
  color: var(--faint);
}

.result-price {
  flex: 0 0 auto;
  font-size: 13px;
  font-weight: 750;
  color: var(--profit);
  font-variant-numeric: tabular-nums;

  .cur {
    font-size: 9.5px;
    font-weight: 600;
  }
}

.result-price--guest {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--brand);
}
</style>
