<template>
  <!-- 统计标签行：数值在上、文案在下；可交互时整格即筛选/页签入口 -->
  <div
    class="mast-stats"
    :class="{ 'mast-stats--interactive': interactive }"
  >
    <component
      :is="itemInteractive(item) ? 'button' : 'span'"
      v-for="item in items"
      :key="item.key"
      class="mast-stats__item"
      :class="{
        'is-active': active === item.key,
        'is-warn': item.tone === 'warn',
        'is-static': !itemInteractive(item),
      }"
      v-bind="itemAttrs(item)"
      @click="onSelect(item)"
    >
      <span class="mast-stats__value">{{ item.value }}</span>
      <span class="mast-stats__label">{{ item.label }}</span>
    </component>
  </div>
</template>

<script lang="ts">
/** 单个统计标签（供调用方构造数组时复用） */
export interface MastStatItem {
  key: string
  label: string
  value: number | string
  /** 警示色（如已下架 > 0） */
  tone?: 'default' | 'warn'
  /** 整体可交互时，单独声明该格是否可点（默认跟随 interactive） */
  interactive?: boolean
}
</script>

<script setup lang="ts">
const props = defineProps<{
  items: MastStatItem[]
  /** 当前激活的统计项 key（如当前页签 / 当前筛选） */
  active?: string
  /** 是否允许点击整格切换 */
  interactive?: boolean
}>()

const emit = defineEmits<{
  (e: 'select', key: string): void
}>()

const itemInteractive = (item: MastStatItem): boolean =>
  props.interactive === true && item.interactive !== false

/** 可交互格用原生按钮语义承载选中态；只读格不渲染任何多余属性 */
const itemAttrs = (item: MastStatItem): Record<string, string> =>
  itemInteractive(item)
    ? { type: 'button', 'aria-pressed': String(props.active === item.key) }
    : {}

const onSelect = (item: MastStatItem): void => {
  if (!itemInteractive(item)) return
  emit('select', item.key)
}
</script>

<style scoped lang="scss">
.mast-stats {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  padding-top: 14px;
}

.mast-stats__item {
  display: block;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  font: inherit;
  color: inherit;
  text-align: center;
}

.mast-stats--interactive .mast-stats__item:not(.is-static) {
  cursor: pointer;

  &:hover .mast-stats__value {
    color: var(--brand-deep);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: -2px;
    border-radius: 8px;
  }
}

.mast-stats__value {
  display: block;
  margin-bottom: 3px;
  font-size: 17px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  color: var(--mast-ink);
  transition: color var(--duration) var(--ease);
}

// 文案保持 inline：行盒高度由整格的 strut 决定，与佣金概览卡的行高逐像素一致
.mast-stats__label {
  font-size: 10px;
  color: var(--mast-muted);
}

// 激活态：数值与文案同时提亮，不使用底色，保持与佣金概览卡同一形态
.mast-stats__item.is-active {
  .mast-stats__value {
    color: var(--brand-deep);
  }

  .mast-stats__label {
    font-weight: 650;
    color: var(--mast-accent);
  }
}

// 警示态（如存在已下架收藏）：仍保持统计格的克制，只换数值颜色
.mast-stats__item.is-warn .mast-stats__value {
  color: var(--danger);
}
</style>
