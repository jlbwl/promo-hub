<script setup lang="ts">
/**
 * 订单行角标：展示左滑填写成功的「券商备注 / 资金号」。
 * 有值才渲染，长内容单行截断，样式沿用页面 van-tag 风格。
 */
import { computed } from 'vue'
import type { Order } from '@promo/shared/types'

const props = defineProps<{ order: Order }>()

const remark = computed(() => (props.order.remark || '').trim())
const fundAccount = computed(() => (props.order.fundAccount || '').trim())
</script>

<template>
  <div
    v-if="remark || fundAccount"
    class="meta-tags"
  >
    <van-tag
      v-if="remark"
      type="primary"
      plain
      size="medium"
      class="meta-tag"
      :title="`券商备注：${remark}`"
    >
      <span class="meta-tag__text">券商备注：{{ remark }}</span>
    </van-tag>
    <van-tag
      v-if="fundAccount"
      type="success"
      plain
      size="medium"
      class="meta-tag"
      :title="`资金号：${fundAccount}`"
    >
      <span class="meta-tag__text">资金号：{{ fundAccount }}</span>
    </van-tag>
  </div>
</template>

<style lang="scss" scoped>
.meta-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-width: 100%;
  margin-top: 4px;
}

.meta-tag {
  max-width: 100%;
  border-radius: 4px;
  font-size: 11.5px;

  .meta-tag__text {
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
