<template>
  <!-- 交单中心行内左滑操作区：按钮宽度由内容决定，right-width 按测量值下发 -->
  <div
    v-bind="actionsAttrs"
    :ref="actionsRef"
    class="swipe-actions"
  >
    <!-- 确认删除状态：只显示删除确认按钮 -->
    <div
      v-if="phase === 'confirm'"
      class="normal-actions"
    >
      <van-button
        type="warning"
        square
        text="确认删除"
        @click="emit('confirm-delete')"
      />
    </div>

    <!-- 资金号输入状态 -->
    <div
      v-else-if="phase === 'fund'"
      class="inline-action"
    >
      <input
        ref="fundInput"
        v-model="fundDraft"
        type="text"
        class="inline-input"
        placeholder="请输入资金号"
        @keyup.enter="submitFund"
        @click.stop
        @touchend.stop
      >
      <van-button
        type="primary"
        size="small"
        text="提交"
        :loading="submittingFund"
        :disabled="submittingFund"
        @click.stop="submitFund"
      />
    </div>

    <!-- 券商备注输入状态 -->
    <div
      v-else-if="phase === 'remark'"
      class="inline-action"
    >
      <input
        ref="remarkInput"
        v-model="remarkDraft"
        type="text"
        class="inline-input"
        maxlength="500"
        placeholder="填写券商备注"
        @keyup.enter="saveRemark"
        @click.stop
        @touchend.stop
      >
      <van-button
        type="primary"
        size="small"
        text="保存"
        :loading="savingRemark"
        :disabled="savingRemark"
        @click.stop="saveRemark"
      />
    </div>

    <!-- 正常状态：按页面下发的操作集合渲染，非法时由页面给出提示 -->
    <div
      v-else
      class="normal-actions"
    >
      <van-button
        v-if="visibleActions.includes('remark')"
        type="primary"
        square
        text="券商备注"
        @click="emit('open-remark')"
      />
      <van-button
        v-if="visibleActions.includes('fund')"
        type="primary"
        square
        text="提交资金号"
        @click="emit('open-fund')"
      />
      <van-button
        v-if="visibleActions.includes('delete')"
        type="danger"
        square
        text="删除"
        @click="emit('open-delete')"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Order } from '@promo/shared/types'

/** 操作区当前状态：normal=入口集合；confirm/fund/remark=对应二次操作 */
export type SwipeActionPhase = 'normal' | 'confirm' | 'fund' | 'remark'
/** 正常状态下可用的入口：按页签数据状态裁剪，避免展示点了必然报错的操作 */
export type SwipeActionKey = 'remark' | 'fund' | 'delete'

const props = defineProps<{
  order: Order
  phase: SwipeActionPhase
  /** 未传时展示全部入口（待交单/已收单） */
  actions?: SwipeActionKey[]
  submittingFund?: boolean
  savingRemark?: boolean
  actionsAttrs: Record<string, unknown>
  actionsRef: (el: unknown) => void
}>()

const emit = defineEmits<{
  'open-remark': []
  'open-fund': []
  'open-delete': []
  'confirm-delete': []
  'submit-fund': [value: string]
  'save-remark': [value: string]
}>()

const ALL_ACTIONS: SwipeActionKey[] = ['remark', 'fund', 'delete']
const visibleActions = computed<SwipeActionKey[]>(() => props.actions ?? ALL_ACTIONS)

const fundDraft = ref('')
const remarkDraft = ref('')
const fundInput = ref<HTMLInputElement | null>(null)
const remarkInput = ref<HTMLInputElement | null>(null)

// 进入输入态时预填当前值并自动聚焦，减少一次手动点击
watch(
  () => props.phase,
  async (phase) => {
    if (phase !== 'fund' && phase !== 'remark') return
    if (phase === 'fund') {
      fundDraft.value = props.order.fundAccount || ''
    } else {
      remarkDraft.value = props.order.remark || ''
    }
    await nextTick()
    const input = phase === 'fund' ? fundInput.value : remarkInput.value
    input?.focus()
  },
  { immediate: true }
)

const submitFund = () => {
  if (props.submittingFund) return
  emit('submit-fund', fundDraft.value)
}

const saveRemark = () => {
  if (props.savingRemark) return
  emit('save-remark', remarkDraft.value)
}
</script>

<style scoped lang="scss">
.swipe-actions {
  display: flex;
  align-items: stretch;
  height: 100%;
}

.normal-actions {
  display: flex;
  align-items: stretch;
  height: 100%;

  :deep(.van-button) {
    flex: 0 0 auto;
    min-width: var(--swipe-action-width);
    height: 100%;
    margin: 0;
    padding: 0 4px;
    border: none;
    border-radius: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;

    &.van-button--primary {
      background-color: var(--brand);
      color: var(--surface);
    }

    &.van-button--danger {
      background-color: var(--danger);
      color: var(--surface);
    }

    &.van-button--warning {
      background-color: var(--warn);
      color: var(--surface);
    }
  }
}

// 输入态固定 240px：测量值即实际宽度，避免拖拽中途宽度跳变
.inline-action {
  flex: 0 0 240px;
  width: 240px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 8px;
  background-color: var(--brand);

  :deep(.van-button) {
    flex: 0 0 auto;
    min-width: 0;
    height: 28px;
    padding: 0 10px;
    border: none;
    border-radius: 4px;
    font-size: 12px;
    background-color: var(--surface);
    color: var(--brand);
  }
}

.inline-input {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 12px;
  border: none;
  border-radius: 4px;
  font-size: 13px;
  background-color: var(--surface);
  color: var(--ink);
  outline: none;
}

.inline-input::placeholder {
  color: var(--faint);
}
</style>
