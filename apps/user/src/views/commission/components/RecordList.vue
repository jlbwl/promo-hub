<template>
  <!-- 订单记录列表（每页 10 条，底部翻页） -->
  <div class="record-list">
    <div
      class="record-items"
      :style="swipeVars"
      @touchstart.capture="handleEdgeTouchCapture"
    >
      <van-swipe-cell
        v-for="record in records"
        :key="record.id"
        :ref="el => onCellRef(record.id, el as SwipeCellInstance | null)"
        v-bind="swipeRowAttrs(`${record.productName || '佣金记录'} 左滑操作`, getSwipeWidth(record) === 0)"
        :right-width="getSwipeWidth(record)"
        :threshold="swipeThreshold"
        class="press-flow"
        :class="{ 'is-swipe-active': isSwipeActive(record.id), 'is-swipe-dragging': isRowDragging(record.id) }"
        @keydown="handleRowKeydown(record.id, $event)"
        @open="handleSwipeOpen(record.id)"
        @close="handleSwipeClose(record.id)"
        @touchstart.passive="handleSwipeTouchStart(record.id, $event)"
        @touchmove.passive="handleSwipeTouchMove($event)"
        @touchend="handleSwipeTouchEnd"
        @touchcancel="handleSwipeTouchEnd"
      >
        <!-- 视觉隐藏的展开控件：承载 aria-expanded / aria-controls，不进 Tab 序列 -->
        <button
          v-if="getSwipeWidth(record) > 0"
          v-bind="swipeToggleAttrs(record.id)"
          class="swipe-a11y-toggle"
          @click.stop="toggleRow(record.id)"
        />
        <div class="record-card">
          <div class="record-left">
            <h4 class="record-title">
              {{ record.productName }} <van-tag
                v-if="record.optionLabel"
                type="primary"
                plain
                size="medium"
                style="vertical-align: middle; margin-left: 4px;"
              >
                {{ record.optionLabel }}
              </van-tag><van-tag
                v-if="record.isCompoundCode"
                type="warning"
                size="medium"
                style="vertical-align: middle; margin-left: 4px;"
              >
                复合码
              </van-tag><van-tag
                v-if="record.fundAccount"
                type="primary"
                plain
                size="medium"
                style="vertical-align: middle; margin-left: 4px;"
              >
                {{ record.fundAccount }}
              </van-tag><van-tag
                v-if="record.submitted && !record.received"
                type="warning"
                size="medium"
                style="vertical-align: middle; margin-left: 4px;"
              >
                已交单
              </van-tag><van-tag
                v-if="record.received"
                type="success"
                size="medium"
                style="vertical-align: middle; margin-left: 4px;"
              >
                已收单
              </van-tag><button
                v-if="isMergedOrder(record)"
                type="button"
                class="merged-tag"
                @click.stop="emit('show-merged', record)"
              >
                <van-tag
                  type="success"
                  size="medium"
                  style="vertical-align: middle;"
                >
                  {{ formatMergedOrderTag(record.mergedCount) }}
                </van-tag>
              </button>
            </h4>
            <div
              v-if="record.userName || record.userPhone"
              class="record-user-info"
            >
              <span v-if="record.userName">姓名：{{ record.userName }}</span>
              <span
                v-if="record.userPhone"
                style="margin-left: 8px;"
              >手机：{{ maskPhone(record.userPhone) }}</span>
            </div>
            <span class="record-time">{{ formatTime(record.createdAt) }}</span>
            <span
              v-if="record.remark"
              class="record-remark"
            >备注：{{ record.remark }}</span>
            <!-- 预付信息：比例取下单快照，金额区分已打款与待打款 -->
            <div
              v-if="prepayCardInfo(record.commission).ratioText || prepayCardInfo(record.commission).amountText"
              class="record-prepay"
            >
              <span
                v-if="prepayCardInfo(record.commission).ratioText"
                class="record-prepay__item"
              >预付比例 {{ prepayCardInfo(record.commission).ratioText }}</span>
              <span
                v-if="prepayCardInfo(record.commission).amountText"
                class="record-prepay__item"
                :class="prepayCardInfo(record.commission).pending
                  ? 'record-prepay__item--pending'
                  : 'record-prepay__item--paid'"
              >
                {{ prepayCardInfo(record.commission).pending ? '预付待打款' : '已预付' }}
                {{ prepayCardInfo(record.commission).amountText }}
              </span>
            </div>
            <span
              v-if="orderActionHint(record.status)"
              class="record-hint"
            >{{ orderActionHint(record.status) }}</span>
            <span
              v-if="record.rejectReason"
              class="reject-reason"
            >驳回原因：{{ record.rejectReason }}</span>
          </div>
          <div class="record-right">
            <span
              class="record-price"
            >{{ formatMoney(Number(record.productPrice) || 0) }}</span>
            <van-tag
              :type="statusType(record.status)"
              size="medium"
              round
            >
              {{ statusLabel(record.status) }}
            </van-tag>
          </div>
        </div>
        <template #right>
          <div
            v-bind="swipeActionsAttrs(record.id)"
            :ref="getActionsRef(record.id)"
            class="swipe-actions"
          >
            <!-- 确认删除状态：只显示删除确认按钮 -->
            <template v-if="confirmingIds.includes(record.id)">
              <van-button
                type="warning"
                square
                text="移除记录同时存放回收站"
                @click="handleDelete(record)"
              />
            </template>

            <!-- 输入资金号状态：只显示输入框和提交按钮 -->
            <template v-else-if="fundInputIds.includes(record.id)">
              <div class="fund-action">
                <input
                  :ref="(el) => { if (el) fundInputRefs[record.id] = el as HTMLInputElement }"
                  v-model="fundAccountNumbers[record.id]"
                  type="text"
                  class="fund-input"
                  placeholder="请输入资金号"
                  @keyup.enter="submitFundAccount(record)"
                  @click.stop
                  @touchend.stop
                >
                <van-button
                  type="primary"
                  size="small"
                  text="提交"
                  :loading="submittingFundIds.includes(record.id)"
                  :disabled="submittingFundIds.includes(record.id)"
                  @click.stop="submitFundAccount(record)"
                />
              </div>
            </template>

            <!-- 正常状态：仅待审核订单显示可执行的操作 -->
            <template v-else-if="canSubmitFundAccount(record.status) || canDeleteOrder(record.status)">
              <van-button
                v-if="canSubmitFundAccount(record.status)"
                type="primary"
                square
                text="提交资金号"
                @click="handleShowFundInput(record)"
              />
              <van-button
                v-if="canDeleteOrder(record.status)"
                type="danger"
                square
                text="删除"
                @click="handleDelete(record)"
              />
            </template>
          </div>
        </template>
      </van-swipe-cell>
    </div>

    <!-- 首屏加载中 -->
    <van-loading
      v-if="loading && records.length === 0"
      class="record-loading"
      size="20"
      vertical
    >
      加载中...
    </van-loading>

    <!-- 加载失败：独立错误态，避免与「暂无做单记录」混淆 -->
    <van-empty
      v-if="!loading && error && records.length === 0"
      description="加载失败"
    >
      <van-button
        size="small"
        type="primary"
        plain
        @click="emit('retry')"
      >
        重新加载
      </van-button>
    </van-empty>

    <!-- 空状态 -->
    <van-empty
      v-else-if="!loading && records.length === 0"
      description="暂无做单记录"
    />

    <!-- 分页：每页 10 条 -->
    <div
      v-if="total > pageSize"
      class="record-pager"
    >
      <span class="record-pager__hint">共 {{ total }} 条</span>
      <van-pagination
        :model-value="page"
        :total-items="total"
        :items-per-page="pageSize"
        @update:model-value="onPageChange"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { showToast } from 'vant'
import { post, del } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatMoney } from '@promo/shared/utils/helpers'
import { isMergedOrder, formatMergedOrderTag } from '@promo/shared/utils/constants'
import {
  getUserId,
  statusType,
  statusLabel,
  formatTime,
  maskPhone,
  prepayCardInfo,
} from '../utils'
import {
  canDeleteOrder,
  canSubmitFundAccount,
  orderActionHint,
} from '../orderActions'
import { useSwipeActionWidth, useSwipeRow } from '../../../composables/useSwipeRow'
import type { Order } from '@promo/shared/types'
import type { SwipeCellInstance } from 'vant'

const props = defineProps<{
  records: Order[]
  loading: boolean
  error?: boolean
  page: number
  total: number
  pageSize: number
}>()

const emit = defineEmits<{
  'page-change': [page: number]
  retry: []
  deleted: [record: Order]
  'fund-submitted': [record: Order, fundAccount: string]
  'show-merged': [record: Order]
}>()

// 翻页：交给父组件按页码拉取，避免重复触发当前页
const onPageChange = (target: number) => {
  if (target === props.page) return
  emit('page-change', target)
}

// 正在确认删除的记录ID列表（两步删除确认）
const confirmingIds = ref<string[]>([])

// swipe-cell 组件引用，用于控制菜单打开状态
const swipeCellRefs: Record<string, SwipeCellInstance> = {}

// 页面级左滑状态：同一时间只有一行展开；仅在横向拖拽/展开期间绘制菜单
const {
  registerCell,
  unregisterCell,
  isActive: isSwipeActive,
  isRowDragging,
  handleOpen: handleSwipeOpen,
  handleClose: handleRowClose,
  handleTouchStart: handleSwipeTouchStart,
  handleTouchMove: handleSwipeTouchMove,
  handleTouchEnd: handleSwipeTouchEnd,
  handleRowKeydown,
  handleEdgeTouchCapture,
  swipeRowAttrs,
  swipeToggleAttrs,
  swipeActionsAttrs,
  toggleRow,
  actionWidth: swipeActionWidth,
  styleVars: swipeVars,
  threshold: swipeThreshold,
} = useSwipeRow()

// 行实例注册：既用于资金号输入聚焦，也用于「打开一行时收起其它行」
const onCellRef = (recordId: string, cell: SwipeCellInstance | null) => {
  if (cell) {
    swipeCellRefs[recordId] = cell
    registerCell(recordId, cell)
    return
  }
  delete swipeCellRefs[recordId]
  unregisterCell(recordId)
}

// 资金号输入框引用
const fundInputRefs: Record<string, HTMLInputElement> = {}

// 标记正在切换状态的记录（用于防止close事件清除确认状态）
const switchingIds = ref<string[]>([])

// 正在显示资金号输入框的记录ID列表
const fundInputIds = ref<string[]>([])

// 资金号提交中的记录ID列表（防止重复提交）
const submittingFundIds = ref<string[]>([])

// 存储用户输入的资金号（响应式）
const fundAccountNumbers = reactive<Record<string, string>>({})

// 侧拉菜单关闭时，重置展开标记、确认状态和资金号输入状态
const handleSwipeClose = (recordId: string) => {
  handleRowClose(recordId)
  // 如果正在切换状态，则不清除确认状态
  if (switchingIds.value.includes(recordId)) {
    return
  }
  const index = confirmingIds.value.indexOf(recordId)
  if (index > -1) {
    confirmingIds.value.splice(index, 1)
  }
  // 重置资金号输入状态
  const fundIndex = fundInputIds.value.indexOf(recordId)
  if (fundIndex > -1) {
    fundInputIds.value.splice(fundIndex, 1)
  }
  // 按钮集合已回到普通态：重新测量一次，供下次展开使用（不在滑动中测）
  const record = props.records.find(item => item.id === recordId)
  if (record) {
    nextTick(() => measureActionWidth(recordId, actionSignature(record)))
  }
}

// 操作区宽度：只在按钮集合变化（状态切换/列表刷新）后测一次并缓存，滑动中不读写布局
const {
  refFor: getActionsRef,
  get: getCachedActionWidth,
  measure: measureActionWidth,
  measureAll: measureActionWidths,
  clear: clearActionWidths,
} = useSwipeActionWidth()

// 按钮集合签名：只有签名变化才需要重新测量
const actionSignature = (record: Order): string => {
  if (!canSubmitFundAccount(record.status) && !canDeleteOrder(record.status)) return 'none'
  if (confirmingIds.value.includes(record.id)) return 'confirm'
  if (fundInputIds.value.includes(record.id)) return 'fund'
  return 'normal'
}

const currentRows = () => props.records.map(record => ({
  id: record.id,
  signature: actionSignature(record),
}))

// 行是否仍处于展开态：仅在提交成功等非手势时机读取一次，用于决定是否需要重新吸附
const isRowOpen = (id: string): boolean => {
  const cell = swipeCellRefs[id]?.$el as HTMLElement | undefined
  const wrapper = cell?.querySelector<HTMLElement>('.van-swipe-cell__wrapper')
  const transform = wrapper ? getComputedStyle(wrapper).transform : ''
  const match = transform.match(/matrix(?:3d)?\((.+)\)/)
  if (!match) return false
  const parts = match[1].split(',').map(Number)
  const tx = transform.startsWith('matrix3d') ? parts[12] : parts[4]
  return Number.isFinite(tx) && tx < -1
}

// 首屏与每页数据替换后测量本页所有行（此时按钮集合已渲染完成）
onMounted(() => {
  nextTick(() => measureActionWidths(currentRows()))
})

watch(() => props.records, () => {
  nextTick(() => measureActionWidths(currentRows()))
})

onBeforeUnmount(() => {
  clearActionWidths()
})

// 兜底宽度：首帧或尚未测量时使用，测量到真实宽度后以真实值为准
const getBaseSwipeWidth = (record: Order): number => {
  // 无可用操作的订单不提供侧拉，避免点出必然失败的按钮
  if (!canSubmitFundAccount(record.status) && !canDeleteOrder(record.status)) {
    return 0
  }
  if (confirmingIds.value.includes(record.id)) {
    return 200
  }
  if (fundInputIds.value.includes(record.id)) {
    return 240
  }
  const actionCount =
    Number(canSubmitFundAccount(record.status)) + Number(canDeleteOrder(record.status))
  return actionCount * swipeActionWidth
}

// 侧拉菜单宽度 = 当前按钮集合的实测宽度（含确认删除/资金号输入/长文案按钮等所有状态）
const getSwipeWidth = (record: Order): number =>
  getCachedActionWidth(record.id, actionSignature(record), getBaseSwipeWidth(record))

// 显示资金号输入框
const handleShowFundInput = async (record: Order) => {
  if (!canSubmitFundAccount(record.status)) {
    showToast('仅待审核订单可修改资金号')
    return
  }
  // 标记正在切换状态
  switchingIds.value.push(record.id)
  // 进入资金号输入状态
  fundInputIds.value.push(record.id)
  // 初始化输入框值
  if (!fundAccountNumbers[record.id]) {
    fundAccountNumbers[record.id] = ''
  }
  // 先等新按钮集合渲染并测量，再触发平移，避免宽度从兜底值跳变
  await nextTick()
  measureActionWidth(record.id, actionSignature(record))
  await nextTick()
  const swipeCell = swipeCellRefs[record.id]
  if (swipeCell && swipeCell.open) {
    swipeCell.open('right')
  }
  // 聚焦到输入框
  setTimeout(() => {
    const inputEl = fundInputRefs[record.id]
    if (inputEl) {
      inputEl.focus()
    }
  }, 100)
  // 清除切换状态标记
  const idx = switchingIds.value.indexOf(record.id)
  if (idx > -1) {
    switchingIds.value.splice(idx, 1)
  }
}

// 提交资金号
const submitFundAccount = async (record: Order) => {
  // 同一订单提交中忽略重复点击/回车，避免重复写资金号
  if (submittingFundIds.value.includes(record.id)) return
  if (!canSubmitFundAccount(record.status)) {
    showToast('仅待审核订单可修改资金号')
    return
  }
  const fundAccount = fundAccountNumbers[record.id]?.trim()
  if (!fundAccount) {
    showToast('请输入资金号')
    return
  }

  submittingFundIds.value.push(record.id)
  try {
    const res = await post('/user/orders/fund-account', {
      userId: getUserId(),
      orderId: record.id,
      fundAccount
    })
    if (res.code === 0) {
      showToast('提交成功')
      // 更新订单记录中的资金号
      emit('fund-submitted', record, fundAccount)
      // 重置输入状态
      const index = fundInputIds.value.indexOf(record.id)
      if (index > -1) {
        fundInputIds.value.splice(index, 1)
      }
      fundAccountNumbers[record.id] = ''
      // 按钮集合回到普通态：先测量新宽度，再让仍展开的行平移到正确位置
      await nextTick()
      measureActionWidth(record.id, actionSignature(record))
      if (isRowOpen(record.id)) {
        await nextTick()
        swipeCellRefs[record.id]?.open?.('right')
      }
    } else {
      showToast(res.message || '提交失败')
    }
  } catch (error) {
    logger.error('提交资金号失败:', error)
    showToast(getErrorMessage(error, '提交失败'))
  } finally {
    const idx = submittingFundIds.value.indexOf(record.id)
    if (idx > -1) submittingFundIds.value.splice(idx, 1)
  }
}

// 删除订单（两步确认）
const handleDelete = async (record: Order) => {
  // 仅待审核订单允许软删除
  if (!canDeleteOrder(record.status)) {
    showToast('仅支持删除待审核状态的订单')
    return
  }

  // 检查是否已处于确认状态
  const isConfirming = confirmingIds.value.includes(record.id)

  if (isConfirming) {
    // 第二步：确认删除，执行软删除
    try {
      const res = await del(`/user/orders/${record.id}`, { userId: getUserId() })
      if (res.code === 0) {
        showToast('已移至回收站')
        // 从列表中移除并更新统计
        emit('deleted', record)
      } else {
        showToast(res.message || '删除失败')
      }
    } catch (error) {
      logger.error('删除订单失败:', error)
      showToast(getErrorMessage(error, '删除失败'))
    } finally {
      // 移除确认状态
      const idx = confirmingIds.value.indexOf(record.id)
      if (idx > -1) {
        confirmingIds.value.splice(idx, 1)
      }
    }
  } else {
    // 标记正在切换状态，防止close事件清除确认状态
    switchingIds.value.push(record.id)
    // 进入确认状态
    confirmingIds.value.push(record.id)
    // 先等新按钮集合渲染并测量，再触发平移，避免 200 兜底值到实测值的宽度跳变
    await nextTick()
    measureActionWidth(record.id, actionSignature(record))
    await nextTick()
    const swipeCell = swipeCellRefs[record.id]
    if (swipeCell && swipeCell.open) {
      swipeCell.open('right')
    }
    // 清除切换状态标记
    const idx = switchingIds.value.indexOf(record.id)
    if (idx > -1) {
      switchingIds.value.splice(idx, 1)
    }
  }
}
</script>

<style scoped lang="scss">
// 记录列表
.record-list {
  padding: 8px 14px 0;
}

// 约束 1：行容器同时具备 overflow / contain: paint / clip-path，裁剪进入合成阶段，
// 关闭态停在行外的右滑菜单不会被滚动重光栅化画出来；圆角与 SwipeActionCell 同一套 token，
// 由行容器统一裁切，操作层右缘随卡片一起收圆角
:deep(.van-swipe-cell) {
  overflow: hidden;
  contain: paint;
  border-radius: var(--swipe-radius);
  clip-path: inset(0 round var(--swipe-radius));
  // 约束 8：行容器给不透明底色，避免合成时透出下层
  background-color: var(--paper);
  // 行间距放在行容器上：操作层高度与卡片一致，圆角裁切不会落到卡片外侧
  margin-bottom: 9px;

  // 行可聚焦：键盘进入时给出焦点环（outline 会被本行的 clip-path 裁掉，故内缩 2px）
  &:focus-visible {
    outline: 2px solid #07c160;
    outline-offset: -2px;
  }
}

// Vant 把收起动画时长写死在内联样式上，覆写为三端共用的 SWIPE 时长与曲线；
// 拖拽期豁免覆写：Vant 拖拽时内联 transitionDuration 为 0s 实现逐帧跟手，
// 若被 !important 覆盖，位移会变成补间动画追着手指跑（果冻感）
:deep(.van-swipe-cell:not(.is-swipe-dragging) .van-swipe-cell__wrapper) {
  transition-duration: var(--swipe-duration) !important;
  transition-timing-function: var(--swipe-easing) !important;
}

// 首屏加载中
.record-loading {
  padding: 28px 0 12px;
}

// 分页条：左侧总数，右侧 Vant 分页器（与移动端列表惯用形态一致）
.record-pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  // 底部留白与交单中心同一口径
  padding: 6px 2px var(--list-bottom-gap);

  &__hint {
    flex-shrink: 0;
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
  }

  :deep(.van-pagination) {
    flex: 1;
    min-width: 0;
    justify-content: flex-end;
  }

  :deep(.van-pagination__item) {
    min-width: 30px;
    height: 30px;
    font-size: 13px;
  }
}

.record-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background-color: var(--surface);
  border: 1px solid var(--line);
  // 圆角由外层 van-swipe-cell 统一裁切：卡片自带圆角会在左滑展开时
  // 露出右侧圆角边缘，与操作按钮之间形成断层漏底
  padding: 12px 14px;
}

.record-left {
  flex: 1;
  min-width: 0;
}

.record-title {
  font-size: 13px;
  font-weight: 650;
  color: var(--ink);
  margin-bottom: 5px;
  line-height: 1.5;
  word-break: break-all;
}

.record-user-info {
  font-size: 11px;
  color: var(--muted);
  margin-bottom: 4px;
}

.record-time {
  font-size: 10.5px;
  color: var(--faint);
  display: block;
  margin-bottom: 2px;
}

// 收单备注：管理后台为复合码订单补充的子任务名称，隶属该条做单数据
.record-remark {
  font-size: 11px;
  color: var(--muted);
  display: block;
  margin-top: 2px;
  word-break: break-all;
}

// 预付信息：整行独占，空间不足时在两项之间换行，单项不折行、不截断
.record-prepay {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 10px;
  margin-top: 3px;
  font-size: 11px;
  color: var(--muted);
  line-height: 1.5;

  &__item {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  &__item--paid {
    color: var(--success);
  }

  &__item--pending {
    color: var(--warn);
  }
}

.record-hint {
  font-size: 10.5px;
  color: var(--muted);
  display: block;
  margin-top: 2px;
}

.reject-reason {
  font-size: 11px;
  color: var(--danger);
  display: block;
  margin-top: 4px;
}

.record-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  flex-shrink: 0;
  margin-left: 12px;
}

.record-price {
  font-size: 15px;
  font-weight: 750;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

// 侧拉菜单样式（微信风格）
:deep(.van-swipe-cell__right) {
  display: flex;
  align-items: stretch;
  height: 100%;
  // 约束 4：关闭态且非拖拽时菜单不参与绘制；延迟与收起动画时长同源
  visibility: hidden;
  transition: visibility 0s linear var(--swipe-duration);
}

// 展开或横向拖拽时放行菜单绘制
:deep(.van-swipe-cell.is-swipe-active .van-swipe-cell__right) {
  visibility: visible;
  transition-delay: 0s;
}

.swipe-actions {
  display: flex;
  align-items: stretch;
  height: 100%;

  :deep(.van-button) {
    // 宽度由内容决定：操作区实际宽度即按钮合计宽度，right-width 按此测量值下发
    flex: 0 0 auto;
    min-width: var(--swipe-action-width);
    height: 100%;
    border-radius: 0;
    margin: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    font-size: 12px;
    font-weight: 500;
    padding: 0 4px;
    white-space: nowrap;

    &.van-button--danger {
      background-color: var(--danger);
      color: var(--surface);
    }

    &.van-button--warning {
      background-color: var(--warn);
      color: var(--surface);
    }

    &.van-button--primary {
      background-color: var(--brand);
      color: var(--surface);
    }
  }
}

// 资金号输入框区域：固定 240px，测量值即实际宽度
.fund-action {
  flex: 0 0 240px;
  width: 240px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 8px;
  background-color: var(--brand);
}

.fund-input {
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

.fund-input::placeholder {
  color: var(--faint);
}

// 「已合并去重」标签可点击：保留 van-tag 视觉，按钮只做点击热区
.merged-tag {
  display: inline-flex;
  vertical-align: middle;
  padding: 0;
  margin-left: 4px;
  font: inherit;
  line-height: 1;
  color: inherit;
  cursor: pointer;
  background: none;
  border: 0;

  &:focus-visible {
    outline: 2px solid #07c160;
    outline-offset: 2px;
    border-radius: 4px;
  }
}
</style>
