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

    <van-pull-refresh
      v-model="refreshing"
      @refresh="onRefresh"
    >
      <div
        class="cart-content"
        :class="{ 'has-batch-bar': manageMode }"
      >
        <!-- 环形轮播：整页替换原来的列表视图，卡片沿弧线立体排布，中间一张正对放大 -->
        <template v-if="visibleItems.length > 0">
          <FavoriteRing
            :items="visibleItems"
            :offline-ids="offlineIds"
            :manage-mode="manageMode"
            :selected-ids="selectedIds"
            @order="handleOrder"
            @toggle-select="toggleItem"
            @update:active-index="handleActiveIndexChange"
          />

          <!-- 居中卡的操作条：做单与单项取消收藏，批量移除仍在底部操作条 -->
          <div
            v-if="!manageMode"
            class="ring-actions"
          >
            <van-button
              round
              size="small"
              class="ring-actions__ghost"
              @click="handleRemoveActive"
            >
              取消收藏
            </van-button>
            <van-button
              type="primary"
              round
              size="small"
              class="ring-actions__primary"
              @click="handleOrderActive"
            >
              直接做单
            </van-button>
          </div>
          <p
            v-else
            class="ring-tip"
          >
            勾选要移除的收藏，用底部「批量移除」一起取消
          </p>
        </template>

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

    <!-- 底部批量操作条（仅主账户）：保留原有的批量移除能力 -->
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
        class="batch-remove"
        :disabled="selectedIds.length === 0"
        :loading="removing"
        @click="handleBatchRemove"
      >
        批量移除{{ selectedIds.length > 0 ? `（${selectedIds.length}）` : '' }}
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
import FavoriteRing from '../components/FavoriteRing.vue'
import PageMast from '../components/PageMast.vue'
import MastStats, { type MastStatItem } from '../components/MastStats.vue'
import UsageGuideButton from '../components/UsageGuideButton.vue'
import { CART_USAGE_GUIDE } from '../components/usageGuides'
import { useUser } from '../composables/useLocalStorage'
import { loadPriceVisibility } from '../composables/usePriceVisibility'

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

/** 轮播当前居中卡的下标 */
const activeIndex = ref(0)

// 全选基数必须是「当前可见」的收藏：筛选态下不能把看不见的项一起勾上
const allSelected = computed(
  () => visibleItems.value.length > 0 && selectedIds.value.length === visibleItems.value.length
)

/** 轮播停留的那张收藏：做单 / 取消收藏都作用在它身上 */
const activeItem = computed<CartItemEntity | null>(
  () => visibleItems.value[activeIndex.value] || null
)

/**
 * 切换管理模式
 */
const toggleManage = () => {
  if (!canManage.value) return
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
 * 统一走 /cart 接口。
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

/** 已下架数量：与卡片上的「下线了」印章同一判定，不做二次过滤 */
const offlineCount = computed(() => cartItems.value.filter(isOffline).length)
/** 可做单数量：总数 - 已下架 */
const availableCount = computed(() => cartItems.value.length - offlineCount.value)

/** 当前筛选下的可见列表：筛选只影响展示，不改动 cartItems 本身 */
const visibleItems = computed<CartItemEntity[]>(() => {
  if (filterTab.value === 'available') return cartItems.value.filter(item => !isOffline(item))
  if (filterTab.value === 'offline') return cartItems.value.filter(isOffline)
  return cartItems.value
})

/** 交给轮播的下架 id：判定口径只在这里维护一份 */
const offlineIds = computed(() => visibleItems.value.filter(isOffline).map(item => item.id))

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
 * 否则批量移除会把当前看不见的收藏一起删掉。
 */
const setFilter = (key: string): void => {
  if (key !== 'all' && key !== 'available' && key !== 'offline') return
  if (key === filterTab.value) return
  filterTab.value = key
  activeIndex.value = 0
  const visibleIdSet = new Set(visibleItems.value.map(item => item.id))
  selectedIds.value = selectedIds.value.filter(id => visibleIdSet.has(id))
}

/** 轮播切换居中卡：同步操作条作用的对象 */
const handleActiveIndexChange = (index: number) => {
  activeIndex.value = index
}

/**
 * 直接做单：跳转详情页并自动打开做单表单；已下架的只提示不下单
 */
const handleOrder = (item: CartItemEntity) => {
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

/** 操作条：对当前居中卡直接做单 */
const handleOrderActive = () => {
  if (!activeItem.value) return
  handleOrder(activeItem.value)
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
    } else {
      showToast(res.message || '取消收藏失败')
    }
  } catch (error) {
    logger.error('[CartView] 取消收藏失败:', error)
    showToast(getErrorMessage(error, '取消收藏失败'))
  }
}

/** 操作条：取消当前居中卡的收藏 */
const handleRemoveActive = async () => {
  if (!activeItem.value) return
  await handleRemove(activeItem.value)
  // 删掉的是最后一张时，游标回退到新的末位，避免操作条指向不存在的卡片
  const last = visibleItems.value.length - 1
  if (activeIndex.value > last) activeIndex.value = Math.max(last, 0)
}

/**
 * 批量移除所选收藏
 */
const handleBatchRemove = async () => {
  if (selectedIds.value.length === 0) return
  const ids = [...selectedIds.value]
  try {
    await showConfirmDialog({
      title: '批量移除',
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
      activeIndex.value = 0
      showToast('已取消收藏')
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
  // 收藏页版心 880：标题头与轮播用同一列，卡片边缘不会比白卡更宽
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

.cart-content {
  padding: 8px 0 calc(12px + env(safe-area-inset-bottom));

  &.has-batch-bar {
    padding-bottom: calc(76px + env(safe-area-inset-bottom));
  }
}

// 居中卡操作条：取消收藏靠左收缩，直接做单占满剩余宽度
.ring-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 max(14px, env(safe-area-inset-left));
  margin-top: 4px;

  .ring-actions__ghost {
    flex: none;
    height: 34px;
    padding: 0 16px;
    font-size: 12px;
    color: var(--ink-2);
    background: var(--surface);
    border-color: var(--line);
  }

  .ring-actions__primary {
    flex: 1;
    height: 34px;
    font-size: 13px;
    letter-spacing: 0.04em;
  }
}

.ring-tip {
  margin: 6px 0 0;
  text-align: center;
  font-size: 11px;
  letter-spacing: 0.02em;
  color: var(--faint);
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
  bottom: var(--tabbar-dock-offset);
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

// 桌面 / 宽屏：轮播与操作条限宽居中，固定操作条跟随内容宽度
@include desktop {
  .cart-content {
    max-width: 880px;
    margin: 0 auto;
    padding: 12px 0 calc(16px + env(safe-area-inset-bottom));

    &.has-batch-bar {
      padding-bottom: calc(80px + env(safe-area-inset-bottom));
    }
  }

  .ring-actions {
    max-width: 360px;
    margin: 6px auto 0;
    padding: 0;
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
