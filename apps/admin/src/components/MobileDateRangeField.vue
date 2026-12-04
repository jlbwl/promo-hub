<template>
  <!-- 移动端筛选抽屉的日期区间：两个独立单日选择器，起止互斥禁用；
       popper 使用全局 admin-date-popper 视口居中浮层（见 global.scss） -->
  <el-date-picker
    :model-value="start"
    type="date"
    value-format="YYYY-MM-DD"
    :placeholder="startPlaceholder"
    :editable="false"
    :disabled-date="disableStartDate"
    popper-class="admin-date-popper"
    :popper-options="popperOptions"
    clearable
    @update:model-value="emit('update:start', $event || '')"
  />
  <el-date-picker
    :model-value="end"
    type="date"
    value-format="YYYY-MM-DD"
    :placeholder="endPlaceholder"
    :editable="false"
    :disabled-date="disableEndDate"
    popper-class="admin-date-popper"
    :popper-options="popperOptions"
    clearable
    @update:model-value="emit('update:end', $event || '')"
  />
</template>

<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    start?: string
    end?: string
    startPlaceholder?: string
    endPlaceholder?: string
  }>(),
  {
    start: '',
    end: '',
    startPlaceholder: '开始日期',
    endPlaceholder: '结束日期',
  },
)

const emit = defineEmits<{
  'update:start': [value: string]
  'update:end': [value: string]
}>()

/**
 * 防高频闪动：admin-date-popper 用 CSS 把面板固定为视口居中浮层，
 * 但 Element Plus 会把 popperjs 计算出的 styles.popper 通过 Vue 绑定
 * 回写到面板上。此时 flip 修饰器发现面板按锚点定位超出视口，就在
 * top/bottom 两个位置间反复翻转；位置变化又触发 ResizeObserver 再次
 * update，形成振荡，iOS 上表现为面板高频闪动。
 * 禁用 flip/preventOverflow 后位置不再翻转，禁用事件监听后不再因
 * 滚动/resize 重算；computeStyles 保留（Element Plus 的 stateUpdater
 * 依赖它），其计算结果固定不变且被 CSS !important 覆盖，不会闪动。
 * （applyStyles 已由 Element Plus 自身强制禁用，无需再传）
 */
const popperOptions = {
  modifiers: [
    { name: 'flip', enabled: false },
    { name: 'preventOverflow', enabled: false },
    { name: 'eventListeners', enabled: false },
  ],
}

// 日期转 YYYY-MM-DD 字符串做字典序比较，与 value-format 输出一致
const toYmd = (date: Date): string => {
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

const disableStartDate = (date: Date) => Boolean(props.end) && toYmd(date) > props.end
const disableEndDate = (date: Date) => Boolean(props.start) && toYmd(date) < props.start
</script>
