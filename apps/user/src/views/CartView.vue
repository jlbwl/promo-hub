<template>
  <div class="cart-page">
    <!-- 顶部标题头：与佣金 / 交单同一套结构（标题 → 分割线 → 统计标签），统计格即筛选入口 -->
    <PageMast>
      <template #actions>
        <UsageGuideButton v-bind="CART_USAGE_GUIDE" />
        <button
          v-if="canManage"
          type="button"
          class="manage-toggle"
          @click="toggleManage"
        >
          {{ manageMode ? '完成' : '管理' }}
        </button>
      </template>
      <template #title>
        <h1 class="cart-title">
          收藏
        </h1>
      </template>
      <template #stats>
        <MastStats
          :items="statItems"
          :active="filterTab"
          interactive
          @select="setFilter"
        />
      </template>
    </PageMast>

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
          v-if="visibleItems.length > 0"
          class="cart-list"
          :style="swipeVars"
          @touchstart.capture="handleEdgeTouchCapture"
        >
          <van-swipe-cell
            v-for="item in visibleItems"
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
              :offline="isOffline(item)"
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
          v-else-if="cartItems.length === 0"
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

        <!-- 筛选后为空：与「收藏是空的」区分，避免用户误以为收藏丢了 -->
        <van-empty
          v-else
          :description="emptyFilterText"
          image-size="100"
        >
          <template #bottom>
            <van-button
              round
              type="primary"
              size="small"
              @click="setFilter('all')"
            >
              查看全部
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
import PageMast from '../components/PageMast.vue'
import MastStats, { type MastStatItem } from '../components/MastStats.vue'
import UsageGuideButton from '../components/UsageGuideButton.vue'
import { CART_USAGE_GUIDE } from '../components/usageGuides'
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
const { getUserId } = useUser()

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
 * 管理模式与批量选择
 */
const manageMode = ref(false)
const selectedIds = ref<string[]>([])
const removing = ref(false)

const canManage = computed(() => cartItems.value.length > 0)

/**
 * 顶部统计标签的筛选维度：统计格本身就是筛选入口，不再额外占一行胶囊
 */
type FavoriteFilter = 'all' | 'available' | 'offline'
const filterTab = ref<FavoriteFilter>('all')

/**
 * 左滑删除是否可用：批量管理模式下沿用原有批量操作
 */
const swipeEnabled = computed(() => !manageMode.value)
// 全选基数必须是「当前可见」的收藏：筛选态下不能把看不见的项一起勾上
const allSelected = computed(
  () => visibleItems.value.length > 0 && selectedIds.value.length === visibleItems.value.length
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
  selectedIds.value = allSelected.value ? [] : visibleItems.value.map((item) => item.id)
}

/**
 * 加载收藏数据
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
 * 已下架收藏的点击提示：直白说明产品被产品经理下架，
 * 不再把用户带到详情页/做单表单去撞「缺少必要参数」这类技术化报错。
 */
const OFFLINE_FAVORITE_MESSAGE = '该产品已被产品经理下架'

/**
 * 收藏项是否已下架（不可做单）。
 * 接口按 productId 回填产品当前状态；非 published（含产品已删除的空串）都视为下架。
 * 字段缺失（旧响应）时不误标，避免把正常产品盖成「已下架」。
 */
const isOffline = (item: CartItemEntity): boolean =>
  item.productStatus !== undefined && item.productStatus !== 'published'

/** 已下架数量：与列表里的「下线了」印章同一判定，不做二次过滤 */
const offlineCount = computed(() => cartItems.value.filter(isOffline).length)
/** 可做单数量：总数 - 已下架 */
const availableCount = computed(() => cartItems.value.length - offlineCount.value)

/** 当前筛选下的可见列表：筛选只影响展示，不改动 cartItems 本身 */
const visibleItems = computed<CartItemEntity[]>(() => {
  if (filterTab.value === 'available') return cartItems.value.filter(item => !isOffline(item))
  if (filterTab.value === 'offline') return cartItems.value.filter(isOffline)
  return cartItems.value
})

/** 筛选后为空的兜底文案 */
const emptyFilterText = computed(() =>
  filterTab.value === 'offline' ? '没有已下架的收藏' : '没有可做单的收藏'
)

/** 顶部统计标签：前三格同时是筛选项，管理模式下追加只读的「已选中」 */
const statItems = computed<MastStatItem[]>(() => {
  const items: MastStatItem[] = [
    { key: 'all', label: '全部', value: cartItems.value.length },
    { key: 'available', label: '可做单', value: availableCount.value },
    {
      key: 'offline',
      label: '已下架',
      value: offlineCount.value,
      tone: offlineCount.value > 0 ? 'warn' : 'default',
    },
  ]
  if (manageMode.value) {
    items.push({ key: 'selected', label: '已选中', value: selectedIds.value.length, interactive: false })
  }
  return items
})

/**
 * 切换筛选：同时把不可见的已选收敛掉，
 * 否则批量取消会把当前看不见的收藏一起删掉。
 */
const setFilter = (key: string): void => {
  if (key !== 'all' && key !== 'available' && key !== 'offline') return
  if (key === filterTab.value) return
  filterTab.value = key
  const visibleIdSet = new Set(visibleItems.value.map(item => item.id))
  selectedIds.value = selectedIds.value.filter(id => visibleIdSet.has(id))
  resetSwipeRow()
}

/**
 * 点击收藏项：已下架的只提示不下单，其余跳转详情页并自动打开做单表单
 */
const handleItemClick = (item: CartItemEntity) => {
  if (isOffline(item)) {
    showToast(OFFLINE_FAVORITE_MESSAGE)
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
 * 取消单条收藏
 */
const handleRemove = async (item: CartItemEntity) => {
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
 * 批量取消所选收藏
 */
const handleBatchRemove = async () => {
  if (selectedIds.value.length === 0) return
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
  // 收藏列表版心 880：标题头与列表用同一列，卡片边缘不会比白卡更宽
  --mast-max: 880px;
}

// 顶部标题头内的标题：与佣金 / 交单保持同一字号规范
.cart-title {
  margin: 0 0 14px;
  font-size: var(--fs-display);
  font-weight: 650;
  letter-spacing: 0.01em;
  color: var(--mast-ink);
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

// 桌面 / 宽屏：列表限宽居中，固定操作条跟随内容宽度
@include desktop {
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
}

// >=1024px：左侧栏占位后，固定底栏不能再按视口居中，改为相对内容列居中
@include desktop-sidebar {
  .batch-bar {
    left: calc(var(--shell-sidebar-w, 0px) + (100vw - var(--shell-sidebar-w, 0px)) / 2);
    width: min(880px, calc(100vw - var(--shell-sidebar-w, 0px) - 48px));
  }
}
</style>
