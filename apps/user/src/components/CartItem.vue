<template>
  <div
    class="cart-item"
    :class="{
      'is-selected': props.selectable && props.selected,
      'is-managing': props.selectable,
      'is-offline': props.offline,
    }"
  >
    <div
      v-if="props.selectable"
      class="item-check"
    >
      <van-checkbox
        :model-value="props.selected"
        icon-size="18px"
        @click.stop="emit('toggle', props.item)"
      />
    </div>
    <div
      class="item-info"
      @click="handleItemClick"
    >
      <div class="item-thumb">
        <div
          v-if="props.item.coverImage"
          class="item-cover"
        >
          <van-image
            :src="props.item.coverImage"
            width="100%"
            height="100%"
            fit="contain"
            lazy-load
          />
        </div>
        <div
          v-else
          class="no-image"
        >
          无图
        </div>
        <!-- 已下架印章：收藏仍保留在列表里，只标记不可做单 -->
        <span
          v-if="props.offline"
          class="item-stamp"
          role="img"
          aria-label="已下架"
        >已下架</span>
      </div>
      <div class="item-detail">
        <h4 class="item-name">
          {{ props.item.productName }}
        </h4>
        <p
          v-if="props.item.optionLabel"
          class="item-option"
        >
          {{ props.item.optionLabel }}
        </p>
        <p
          v-if="!priceHidden"
          class="item-price"
        >
          ¥{{ props.item.productPrice }}
        </p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { CartItem as CartItemEntity } from '@promo/shared/types'
import { usePriceVisibility } from '../composables/usePriceVisibility'

/**
 * 购物车项数据接口
 */
interface CartItemProps {
  item: CartItemEntity
  /** 批量管理模式：展示勾选框并隐藏逐项操作 */
  selectable?: boolean
  /** 是否已勾选 */
  selected?: boolean
  /** 产品已下架：封面盖「已下架」印章，整行弱化 */
  offline?: boolean
}

/**
 * 购物车项组件事件
 */
interface Emits {
  (e: 'click', item: CartItemProps['item']): void
  (e: 'toggle', item: CartItemProps['item']): void
}

// 不解构 props：解构后的布尔属性不会随父组件更新而响应（管理模式切换失效）
const props = withDefaults(defineProps<CartItemProps>(), {
  selectable: false,
  selected: false
})

const emit = defineEmits<Emits>()

/**
 * 收藏页跟随「隐藏价格」偏好：与大厅同一份状态，遮挡态只影响展示，
 * 点击进详情后的做单流程仍使用真实价格。
 */
const { priceHidden } = usePriceVisibility()

/**
 * 点击购物车项：管理模式下切换勾选，否则进入详情
 */
const handleItemClick = () => {
  if (props.selectable) {
    emit('toggle', props.item)
    return
  }
  emit('click', props.item)
}
</script>

<style scoped lang="scss">
.cart-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px;
  background: var(--surface);
  border: 1px solid var(--line);
  // 圆角由外层 van-swipe-cell（.cart-swipe）统一裁切：卡片自带圆角会在左滑
  // 展开时露出右侧圆角边缘，与操作按钮之间形成断层漏底
  transition: border-color var(--duration) var(--ease), background var(--duration) var(--ease);

  &.is-selected {
    border-color: var(--gold);
    background: var(--surface-2);
  }
}

.item-check {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  padding-right: 10px;

  :deep(.van-checkbox__icon--checked .van-icon) {
    background: var(--brand);
    border-color: var(--brand);
  }
}

.item-info {
  display: flex;
  gap: 12px;
  flex: 1;
  min-width: 0;

  :deep(.van-image) {
    flex: none;
  }

  // 封面原图统一 800x400（2:1），容器同比例；非 2:1 的图用 contain 完整显示
  .item-thumb {
    position: relative;
    flex: none;
    width: 96px;
    aspect-ratio: 2 / 1;
  }

  .item-cover {
    width: 100%;
    height: 100%;
    overflow: hidden;
    border-radius: 8px;
    background: var(--surface-2);

    :deep(.van-image) {
      display: block;
      width: 100%;
      height: 100%;
    }

    // 长按封面禁止系统「保存图片/查看大图」菜单与悬浮预览；
    // pointer-events: none 让触摸穿透命中行容器，按压流光照常触发
    :deep(.van-image__img) {
      -webkit-touch-callout: none;
      -webkit-user-select: none;
      user-select: none;
      pointer-events: none;
    }
  }

  .no-image {
    width: 100%;
    height: 100%;
    border-radius: 8px;
    background: var(--surface-2);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--faint);
    font-size: 12px;
  }
}

// 已下架：封面去色压暗，印章居中斜盖；文字弱化但不隐藏，
// 收藏条目本身必须留在列表里，让用户知道它还在、只是不能做单
.cart-item.is-offline {
  .item-cover {
    filter: grayscale(1);
    opacity: 0.5;
  }

  .no-image {
    opacity: 0.7;
  }

  .item-name {
    color: var(--muted);
  }

  .item-price {
    color: var(--faint);
  }
}

.item-stamp {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%) rotate(-12deg);
  padding: 1px 5px;
  border: 2px solid currentColor;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.35;
  letter-spacing: 0.16em;
  // 印章朱红取自主题 --danger，饱和但半透明，明显不刺眼
  color: rgba(156, 56, 45, 0.88);
  background: rgba(255, 255, 255, 0.66);
  box-shadow: inset 0 0 0 1px rgba(156, 56, 45, 0.28);
  pointer-events: none;
  user-select: none;
}

.item-detail {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  min-width: 0;

  .item-name {
    font-size: 13px;
    font-weight: 650;
    color: var(--ink);
    margin: 0;
    line-height: 1.4;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .item-option {
    font-size: 10.5px;
    color: var(--muted);
    margin: 0;
  }

  .item-price {
    margin: 0;
    font-size: 16px;
    font-weight: 750;
    color: var(--profit);
    font-variant-numeric: tabular-nums;
  }
}

.item-actions {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  margin-left: 8px;
}
</style>
