<template>
  <div
    class="product-card"
    role="button"
    tabindex="0"
    :aria-label="product.title"
    @click="handleCardClick"
    @keydown.enter="handleCardClick"
    @keydown.space.prevent="handleCardClick"
  >
    <!-- 内层内容容器：白色遮挡流光层中心，四周露出 2px 流光框（避免内容盖住流光） -->
    <div class="product-card__content">
      <!-- 产品封面图 -->
      <div class="product-image">
        <van-image
          width="100%"
          height="100"
          fit="cover"
          :src="product.cover || product.coverImage"
          lazy-load
        >
          <template #error>
            <div class="image-error">
              <van-icon
                name="photo-fail"
                size="26"
              />
            </div>
          </template>
        </van-image>
        <!-- 预付比例飘带：仅已开启预付（比例 > 0）时渲染 -->
        <div
          v-if="prepayRatioText"
          class="prepay-ribbon-clip"
        >
          <span class="prepay-ribbon">预付 {{ prepayRatioText }}</span>
        </div>
        <!-- 分类标签 -->
        <div
          v-if="categoryName"
          class="category-tag"
        >
          {{ categoryName }}
        </div>
        <!-- 派单变更水印：跟随「一键派单」派单表的更新状态，无变更不渲染 -->
        <span
          v-if="dispatchTagText"
          class="change-stamp"
          role="img"
          :aria-label="dispatchTagText"
        >
          <span
            class="change-stamp__ring"
            aria-hidden="true"
          />
          <span class="change-stamp__text">{{ dispatchTagText }}</span>
          <span
            class="change-stamp__wind"
            aria-hidden="true"
          />
        </span>
      </div>
      <!-- 产品信息 -->
      <div class="product-info">
        <h3 class="product-title">
          {{ product.title }}
        </h3>
        <div
          v-if="!priceHidden || isGuestMasked || showAddButton"
          class="product-bottom"
        >
          <span
            v-if="!priceHidden"
            class="product-price"
          ><span class="cur">¥</span><b>{{ priceText }}</b></span>
          <span
            v-else-if="isGuestMasked"
            class="product-price product-price--guest"
            aria-label="登录后查看价格"
          >
            登录后查看
          </span>
          <!-- 产品操作按钮（访客隐藏收藏按钮） -->
          <div
            v-if="showAddButton"
            class="product-actions"
          >
            <button
              type="button"
              class="fav-btn"
              :class="{ active: product.inCart }"
              :aria-label="product.inCart ? '取消收藏' : '收藏'"
              @click.stop="handleToggleFavorite"
            >
              <van-icon :name="product.inCart ? 'star' : 'star-o'" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import type { DispatchChangeTag, Product } from '@promo/shared/types'

/**
 * 产品数据接口（在 Product 基础上附加本地展示状态）
 */
interface ProductCardProduct extends Omit<Product, 'price' | 'originalPrice'> {
  /** 访客脱敏时服务端返回 null */
  price: number | null
  originalPrice?: number | null
  /** 价格是否因未登录被服务端脱敏 */
  priceMasked?: boolean
  cover?: string
  inCart?: boolean
  sales?: number
  /** 服务端按派单批次下发的变更标签（无变更时不下发） */
  dispatchTag?: DispatchChangeTag
}

/** 派单变更标签文案：服务端已按优先级只下发一个标签 */
const DISPATCH_TAG_TEXT: Record<DispatchChangeTag, string> = {
  new: '上新',
  price_up: '涨价',
  price_down: '降价',
  file: '换文件',
}

interface ProductCardProps {
  product: ProductCardProduct
  categoryName?: string
  showActions?: boolean
  /** 登录用户手动隐藏价格 */
  maskPrice?: boolean
}

/**
 * 组件事件
 */
interface Emits {
  (e: 'click', product: ProductCardProps['product']): void
  (e: 'toggle-favorite', product: ProductCardProps['product']): void
}

const props = withDefaults(defineProps<ProductCardProps>(), {
  showActions: true,
  maskPrice: false
})

const emit = defineEmits<Emits>()

const route = useRoute()

/**
 * 收藏按钮是否可见：访客隐藏，登录用户可见
 * 依赖 route.path：localStorage 非响应式，登录跳转回首页后随路由重新求值
 */
const showAddButton = computed(() => {
  void route.path
  return props.showActions && !!localStorage.getItem('user_token')
})

/**
 * 访客脱敏：服务端标记或价格为空时，不渲染真实价格
 */
const isGuestMasked = computed(() => props.product.priceMasked === true || props.product.price == null)

/**
 * 价格展示：按实际价格值显示，去掉末尾多余的 0，不做四舍五入。
 * 8.00 → 8，8.50 → 8.5，8.88 → 8.88。
 */
const priceText = computed(() => {
  const raw = props.product.price
  if (raw === null || raw === undefined) return ''
  const value = Number(raw)
  if (!Number.isFinite(value)) return String(raw)
  return String(value)
})

/**
 * 价格是否需要遮挡：手动隐藏或访客脱敏
 */
const priceHidden = computed(() => props.maskPrice || isGuestMasked.value)

/**
 * 预付比例提示：仅在产品确实开启预付（比例 > 0）时返回文本。
 * null / undefined / 0 均表示未开启，返回空字符串，模板不渲染任何占位。
 * 展示格式与经理端一致：最多两位小数，并去掉末尾多余的 0。
 */
const prepayRatioText = computed(() => {
  const ratio = props.product.prepayRatio
  if (ratio === null || ratio === undefined) return ''
  const value = Number(ratio)
  if (!Number.isFinite(value) || value <= 0) return ''
  return `${value.toFixed(2).replace(/\.?0+$/, '')}%`
})

/**
 * 派单变更水印文案：仅在服务端下发标签时出现，无变更保持卡片原样
 */
const dispatchTagText = computed(() => {
  const tag = props.product.dispatchTag
  return tag ? DISPATCH_TAG_TEXT[tag] || '' : ''
})

/**
 * 点击产品卡片
 */
const handleCardClick = () => {
  emit('click', props.product)
}

/**
 * 收藏 / 取消收藏切换（具体请求由父页面处理）
 */
const handleToggleFavorite = () => {
  emit('toggle-favorite', props.product)
}
</script>

<style scoped lang="scss">
.product-card {
  position: relative;
  display: flex;
  flex-direction: column;
  background-color: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  overflow: hidden;
  // 阴影改为小半径：iOS Safari 长列表滚动时，大 blur 阴影会逐卡重绘导致卡片闪失
  box-shadow: 0 1px 2px rgba(60, 45, 25, 0.06);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  // 长按禁止选中文字与系统「拷贝/查询」菜单，保证卡片整体按压体验
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
  // 每张卡片独立合成层：iOS Safari 滚动时避免卡片被裁掉 / 重绘丢失（表现为短暂消失或闪白）
  -webkit-transform: translateZ(0);
  transform: translateZ(0);
  -webkit-backface-visibility: hidden;
  backface-visibility: hidden;
  will-change: transform;
  transition: transform var(--duration) var(--ease), border-color var(--duration) var(--ease), box-shadow var(--duration) var(--ease);

  // 按压流光层：锥形渐变 360° 全覆盖金色，色值对齐管理后台仪表盘
  // 统计卡片按压金边（#e6a23c 深金 + #f5c77e 浅金高光），亮色带随旋转扫过形成流光；
  // 不叠加 filter: blur()——它会让每张卡片额外分配一张大尺寸离屏图层，iOS 长列表下开销过高；
  // 默认暂停（animation-play-state），闲置零功耗，按压时才运行
  &::before {
    content: '';
    position: absolute;
    inset: -150%;
    background: conic-gradient(from 0deg, #e6a23c, #f5c77e 90deg, #e6a23c 180deg, #f5c77e 270deg, #e6a23c 360deg);
    opacity: 0;
    transition: opacity 0.15s ease;
    animation: product-card-flow 1.6s linear infinite;
    animation-play-state: paused;
    pointer-events: none;
  }

  // 内层内容容器：白色遮挡流光层中心并抬升内容层级，
  // 四周露出 2px 流光框（1px 描边区 + 1px 间隙，对齐管理后台金边粗细），同心圆角
  .product-card__content {
    position: relative;
    z-index: 1;
    margin: 1px;
    overflow: hidden;
    border-radius: calc(var(--r-md) - 2px);
    background: var(--surface);
    // 按压时的环内缘光晕随过渡淡入淡出
    transition: box-shadow var(--duration) var(--ease);
  }

  &:active {
    // 保留 translateZ(0)，按压时不丢合成层，避免松手后卡片重新光栅化闪一下
    -webkit-transform: translateZ(0) scale(0.98);
    transform: translateZ(0) scale(0.98);
    // 静态描边让位给流光，松手随 :active 失效自动恢复
    border-color: transparent;
    // 外发光 halo：管理后台同款金色光晕向卡片四周溢出，叠加在原有投影之上
    box-shadow: 0 1px 2px rgba(60, 45, 25, 0.06), 0 0 8px rgba(230, 162, 60, 0.6), 0 4px 16px rgba(230, 162, 60, 0.3);

    &::before {
      opacity: 1;
      animation-play-state: running;
    }

    // 环内缘光晕：内容容器阴影向外扩进流光环，边缘柔和不生硬
    .product-card__content {
      box-shadow: 0 0 6px rgba(230, 162, 60, 0.55);
    }
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

// 只跑 transform: rotate()，纯合成层动画，移动端 60fps
@keyframes product-card-flow {
  to {
    transform: rotate(360deg);
  }
}

.product-image {
  position: relative;
  // 移动端 3 列下卡片宽度随屏宽缩放，封面按 2 列时的 63:40 比例等比缩放，
  // 不用固定高度，避免卡片变窄后把封面压扁走形
  aspect-ratio: 63 / 40;
  overflow: hidden;

  // van-image 的 height 属性会写死 100px，这里改为跟随等比容器
  :deep(.van-image) {
    height: 100% !important;
  }

  // 长按图片禁止系统「保存图片/查看大图」菜单与悬浮预览；
  // pointer-events: none 让触摸穿透命中父级卡片，:active 流光照常触发
  :deep(.van-image__img) {
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
    pointer-events: none;
  }

  .image-error {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    background-color: var(--surface-2);
    color: var(--faint);
  }

  // 桌面 / 宽屏：封面原图规格为 800x400（2:1），容器按同比例展示，避免裁切
  @include desktop {
    height: auto;
    aspect-ratio: 2 / 1;
    background: var(--surface-2);

    :deep(.van-image) {
      height: 100% !important;
    }

    // 非 2:1 的历史/外链封面不裁主体，留边由容器底色承接
    :deep(.van-image__img) {
      object-fit: contain !important;
    }

    .image-error {
      height: 100%;
    }
  }
}

.category-tag {
  position: absolute;
  top: 7px;
  right: 7px;
  z-index: 2;
  padding: 2px 5px;
  border-radius: var(--r-xs);
  font-size: 8.5px;
  letter-spacing: 0.04em;
  color: var(--tag-overlay-ink);
  background: var(--tag-overlay-bg);
  border: 1px solid var(--tag-overlay-line);
  // 去掉 backdrop-filter：逐卡实时模糊会在 iOS 滚动时反复重建图层，改为独立合成层
  -webkit-transform: translateZ(0);
  transform: translateZ(0);
}

// 派单变更水印：沿用收藏页「下线了」印章语言，但改用印泥红（朱砂印章色）
// （细圆环衬底 + 朱砂实底米白字章条逆时针 8° + 右侧渐隐风线 + 半透明），
// 只标记相对上次派单的变化，不拦截卡片点击、不影响原有布局
.change-stamp {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0.92;
  pointer-events: none;
  user-select: none;
}

.change-stamp__ring {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 56px;
  height: 56px;
  margin: -28px 0 0 -28px;
  border: 1px solid rgba(176, 58, 46, 0.6);
  border-radius: 50%;
  box-shadow: inset 0 0 0 2px rgba(255, 214, 206, 0.3);
}

.change-stamp__text {
  position: relative;
  padding: 0 7px;
  border-radius: 2px;
  background: rgba(192, 57, 43, 0.88);
  color: #fff8f3;
  font-size: 12px;
  font-weight: 800;
  line-height: 18px;
  letter-spacing: 0.1em;
  white-space: nowrap;
  transform: rotate(-8deg);
  box-shadow: 0 1px 2px rgba(122, 32, 24, 0.22);
}

.change-stamp__wind {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 18px;
  height: 14px;
  margin: -7px 0 0 26px;
  transform: rotate(-8deg);
  background: repeating-linear-gradient(
    to bottom,
    rgba(176, 58, 46, 0.55) 0 1.5px,
    transparent 1.5px 5px
  );
  -webkit-mask-image: linear-gradient(to right, #000, transparent);
  mask-image: linear-gradient(to right, #000, transparent);
}

.product-info {
  display: flex;
  flex-direction: column;
  flex: 1;
  padding: 9px 10px 10px;
}

.product-title {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--ink);
  line-height: 1.4;
  height: 35px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.product-bottom {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  margin-top: auto;
  padding-top: 7px;
}

.product-price {
  display: flex;
  align-items: baseline;
  color: var(--profit);
  font-variant-numeric: tabular-nums;

  .cur {
    font-size: 9.5px;
    font-weight: 600;
  }

  b {
    font-size: var(--fs-price-card);
    font-weight: 750;
    letter-spacing: -0.02em;
  }
}

/* 访客态文案：与真实价格同高，避免切换时卡片高度跳变 */

/* 访客：价格位直接给出登录引导，文案与占位同高 */
.product-price--guest {
  min-height: 18px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--brand);
}

/* 预付比例飘带：裁切容器限定在封面左上角，避免影响其他内容 */
.prepay-ribbon-clip {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 1;
  width: 78px;
  height: 78px;
  overflow: hidden;
  pointer-events: none;
}

/* 45° 斜带：中心点固定在 (22, 28)，宽度随文案自适应；两端由裁切容器自然收口，文字始终留在封面内 */
.prepay-ribbon {
  position: absolute;
  top: 28px;
  left: 22px;
  width: max-content;
  padding: 2px 26px;
  // 末尾补 translateZ(0)：飘带单独合成，避免压在封面图上被反复重绘
  -webkit-transform: translate(-50%, -50%) rotate(-45deg) translateZ(0);
  transform: translate(-50%, -50%) rotate(-45deg) translateZ(0);
  background-color: #c2410c;
  color: #fff8ed;
  font-size: 8.5px;
  font-weight: 600;
  line-height: 1.5;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.product-actions {
  position: relative;
  display: flex;
  align-items: center;

  // 视觉 27px，点击热区扩到约 44px
  &::after {
    content: '';
    position: absolute;
    inset: -8px;
  }
}

.fav-btn {
  position: relative;
  z-index: 1;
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

  &:disabled {
    cursor: default;
  }

  &:active:not(:disabled) {
    transform: scale(0.94);
  }
}
</style>
