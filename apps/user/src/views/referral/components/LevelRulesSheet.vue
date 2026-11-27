<template>
  <van-popup
    :show="show"
    round
    position="bottom"
    class="level-sheet"
    @update:show="handleShow"
  >
    <div class="sheet-header">
      <div>
        <span class="sheet-title">等级对照表</span>
        <span class="sheet-sub">当前等级与全部等级规则</span>
      </div>
      <button
        type="button"
        class="sheet-close"
        aria-label="关闭等级对照表"
        @click="handleShow(false)"
      >
        <van-icon
          name="cross"
          size="16"
        />
      </button>
    </div>

    <div class="sheet-summary">
      <div class="summary-item">
        <span class="summary-label">当前等级</span>
        <strong class="summary-value">{{ currentLevelName }}</strong>
      </div>
      <div class="summary-item">
        <span class="summary-label">历史最高</span>
        <strong class="summary-value">{{ maxLevelName }}</strong>
      </div>
      <div class="summary-item">
        <span class="summary-label">锁定分成率</span>
        <strong class="summary-value">{{ formatRate(commissionRateBps) }}</strong>
      </div>
    </div>

    <p class="sheet-note">
      等级每日按「有效邀请人数 + 团队累计已结算单量」评定，可升可降；分成率取历史最高等级，只升不降。
    </p>

    <div
      v-if="loading"
      class="sheet-state"
    >
      <van-loading size="22" />
    </div>

    <div
      v-else-if="error"
      class="sheet-state"
    >
      <p class="state-text">
        {{ error }}
      </p>
      <van-button
        size="small"
        plain
        @click="emit('retry')"
      >
        重新加载
      </van-button>
    </div>

    <div
      v-else-if="levels.length === 0"
      class="sheet-state"
    >
      <p class="state-text">
        等级规则暂未配置
      </p>
    </div>

    <div
      v-else
      class="level-list"
    >
      <div
        v-for="level in levels"
        :key="level.levelCode"
        class="level-row"
        :class="{ current: level.levelCode === currentLevelCode }"
      >
        <div class="level-main">
          <div class="level-title">
            <span class="level-name">{{ level.levelName }}</span>
            <span
              v-if="level.levelCode === currentLevelCode"
              class="level-tag current-tag"
            >当前</span>
            <span
              v-else-if="level.levelCode === maxLevelCode"
              class="level-tag max-tag"
            >历史最高</span>
          </div>
          <p class="level-cond">
            有效邀请 ≥ {{ level.minInviteCount }} · 团队已结算 ≥ {{ level.minOrderCount }} 单
          </p>
          <p
            v-if="level.prepayBonusPoints > 0"
            class="level-cond"
          >
            预付加成 +{{ level.prepayBonusPoints }} 点
          </p>
        </div>
        <div class="level-rate">
          <span class="rate-value">{{ formatRate(level.commissionRateBps) }}</span>
          <span class="rate-label">分成率</span>
        </div>
      </div>
    </div>

    <p class="sheet-footnote">
      达成条件为累计值，以系统每日评定结果为准；预付加成随当前等级变动，不影响锁定分成率。
    </p>
  </van-popup>
</template>

<script setup lang="ts">
import { formatRate, type ReferralLevelRule } from '../types'

defineProps<{
  show: boolean
  levels: ReferralLevelRule[]
  loading: boolean
  error: string
  currentLevelCode: string
  maxLevelCode: string
  currentLevelName: string
  maxLevelName: string
  commissionRateBps: number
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
.level-sheet {
  max-height: 82vh;
  padding: 16px 16px calc(18px + env(safe-area-inset-bottom));
  overflow-y: auto;
  background: var(--paper);
}

.sheet-header {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  background: var(--paper);
}

.sheet-title {
  display: block;
  font-size: 15px;
  font-weight: 650;
  color: var(--ink);
}

.sheet-sub {
  display: block;
  margin-top: 3px;
  font-size: 10.5px;
  color: var(--muted);
}

.sheet-close {
  display: grid;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--muted);
  background: transparent;
  border: 0;
  place-items: center;
}

.sheet-summary {
  display: flex;
  gap: 8px;
}

.summary-item {
  flex: 1;
  min-width: 0;
  padding: 10px;
  border-radius: 10px;
  background: var(--gold-soft);
}

.summary-label {
  display: block;
  font-size: 9.5px;
  color: var(--muted);
}

.summary-value {
  display: block;
  margin-top: 4px;
  font-size: 13px;
  font-weight: 700;
  color: var(--brand-deep);
  font-variant-numeric: tabular-nums;
}

.sheet-note {
  margin: 10px 0 0;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--muted);
}

.sheet-state {
  display: grid;
  min-height: 180px;
  color: var(--muted);
  place-content: center;
  justify-items: center;
  gap: 12px;
}

.state-text {
  margin: 0;
  font-size: 12px;
}

.level-list {
  margin-top: 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  overflow: hidden;
}

.level-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  background: var(--surface);
  border-bottom: 1px solid var(--line-soft);

  &:last-child {
    border-bottom: 0;
  }

  &.current {
    background: var(--gold-soft);
  }
}

.level-main {
  flex: 1;
  min-width: 0;
}

.level-title {
  display: flex;
  align-items: center;
  gap: 6px;
}

.level-name {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--ink);
}

.level-tag {
  padding: 1px 6px;
  font-size: 9px;
  line-height: 1.5;
  border-radius: 999px;
}

.current-tag {
  color: var(--brand-deep);
  background: rgba(212, 175, 55, 0.22);
}

.max-tag {
  color: var(--muted);
  background: var(--line-soft);
}

.level-cond {
  margin: 4px 0 0;
  font-size: 10px;
  line-height: 1.5;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.level-rate {
  flex-shrink: 0;
  text-align: right;
}

.rate-value {
  display: block;
  font-size: 15px;
  font-weight: 700;
  color: var(--profit);
  font-variant-numeric: tabular-nums;
}

.rate-label {
  display: block;
  margin-top: 2px;
  font-size: 9px;
  color: var(--muted);
}

.sheet-footnote {
  margin: 10px 0 0;
  font-size: 10px;
  line-height: 1.6;
  color: var(--muted);
}

@include desktop {
  .level-sheet {
    right: 0;
    left: 0;
    width: 720px;
    max-width: 100%;
    margin-right: auto;
    margin-left: auto;
  }
}
</style>