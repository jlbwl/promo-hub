<template>
  <div class="cart-page">
    <!-- 顶部 hero（与产品大厅一致：大标题在这里，不再用导航栏重复） -->
    <div class="cart-mast">
      <div class="mast-inner">
        <div class="mast-row">
          <span class="mast-brand">COLLECTION</span>
          <button
            v-if="canManage"
            type="button"
            class="manage-toggle"
            @click="toggleManage"
          >
            {{ manageMode ? '完成' : '管理' }}
          </button>
        </div>
        <div class="title-row">
          <h1>收藏</h1>
          <span class="mast-count">共 <b>{{ cartItems.length }}</b> 件</span>
        </div>
      </div>
    </div>

    <!-- 购物车列表 -->
    <van-pull-refresh
      v-model="refreshing"
      @refresh="onRefresh"
    >
      <div
        class="cart-content"
        :class="{ 'has-batch-bar': manageMode }"
      >
        <div
          v-if="cartItems.length > 0"
          class="cart-list"
          :style="swipeVars"
          @touchstart.capture="handleEdgeTouchCapture"
        >
          <van-swipe-cell
            v-for="item in cartItems"
            :key="`${item.id}-${manageMode}`"
            :ref="el => onCellRef(item.id, el as SwipeCellInstance | null)"
            v-bind="swipeRowAttrs(`${item.productName || '收藏项'} 左滑操作`, !swipeEnabled)"
            class="cart-swipe press-flow"
            :class="{ 'is-swipe-active': isSwipeActive(item.id), 'is-swipe-dragging': isRowDragging(item.id) }"
            :threshold="swipeThreshold"
            :disabled="!swipeEnabled"
            @keydown="handleRowKeydown(item.id, $event)"
            @open="handleSwipeOpen(item.id)"
            @close="handleSwipeClose(item.id)"
            @touchstart.passive="handleSwipeTouchStart(item.id, $event)"
            @touchmove.passive="handleSwipeTouchMove($event)"
            @touchend="handleSwipeTouchEnd"
            @touchcancel="handleSwipeTouchEnd"
          >
            <!-- 视觉隐藏的展开控件：承载 aria-expanded / aria-controls，不进 Tab 序列 -->
            <button
              v-if="swipeEnabled"
              v-bind="swipeToggleAttrs(item.id)"
              class="swipe-a11y-toggle"
              @click.stop="toggleRow(item.id)"
            />
            <CartItem
              :item="item"
              :is-employee="isEmployee"
              :selectable="manageMode"
              :selected="isSelected(item.id)"
              @click="handleItemClick"
              @toggle="toggleItem"
            />
            <template
              v-if="swipeEnabled"
              #right
            >
              <van-button
                :id="rowActionsId(item.id)"
                class="swipe-delete"
                square
                text="取消收藏"
                @click.stop="handleRemove(item)"
              />
            </template>
          </van-swipe-cell>
        </div>

        <!-- 加载失败：与“空收藏”区分，避免误导用户 -->
        <van-empty
          v-else-if="loadFailed"
          description="收藏加载失败"
          image-size="100"
        >
          <template #bottom>
            <van-button
              round
              type="primary"
              size="small"
              @click="loadCart"
            >
              重新加载
            </van-button>
          </template>
        </van-empty>

        <!-- 空状态：使用 Vant 内置内联 SVG，避免依赖境外 CDN -->
        <van-empty
          v-else
          description="收藏是空的"
          image-size="100"
        >
          <template #bottom>
            <van-button
              round
              type="primary"
              to="/home"
              size="small"
            >
              去选产品
            </van-button>
          </template>
        </van-empty>
      </div>
    </van-pull-refresh>

    <!-- 底部批量操作条（仅主账户） -->
    <div
      v-if="manageMode"
      class="batch-bar"
    >
      <van-checkbox
        :model-value="allSelected"
        icon-size="18px"
        class="batch-all"
        @click="toggleAll"
      >
        全选
      </van-checkbox>
      <van-button
        type="danger"
        size="small"
        round
        :disabled="selectedIds.length === 0"
        :loading="removing"
        @click="handleBatchRemove"
      >
        取消收藏{{ selectedIds.length > 0 ? `（${selectedIds.length}）` : '' }}
      </van-button>
    </div>

    <!-- 底部提示（子账户） -->
    <div
      v-if="isEmployee"
      class="employee-tip"
    >
      <van-icon name="info-o" />
      <span>此收藏属于主账户，您可以在做单时快速访问</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { ref, onMounted, computed } from 'vue'
import { useRouter } from 'vue-router'
import { get, del } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { CartItem as CartItemEntity } from '@promo/shared/types'
import { showToast, showConfirmDialog } from 'vant'
import CartItem from '../components/CartItem.vue'
import { useUser } from '../composables/useLocalStorage'
import { useSwipeRow } from '../composables/useSwipeRow'
import { loadPriceVisibility } from '../composables/usePriceVisibility'
import type { SwipeCellInstance } from 'vant'

/**
 * 路由实例
 */
const router = useRouter()

/**
 * 用户信息 composable
 */
const { getUserId, isEmployee: checkIsEmployee } = useUser()

/**
 * 收藏数据（接口沿用 /cart）
 */
const cartItems = ref<CartItemEntity[]>([])
const loadFailed = ref(false)

/**
 * 下拉刷新状态
 */
const refreshing = ref(false)

/**
 * 是否为员工账户（只读角色，不能做单或移除收藏）
 */
const isEmployee = computed(() => checkIsEmployee())

/**
 * 管理模式与批量选择（仅主账户可用）
 */
const manageMode = ref(false)
const selectedIds = ref<string[]>([])
const removing = ref(false)

const canManage = computed(() => !isEmployee.value && cartItems.value.length > 0)
/**
 * 左滑删除是否可用：员工只读不可删；批量管理模式下沿用原有批量操作
 */
const swipeEnabled = computed(() => !isEmployee.value && !manageMode.value)
const allSelected = computed(
  () => cartItems.value.length > 0 && selectedIds.value.length === cartItems.value.length
)

// 页面级左滑状态：同一时间只有一行展开；仅在横向拖拽/展开期间绘制菜单
const {
  registerCell,
  unregisterCell,
  isActive: isSwipeActive,
  isRowDragging,
  handleOpen: handleSwipeOpen,
  handleClose: handleSwipeClose,
  handleTouchStart: handleSwipeTouchStart,
  handleTouchMove: handleSwipeTouchMove,
  handleTouchEnd: handleSwipeTouchEnd,
  handleRowKeydown,
  handleEdgeTouchCapture,
  swipeRowAttrs,
  swipeToggleAttrs,
  rowActionsId,
  toggleRow,
  reset: resetSwipeRow,
  styleVars: swipeVars,
  threshold: swipeThreshold,
} = useSwipeRow()

// 行实例注册：用于「打开一行时收起其它行」；卸载时移除
const onCellRef = (id: string, cell: SwipeCellInstance | null) => {
  if (cell) {
    registerCell(id, cell)
    return
  }
  unregisterCell(id)
}

const isSelected = (id: string): boolean => selectedIds.value.includes(id)

/**
 * 切换管理模式
 */
const toggleManage = () => {
  if (!canManage.value) return
  // 管理模式会重建行（key 含模式），先复位展开/拖拽标记，避免残留可见态
  resetSwipeRow()
  manageMode.value = !manageMode.value
  selectedIds.value = []
}

/**
 * 切换单项勾选
 */
const toggleItem = (item: CartItemEntity) => {
  if (!manageMode.value) return
  const index = selectedIds.value.indexOf(item.id)
  if (index > -1) {
    selectedIds.value.splice(index, 1)
  } else {
    selectedIds.value.push(item.id)
  }
}

/**
 * 全选/取消全选
 */
const toggleAll = () => {
  selectedIds.value = allSelected.value ? [] : cartItems.value.map((item) => item.id)
}

/**
 * 加载收藏数据
 * 主账户读取自己的收藏；员工读取其主账户的收藏（user_info.id 即主账户 id）。
 * 统一走 /cart 接口，与 Tabbar 收藏徽标计数口径保持一致。
 * @returns 请求是否成功
 */
const loadCart = async (): Promise<boolean> => {
  // 收藏页同样跟随价格可见性：取到值后这里立即返回，pending 时借列表加载重试
  void loadPriceVisibility()
  try {
    const userId = getUserId()
    if (!userId) {
      cartItems.value = []
      return true
    }
    const res = await get<CartItemEntity[]>('/cart', { userId })
    if (res.code === 0) {
      cartItems.value = res.data || []
      loadFailed.value = false
    }
    return true
  } catch (error) {
    logger.error('[CartView] 获取收藏失败:', error)
    // 失败时不修改已有列表；首次加载失败则展示可重试的失败态
    if (cartItems.value.length === 0) loadFailed.value = true
    return false
  }
}

/**
 * 下拉刷新：重新请求收藏列表，失败时保留已展示的数据
 */
const onRefresh = async () => {
  const success = await loadCart()
  if (!success) {
    showToast('刷新失败，请稍后重试')
  }
  refreshing.value = false
}

/**
 * 点击收藏项：主账户直接进做单（跳转详情页并自动打开做单表单），员工只读进入详情
 */
const handleItemClick = (item: CartItemEntity) => {
  if (isEmployee.value) {
    router.push(`/product/${item.productId}`)
    return
  }
  router.push({
    path: `/product/${item.productId}`,
    query: {
      order: '1',
      ...(item.optionLabel ? { option: item.optionLabel } : {}),
    },
  })
}

/**
 * 取消单条收藏（员工只读，不可操作）
 */
const handleRemove = async (item: CartItemEntity) => {
  if (isEmployee.value) return
  try {
    const res = await del(`/cart/${item.id}`)
    if (res.code === 0) {
      showToast('已取消收藏')
      // 从列表中移除
      const index = cartItems.value.findIndex(i => i.id === item.id)
      if (index > -1) {
        cartItems.value.splice(index, 1)
      }
      // 通知 Tabbar 刷新收藏徽标计数
      window.dispatchEvent(new CustomEvent('favorites-changed'))
    } else {
      showToast(res.message || '取消收藏失败')
    }
  } catch (error) {
    logger.error('[CartView] 取消收藏失败:', error)
    showToast(getErrorMessage(error, '取消收藏失败'))
  }
}

/**
 * 批量取消所选收藏（员工只读，不可操作）
 */
const handleBatchRemove = async () => {
  if (isEmployee.value || selectedIds.value.length === 0) return
  const ids = [...selectedIds.value]
  try {
    await showConfirmDialog({
      title: '取消收藏',
      message: `确定取消收藏选中的 ${ids.length} 个产品？`,
    })
  } catch {
    return
  }

  removing.value = true
  try {
    const res = await del('/cart/batch', { ids })
    if (res.code === 0) {
      cartItems.value = cartItems.value.filter((item) => !ids.includes(item.id))
      selectedIds.value = []
      showToast('已取消收藏')
      // 通知 Tabbar 刷新收藏徽标计数
      window.dispatchEvent(new CustomEvent('favorites-changed'))
      if (cartItems.value.length === 0) {
        manageMode.value = false
      }
    } else {
      showToast(res.message || '取消收藏失败')
    }
  } catch (error) {
    logger.error('[CartView] 批量取消收藏失败:', error)
    showToast(getErrorMessage(error, '取消收藏失败'))
  } finally {
    removing.value = false
  }
}

/**
 * 组件挂载时加载数据
 */
onMounted(() => {
  loadCart()
})
</script>

<style scoped lang="scss">
.cart-page {
  min-height: 100%;
  background-color: var(--paper);
}

.cart-mast {
  position: relative;
  overflow: hidden;
  padding: 10px 14px 14px;
  background: var(--mast);
  border-bottom: 1px solid var(--mast-bottom);
  color: var(--mast-ink);

  &::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: repeating-linear-gradient(
      96deg,
      var(--stripe) 0 1px,
      transparent 1px 7px
    );
  }
}

.mast-inner {
  position: relative;
  z-index: 1;
}

.mast-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 28px;

  .mast-brand {
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.22em;
    color: var(--mast-accent);
  }
}

.title-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  margin-top: 8px;

  h1 {
    margin: 0;
    font-size: var(--fs-display);
    font-weight: 650;
    letter-spacing: 0.01em;
    color: var(--mast-ink);
  }

  .mast-count {
    padding-bottom: 3px;
    font-size: var(--fs-micro);
    color: var(--mast-muted);

    b {
      font-size: 11px;
      color: var(--brand);
    }
  }
}

.cart-swipe {
  // 约束 1：行容器同时具备 overflow / contain: paint / clip-path，裁剪进入合成阶段；
  // 圆角统一走 --swipe-radius token，页面不再各写一份 border-radius
  overflow: hidden;
  contain: paint;
  clip-path: inset(0 round var(--swipe-radius));
  border-radius: var(--swipe-radius);
  // 约束 8：行容器不透明底色，避免合成时透出下层
  background-color: var(--paper);

  // Vant 把动画时长写死在内联样式上，这里覆写为三端共用的 SWIPE 时长与曲线；
  // 拖拽期豁免覆写：Vant 拖拽时内联 transitionDuration 为 0s 实现逐帧跟手，
  // 若被 !important 覆盖，位移会变成补间动画追着手指跑（果冻感）
  &:not(.is-swipe-dragging) :deep(.van-swipe-cell__wrapper) {
    transition-duration: var(--swipe-duration) !important;
    transition-timing-function: var(--swipe-easing) !important;
  }

  // 约束 4：关闭态且非拖拽时菜单不参与绘制；延迟与收起动画时长同源
  :deep(.van-swipe-cell__right) {
    visibility: hidden;
    transition: visibility 0s linear var(--swipe-duration);
  }

  &.is-swipe-active :deep(.van-swipe-cell__right) {
    visibility: visible;
    transition-delay: 0s;
  }

  // 行可聚焦：键盘进入时给出焦点环（outline 会被本行的 clip-path 裁掉，故内缩 2px）
  :deep(.van-swipe-cell:focus-visible) {
    outline: 2px solid #07c160;
    outline-offset: -2px;
  }

  .swipe-delete {
    height: 100%;
    width: var(--swipe-action-width, 72px);
    padding: 0 6px;
    border: none;
    // 圆角由外层 .cart-swipe 统一裁切：按钮自带右圆角会与容器裁切曲线
    // 在非整数 DPR 下产生发丝缝（双圆角断层）
    background: var(--brand-deep);
    color: var(--on-dark);
    font-size: 12px;
    letter-spacing: 0.06em;
  }
}

.cart-content {
  padding: 12px 14px calc(12px + env(safe-area-inset-bottom));

  &.has-batch-bar {
    padding-bottom: calc(76px + env(safe-area-inset-bottom));
  }
}

.cart-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.manage-toggle {
  padding: 4px 6px;
  border: none;
  background: transparent;
  font: inherit;
  font-size: 13px;
  line-height: 1.2;
  color: var(--mast-accent);
  cursor: pointer;
}

.batch-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: calc(var(--van-tabbar-height) + env(safe-area-inset-bottom));
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  background: var(--surface);
  border-top: 1px solid var(--line);
  box-shadow: 0 -8px 20px -14px rgba(31, 24, 17, 0.4);

  .batch-all {
    font-size: 13px;
    color: var(--ink);
  }

  :deep(.van-button--danger) {
    height: 32px;
    padding: 0 16px;
    font-size: 12px;
  }
}

.employee-tip {
  position: fixed;
  bottom: calc(66px + env(safe-area-inset-bottom));
  left: 14px;
  right: 14px;
  background: rgba(234, 214, 176, 0.35);
  border: 1px solid var(--gold-soft);
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--brand-deep);
}

// 桌面 / 宽屏：列表限宽居中，固定操作条跟随内容宽度
@include desktop {
  .cart-mast {
    padding: 14px 24px 16px;
  }

  .mast-inner {
    max-width: 880px;
    margin: 0 auto;
  }

  .cart-content {
    max-width: 880px;
    margin: 0 auto;
    padding: 16px 24px calc(16px + env(safe-area-inset-bottom));

    &.has-batch-bar {
      padding-bottom: calc(80px + env(safe-area-inset-bottom));
    }
  }

  .cart-list {
    gap: 12px;
  }

  // 桌面端底部 Tabbar 已隐藏，操作条直接贴底
  .batch-bar {
    right: auto;
    bottom: 0;
    left: 50%;
    width: min(880px, calc(100vw - 48px));
    transform: translateX(-50%);
    border: 1px solid var(--line);
    border-bottom: none;
    border-radius: var(--r-md) var(--r-md) 0 0;
  }

  .employee-tip {
    right: auto;
    bottom: calc(66px + env(safe-area-inset-bottom));
    left: 50%;
    width: min(880px, calc(100vw - 48px));
    transform: translateX(-50%);
  }
}
</style>
