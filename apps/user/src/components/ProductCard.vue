<template>
  <div
    class="product-card"
    role="button"
    tabindex="0"
    :aria-label="product.title"
    @click="handleCardClick"
    @keydown.enter="handleCardClick"
    @keydown.space.prevent="handleCardClick"
    @pointerdown="handlePointerDown"
    @pointermove="handlePointerMove"
    @pointerup="handlePointerUp"
    @pointercancel="handlePointerUp"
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
          decoding="async"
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
        <!-- 封面右上角信息胶囊：分类标签在上，预付比例紧随其下 -->
        <div class="image-tags">
          <!-- 分类标签 -->
          <div
            v-if="categoryName"
            class="category-tag"
          >
            {{ categoryName }}
          </div>
          <!-- 预付比例胶囊：仅已开启预付（比例 > 0）且未被「隐藏预付」关闭时渲染 -->
          <span
            v-if="prepayRatioText && !maskPrepay"
            class="prepay-tag"
          >
            预付 {{ prepayRatioText }}
          </span>
        </div>
        <!-- 派单变更角标：跟随「一键派单」派单表的更新状态，固定封面左上角，无变更不渲染 -->
        <span
          v-if="dispatchTagText"
          class="change-badge"
          role="img"
          :aria-label="dispatchTagText"
        >
          {{ dispatchTagText }}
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
          <!-- 产品操作按钮（访客隐藏收藏 / 排单按钮） -->
          <div
            v-if="showAddButton"
            class="product-actions"
          >
            <!-- 排单：未加入为「排单」按钮，已加入直接显示队列序号（①②③） -->
            <button
              type="button"
              class="queue-btn"
              :class="{ 'is-queued': !!queuePosition }"
              :aria-label="queuePosition ? `已在排单第 ${queuePosition} 位` : '加入排单'"
              @click.stop="handleAddToQueue"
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

<script lang="ts">
import type { DispatchChangeTag, Product } from '@promo/shared/types'

/**
 * 产品卡片数据接口（在 Product 基础上附加本地展示状态）
 *
 * 导出供产品大厅的「翻卡」正面复用：翻卡正面必须是同一张卡片的同款渲染，
 * 不能另写一套卡片结构
 */
export interface ProductCardProduct extends Omit<Product, 'price' | 'originalPrice'> {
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
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import { useRoute } from 'vue-router'
import { formatQueueIndex } from '../utils/queueIndex'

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
  /** 登录用户手动隐藏预付比例（只隐藏预付相关展示，不影响价格/名称/分类） */
  maskPrepay?: boolean
  /** 已在「我的排单」中的位次（1 起）：有值时按钮显示序号 */
  queuePosition?: number
}

/**
 * 组件事件
 */
interface Emits {
  (e: 'click', product: ProductCardProps['product']): void
  (e: 'toggle-favorite', product: ProductCardProps['product']): void
  (e: 'add-to-queue', product: ProductCardProps['product']): void
}

const props = withDefaults(defineProps<ProductCardProps>(), {
  showActions: true,
  maskPrice: false,
  maskPrepay: false,
  queuePosition: undefined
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
  // 长按加入排单后浏览器仍会补发 click，这里按标记丢弃，避免误打开翻卡 / 详情
  if (suppressClick) return
  emit('click', props.product)
}

/**
 * 收藏 / 取消收藏切换（具体请求由父页面处理）
 */
const handleToggleFavorite = () => {
  emit('toggle-favorite', props.product)
}

/** 加入排单（具体请求由父页面处理；已在队列时由父页面提示） */
const handleAddToQueue = () => {
  emit('add-to-queue', props.product)
}

// ============ 长按卡片加入排单 ============

/** 长按判定时长（ms）与手指容差（px）：与排单队列组件的判定保持一致 */
const LONG_PRESS_MS = 500
const MOVE_TOLERANCE = 10

let pressTimer: number | null = null
let pressStartX = 0
let pressStartY = 0
let suppressClick = false
let suppressTimer: number | null = null

const clearPressTimer = () => {
  if (pressTimer !== null) {
    window.clearTimeout(pressTimer)
    pressTimer = null
  }
}

/** 长按触发后对本次手势补发的 click 持续抑制 */
const suppressUpcomingClick = () => {
  suppressClick = true
  if (suppressTimer !== null) window.clearTimeout(suppressTimer)
  suppressTimer = window.setTimeout(() => {
    suppressClick = false
    suppressTimer = null
  }, 350)
}

/**
 * 按下开始长按计时：只对登录用户生效（访客没有排单能力，长按不产生任何动作），
 * 命中卡片内的按钮时直接跳过，避免按住「排单/收藏」按钮触发长按。
 */
const handlePointerDown = (event: PointerEvent) => {
  if (!showAddButton.value) return
  const target = event.target as HTMLElement | null
  if (target?.closest('button')) return
  pressStartX = event.clientX
  pressStartY = event.clientY
  clearPressTimer()
  pressTimer = window.setTimeout(() => {
    pressTimer = null
    suppressUpcomingClick()
    emit('add-to-queue', props.product)
  }, LONG_PRESS_MS)
}

const handlePointerMove = (event: PointerEvent) => {
  if (pressTimer === null) return
  const moved =
    Math.abs(event.clientX - pressStartX) > MOVE_TOLERANCE ||
    Math.abs(event.clientY - pressStartY) > MOVE_TOLERANCE
  if (moved) clearPressTimer()
}

const handlePointerUp = () => {
  clearPressTimer()
}

onBeforeUnmount(() => {
  clearPressTimer()
  if (suppressTimer !== null) window.clearTimeout(suppressTimer)
})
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
  // 不给卡片建独立合成层：iOS 首帧对新建图层是异步光栅化的，未完成的图层整块空白，
  // 表现为「首屏少画一张卡片，滚动离开再回来才补上」；让卡片随页面滚动层一起绘制反而稳定
  transition: transform var(--duration) var(--ease), border-color var(--duration) var(--ease), box-shadow var(--duration) var(--ease);

  // 按压流光层：锥形渐变 360° 全覆盖金色，色值对齐管理后台仪表盘
  // 统计卡片按压金边（#e6a23c 深金 + #f5c77e 浅金高光），亮色带随旋转扫过形成流光；
  // 只在 :active 时生成：常驻的 4 倍尺寸渐变伪元素 + 无限动画会让每张卡片都被提升为合成层
  &:active::before {
    content: '';
    position: absolute;
    inset: -150%;
    background: conic-gradient(from 0deg, #e6a23c, #f5c77e 90deg, #e6a23c 180deg, #f5c77e 270deg, #e6a23c 360deg);
    animation: product-card-flow 1.6s linear infinite;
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
    transform: scale(0.98);
    // 静态描边让位给流光，松手随 :active 失效自动恢复
    border-color: transparent;
    // 外发光 halo：管理后台同款金色光晕向卡片四周溢出，叠加在原有投影之上
    box-shadow: 0 1px 2px rgba(60, 45, 25, 0.06), 0 0 8px rgba(230, 162, 60, 0.6), 0 4px 16px rgba(230, 162, 60, 0.3);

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

// 封面右上角信息胶囊组：分类标签与预付比例上下堆叠、右对齐；
// 预付比例由分类标签决定行位（无分类标签时自然顶到右上角）
.image-tags {
  position: absolute;
  top: 7px;
  right: 7px;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  pointer-events: none;
}

// 胶囊标签公共样式：分类标签与预付比例同形，只承载文案差异
.category-tag,
.prepay-tag {
  padding: 2px 5px;
  border-radius: var(--r-xs);
  font-size: 8.5px;
  letter-spacing: 0.04em;
  color: var(--tag-overlay-ink);
  background: var(--tag-overlay-bg);
  border: 1px solid var(--tag-overlay-line);
  // 去掉 backdrop-filter：逐卡实时模糊会在 iOS 滚动时反复重建图层
}

.prepay-tag {
  font-variant-numeric: tabular-nums;
}

// 派单变更角标：固定在封面左上角，沿用朱砂印泥红实底米白字，
// 只标记相对上次派单的变化，不拦截卡片点击、不参与布局
.change-badge {
  position: absolute;
  top: 7px;
  left: 7px;
  z-index: 3;
  padding: 2px 6px;
  border-radius: var(--r-xs);
  background: rgba(192, 57, 43, 0.92);
  color: #fff8f3;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1.5;
  letter-spacing: 0.04em;
  white-space: nowrap;
  box-shadow: 0 1px 2px rgba(122, 32, 24, 0.22);
  pointer-events: none;
  user-select: none;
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

.product-actions {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;

  // 视觉 27px，点击热区扩到约 44px
  &::after {
    content: '';
    position: absolute;
    inset: -8px;
  }
}

// 排单按钮：未加入显示「排单」，已加入显示队列序号（①②③）
.queue-btn {
  position: relative;
  z-index: 1;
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

  &:active {
    transform: scale(0.94);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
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
