<template>
  <!--
    搜索结果行：搜索面板的结果列表与翻卡正面共用同一份渲染，
    翻卡正面因此和面板里的卡片像素级一致
  -->
  <div
    class="result-row"
    role="button"
    tabindex="0"
    @click="emitSelect"
    @keydown="handleKeydown"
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

    <!-- 快捷操作：收藏 / 排单，与大厅产品卡片同一套口径（已收藏打实心星，已排单显示队列序号） -->
    <span
      v-if="showActions"
      class="result-actions"
    >
      <button
        type="button"
        class="result-queue-btn"
        :class="{ 'is-queued': !!queuePosition }"
        :disabled="offline"
        :aria-label="queueLabel"
        @click.stop="emit('add-to-queue', product)"
      >
        <template v-if="queuePosition">
          {{ formatQueueIndex(queuePosition) }}
        </template>
        <template v-else>
          排单
        </template>
      </button>
      <button
        type="button"
        class="result-fav-btn"
        :class="{ active: inCart }"
        :aria-label="inCart ? '取消收藏' : '收藏'"
        @click.stop="emit('toggle-favorite', product)"
      >
        <van-icon :name="inCart ? 'star' : 'star-o'" />
      </button>
    </span>
  </div>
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
  /** 产品状态：非 published（已下架）不可加入排单，与大厅卡片口径一致 */
  status?: string
  /** 收藏接口需要的产品归属（沿用 POST /cart 的现有入参） */
  managerId?: string
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { formatQueueIndex } from '../utils/queueIndex'

const props = withDefaults(
  defineProps<{
    product: PanelProduct
    /** 登录用户手动隐藏价格 */
    maskPrice?: boolean
    /** 登录用户才给出收藏 / 排单操作（与大厅卡片一致，访客不渲染） */
    showActions?: boolean
    /** 已收藏（复用 GET /cart 的判定结果） */
    inCart?: boolean
    /** 已在排单中的队列位次（1 起，与大厅排单区同一套 ①②③ 编号） */
    queuePosition?: number
  }>(),
  {
    maskPrice: false,
    showActions: false,
    inCart: false,
    queuePosition: undefined,
  }
)

const emit = defineEmits<{
  (e: 'select', el: HTMLElement | null): void
  (e: 'toggle-favorite', product: PanelProduct): void
  (e: 'add-to-queue', product: PanelProduct): void
}>()

// 价格三种状态：正常展示 / 访客脱敏 / 手动隐藏
const showPrice = computed(
  () => !props.maskPrice && !props.product.priceMasked && props.product.price !== null
)

/** 已下架：状态缺失（旧响应）时不误判，避免把可排单产品置灰 */
const offline = computed(() => !!props.product.status && props.product.status !== 'published')

const queueLabel = computed(() => {
  if (props.queuePosition) return `已在排单第 ${props.queuePosition} 位`
  return offline.value ? '已下架，不可排单' : '加入排单'
})

/** 点整行进入详情翻卡；行内操作按钮的点击不冒泡到这里 */
const emitSelect = (event: Event): boolean => {
  const target = event.target as HTMLElement | null
  if (target?.closest('button')) return false
  emit('select', event.currentTarget as HTMLElement | null)
  return true
}

/** 键盘可达：回车 / 空格等价点击；焦点在行内按钮上时交给按钮自己处理 */
const handleKeydown = (event: KeyboardEvent) => {
  if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return
  if (emitSelect(event)) event.preventDefault()
}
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

// 快捷操作组：与大厅产品卡片同形（27px 方按钮），不参与列表点击
.result-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 5px;
}

// 排单按钮：未加入显示「排单」，已加入显示队列序号（①②③）
.result-queue-btn {
  min-width: 27px;
  height: 27px;
  display: grid;
  place-items: center;
  padding: 0 5px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  color: var(--ink-2);
  font-size: 9.5px;
  line-height: 1;
  letter-spacing: 0.02em;
  cursor: pointer;
  transition: all var(--duration) var(--ease);

  &.is-queued {
    color: var(--brand);
    border-color: var(--brand);
    background: rgba(234, 214, 176, 0.5);
    font-size: 13px;
  }

  &:disabled {
    opacity: 0.4;
    cursor: default;
  }

  &:active:not(:disabled) {
    transform: scale(0.94);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

.result-fav-btn {
  width: 27px;
  height: 27px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
  color: var(--brand);
  cursor: pointer;
  transition: all var(--duration) var(--ease);

  .van-icon {
    font-size: 13px;
  }

  &.active {
    color: var(--gold);
    border-color: var(--gold-soft);
    background: rgba(234, 214, 176, 0.5);
  }

  &:active {
    transform: scale(0.94);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}
</style>
