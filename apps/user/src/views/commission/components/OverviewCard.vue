<template>
  <!-- 佣金概览：顶部标题头（标题 + 分割线 + 统计标签）与收藏 / 交单共用同一套结构 -->
  <PageMast>
    <template #actions>
      <UsageGuideButton v-bind="COMMISSION_USAGE_GUIDE" />
      <span
        class="recycle-link"
        @click="emit('open-recycle')"
      >
        回收站
      </span>
    </template>
    <template #title>
      <div class="total-commission">
        <span class="label">累计佣金 · 已发放</span>
        <span class="amount"><i class="cur">¥</i>{{ (Number(props.overview.settledAmount) || 0).toFixed(2) }}</span>
      </div>
    </template>
    <template #stats>
      <MastStats :items="stats" />
    </template>
  </PageMast>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import PageMast from '../../../components/PageMast.vue'
import MastStats, { type MastStatItem } from '../../../components/MastStats.vue'
import UsageGuideButton from '../../../components/UsageGuideButton.vue'
import { COMMISSION_USAGE_GUIDE } from '../../../components/usageGuides'

const props = defineProps<{
  overview: {
    total: number
    pending: number
    approved: number
    pendingPayment: number
    settled: number
    settledAmount: number
    rejected: number
  }
}>()

const emit = defineEmits<{
  (e: 'open-recycle'): void
}>()

// 四个状态计数与下方状态胶囊一一对应，保持只读（筛选由胶囊承担）
const stats = computed<MastStatItem[]>(() => [
  { key: 'pending', label: '待审核', value: props.overview.pending },
  { key: 'approved', label: '已通过', value: props.overview.approved },
  { key: 'pendingPayment', label: '待发放', value: props.overview.pendingPayment },
  { key: 'settled', label: '已发放', value: props.overview.settled },
])
</script>

<style scoped lang="scss">
.recycle-link {
  font-size: 12px;
  line-height: 1;
  color: var(--mast-accent);
  cursor: pointer;
}

.total-commission {
  text-align: center;
  margin-bottom: 16px;

  .label {
    display: block;
    font-size: 10px;
    letter-spacing: 0.14em;
    color: var(--mast-muted);
    margin-bottom: 6px;
  }

  .amount {
    display: block;
    font-size: 34px;
    font-weight: 750;
    line-height: 1;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    color: var(--amount);

    .cur {
      margin-right: 3px;
      font-size: 15px;
      font-style: normal;
      font-weight: 600;
      color: inherit;
    }
  }
}
</style>
