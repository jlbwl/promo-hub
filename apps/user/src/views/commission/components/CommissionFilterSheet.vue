<template>
  <!-- 佣金检索面板：结算状态 + 做单日期范围 + 交单状态；关键字在页面吸顶搜索框直接操作 -->
  <van-popup
    :show="show"
    position="bottom"
    round
    teleport="body"
    class="commission-filter-sheet"
    @update:show="emit('update:show', $event)"
  >
    <div class="filter-head">
      筛选
    </div>

    <div class="filter-body">
      <section class="filter-section">
        <h4 class="filter-title">
          结算状态
        </h4>
        <div class="filter-chips">
          <button
            v-for="option in COMMISSION_STATUS_OPTIONS"
            :key="option.value"
            type="button"
            :class="{ active: draftStatus === option.value }"
            @click="draftStatus = option.value"
          >
            {{ option.label }}
          </button>
        </div>
      </section>

      <section
        v-if="showDate"
        class="filter-section"
      >
        <h4 class="filter-title">
          做单日期
        </h4>
        <div class="date-row">
          <button
            type="button"
            class="date-trigger"
            aria-label="选择做单日期范围"
            @click="showCalendar = true"
          >
            <van-icon name="calendar-o" />
            <span class="date-trigger__text">{{ draftRangeText }}</span>
            <van-icon
              name="arrow-down"
              class="date-trigger__arrow"
            />
          </button>
          <button
            v-if="draftStartDate"
            type="button"
            class="date-clear"
            @click="clearDraftDate"
          >
            清除
          </button>
        </div>
        <p class="filter-hint">
          按北京时间自然日统计，起止日期当天都包含
        </p>
      </section>

      <section class="filter-section">
        <h4 class="filter-title">
          交单状态
        </h4>
        <div class="filter-chips">
          <button
            v-for="option in SUBMITTED_OPTIONS"
            :key="option.value"
            type="button"
            :class="{ active: draftSubmitted === option.value }"
            @click="draftSubmitted = option.value"
          >
            {{ option.label }}
          </button>
        </div>
      </section>
    </div>

    <div class="filter-actions">
      <van-button
        plain
        block
        @click="onClear"
      >
        清空条件
      </van-button>
      <van-button
        type="primary"
        block
        @click="onConfirm"
      >
        确定
      </van-button>
    </div>

    <!-- 日期区间日历：Calendar 自带弹出层，teleport 到 body 后不会再被筛选面板遮挡 -->
    <van-calendar
      v-model:show="showCalendar"
      type="range"
      allow-same-day
      teleport="body"
      title="选择做单日期"
      :min-date="calendarMinDate"
      :max-date="calendarMaxDate"
      :default-date="calendarDefaultDate"
      @confirm="onDateConfirm"
    />
  </van-popup>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  COMMISSION_STATUS_OPTIONS,
  SUBMITTED_OPTIONS,
  formatDateRange,
  type CommissionStatusFilter,
  type SubmittedFilter,
} from '../query'

const props = withDefaults(defineProps<{
  show: boolean
  /** 结算状态：沿用订单状态白名单，all 表示不限 */
  status: CommissionStatusFilter
  /** 做单日期起止：showDate=false 时可省略（交单中心由页面自己的日期入口承担日期） */
  startDate?: string
  endDate?: string
  submitted: SubmittedFilter
  /** 是否展示做单日期区间（默认展示；交单中心只用结算状态 + 交单状态） */
  showDate?: boolean
}>(), {
  startDate: '',
  endDate: '',
  showDate: true,
})

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'apply', value: {
    status: CommissionStatusFilter
    startDate: string
    endDate: string
    submitted: SubmittedFilter
  }): void
  (e: 'clear'): void
}>()

// 草稿状态：面板内改动先落草稿，点「确定」才真正应用
const draftStatus = ref<CommissionStatusFilter>('all')
const draftStartDate = ref('')
const draftEndDate = ref('')
const draftSubmitted = ref<SubmittedFilter>('all')
const showCalendar = ref(false)

watch(
  () => props.show,
  (visible) => {
    if (!visible) return
    draftStatus.value = props.status
    draftStartDate.value = props.startDate
    draftEndDate.value = props.endDate
    draftSubmitted.value = props.submitted
  }
)

const draftRangeText = computed(
  () => formatDateRange(draftStartDate.value, draftEndDate.value) || '全部日期'
)

/** 日历返回的是设备本地自然日，按本地年月日取串，避免 UTC 偏移把日期挪一天 */
const formatCalendarDate = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const calendarMinDate = computed(() => new Date(new Date().getFullYear() - 2, 0, 1))
const calendarMaxDate = computed(() => new Date())
// 已选范围优先作为打开日历时的定位日期
const calendarDefaultDate = computed<Date[] | undefined>(() => {
  if (!draftStartDate.value) return undefined
  const start = new Date(`${draftStartDate.value}T00:00:00`)
  const end = new Date(`${draftEndDate.value || draftStartDate.value}T00:00:00`)
  return [start, end]
})

const onDateConfirm = (value: Date | Date[]): void => {
  const dates = Array.isArray(value) ? value : [value]
  if (dates.length === 0) return
  const start = formatCalendarDate(dates[0])
  const end = dates[1] ? formatCalendarDate(dates[1]) : start
  draftStartDate.value = start
  draftEndDate.value = end
  showCalendar.value = false
}

const clearDraftDate = (): void => {
  draftStartDate.value = ''
  draftEndDate.value = ''
}

const onConfirm = (): void => {
  emit('apply', {
    status: draftStatus.value,
    startDate: draftStartDate.value,
    endDate: draftEndDate.value,
    submitted: draftSubmitted.value,
  })
  emit('update:show', false)
}

const onClear = (): void => {
  draftStatus.value = 'all'
  draftStartDate.value = ''
  draftEndDate.value = ''
  draftSubmitted.value = 'all'
  emit('clear')
  emit('update:show', false)
}
</script>

<style scoped lang="scss">
.commission-filter-sheet {
  padding: 0 16px calc(16px + env(safe-area-inset-bottom, 0px));
}

.filter-head {
  padding: 16px 0 12px;
  font-size: 15px;
  font-weight: 650;
  text-align: center;
  color: var(--ink);
}

.filter-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-bottom: 16px;
}

.filter-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.filter-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 650;
  color: var(--ink);
}

.filter-hint {
  margin: 0;
  font-size: 11px;
  color: var(--faint);
}

.date-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.date-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;

  &__text {
    font-weight: 600;
    color: var(--ink);
  }

  &__arrow {
    font-size: 11px;
    color: var(--muted);
  }
}

.date-clear {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--brand);
  font-size: 11.5px;
  cursor: pointer;
}

.filter-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;

  button {
    height: 26px;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: transparent;
    color: var(--muted);
    font-size: 12px;
    line-height: 1;
    cursor: pointer;

    &.active {
      border-color: var(--brand);
      background: var(--brand);
      color: #fff;
      font-weight: 650;
    }
  }
}

.filter-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
</style>
