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
      <MastStats
        :items="stats"
        :active="activeKey"
        interactive
        @select="handleSelect"
      />
    </template>
  </PageMast>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import PageMast from '../../../components/PageMast.vue'
import MastStats, { type MastStatItem } from '../../../components/MastStats.vue'
import UsageGuideButton from '../../../components/UsageGuideButton.vue'
import { COMMISSION_USAGE_GUIDE } from '../../../components/usageGuides'
import type { CommissionStatusFilter } from '../query'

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
  /** 当前结算状态：用于统计项选中态回显（与筛选面板、摘要同一份数据） */
  activeStatus?: CommissionStatusFilter
}>()

const emit = defineEmits<{
  (e: 'open-recycle'): void
  (e: 'select-status', status: CommissionStatusFilter): void
}>()

// 统计项 key → 订单结算状态；数值始终来自统计接口，不受筛选影响
const STAT_STATUS: Record<string, Exclude<CommissionStatusFilter, 'all' | 'rejected'>> = {
  pending: 'pending',
  approved: 'approved',
  pendingPayment: 'pending_payment',
  settled: 'settled',
}

const stats = computed<MastStatItem[]>(() => [
  { key: 'pending', label: '待审核', value: props.overview.pending },
  { key: 'approved', label: '已通过', value: props.overview.approved },
  { key: 'pendingPayment', label: '待发放', value: props.overview.pendingPayment },
  { key: 'settled', label: '已发放', value: props.overview.settled },
])

// 当前状态对应的统计项；已驳回/全部没有对应格子，不显示选中态
const activeKey = computed(() => {
  const entry = Object.entries(STAT_STATUS).find(([, status]) => status === props.activeStatus)
  return entry?.[0] ?? ''
})

// 点击统计项即切换结算状态；再次点击已选中项回到「全部」，其余检索条件保持不变
const handleSelect = (key: string): void => {
  const status = STAT_STATUS[key]
  if (!status) return
  emit('select-status', props.activeStatus === status ? 'all' : status)
}
</script>

<style scoped lang="scss">
.recycle-link {
  font-size: 12px;
  line-height: 1;
  color: var(--mast-accent);
  cursor: pointer;
}

// 累计佣金主数字：金额为概览卡唯一强调项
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
