<template>
  <div
    ref="pageRef"
    class="product-detail-page"
  >
    <!-- 顶部导航栏 -->
    <van-nav-bar
      title="产品详情"
      left-arrow
      fixed
      placeholder
      @click-left="handleBack"
    />

    <!-- 翻卡背面：详情未就绪时给出骨架占位（含失败后可重试），避免翻过来先看到空白 -->
    <div
      v-if="embeddedPlaceholder"
      class="detail-placeholder"
    >
      <ProductDetailSkeleton v-if="!embeddedFailed" />
      <div
        v-else
        class="detail-placeholder__failed"
      >
        <p class="detail-placeholder__text">
          产品详情加载失败
        </p>
        <div class="detail-placeholder__actions">
          <van-button
            size="small"
            type="primary"
            plain
            :loading="retrying"
            @click="retryDetail"
          >
            重新加载
          </van-button>
          <van-button
            size="small"
            plain
            @click="handleBack"
          >
            返回
          </van-button>
        </div>
      </div>
    </div>

    <!-- 访客无价格成交后的软提示：不弹窗、不阻断操作 -->
    <div
      v-if="guestLoginHintVisible"
      class="guest-login-tip"
    >
      <span>想查看订单进度？</span>
      <button
        type="button"
        class="guest-login-tip__action"
        @click="handleGuestLogin"
      >
        登录一下
      </button>
    </div>

    <!-- 产品轮播图已隐藏 -->

    <!-- 产品基本信息 -->
    <div class="detail-mast">
      <div class="product-info">
        <div
          v-if="!isShareMode"
          class="price-row"
        >
          <span
            v-if="priceMasked"
            class="price price--guest"
            role="button"
            tabindex="0"
            @click="handlePriceLogin"
            @keydown.enter="handlePriceLogin"
          >登录后查看</span>
          <span
            v-else-if="!priceHiddenByUser"
            class="price"
          >{{ product.price }}</span>
          <span
            v-if="product.stock === 0"
            class="stock-badge sold-out"
          >
            已售罄
          </span>
          <span
            v-else-if="product.stock > 0"
            class="stock-badge"
          >
            库存 {{ product.stock }} 件
          </span>
          <span
            v-else
            class="stock-badge unlimited"
          >
            库存充足
          </span>
        </div>
        <h2 class="title">
          {{ product.title }}
        </h2>
        <div class="meta-row">
          <span class="rate">好评率 {{ product.rate || '100%' }}</span>
        </div>
      </div>
    </div>

    <div class="detail-body">
      <!-- 产品描述 -->
      <div class="product-desc">
        <h3 class="section-title">
          产品描述
        </h3>
        <div
          ref="descContentRef"
          class="desc-content"
          @click="handleDescContentClick"
          v-html="safeDescription"
        />
      </div>

      <!-- 单选框组（渠道经理设置的选项） -->
      <div
        v-if="product.options && product.options.length > 0"
        class="option-section"
      >
        <h3 class="section-title">
          产品选项
        </h3>
        <van-radio-group
          v-model="selectedOption"
          class="option-radio-group"
        >
          <van-cell-group inset>
            <van-cell
              v-for="(opt, idx) in product.options"
              :key="idx"
              :title="opt.label"
              clickable
              class="option-cell press-flow"
              :class="{
                'press-flow--flowing': selectedOption === idx,
                'option-cell--disabled': isOptionExhausted(opt)
              }"
              @click="selectOption(idx)"
            >
              <template #right-icon>
                <van-radio
                  :name="idx"
                  :disabled="isOptionExhausted(opt)"
                />
              </template>
              <template #label>
                <div class="option-meta">
                  <span
                    v-if="opt.remaining !== undefined"
                    class="option-limit"
                    :class="{ 'option-limit--empty': opt.remaining === 0 }"
                  >
                    {{ opt.remaining > 0 ? `剩余 ${opt.remaining} 单` : '已限量' }}
                  </span>
                  <span
                    v-else-if="opt.limit"
                    class="option-limit"
                  >
                    限量 {{ opt.limit }} 单
                  </span>
                  <span
                    v-if="opt.redirectUrl"
                    class="option-redirect"
                  >
                    做单后跳转
                  </span>
                  <span
                    v-else-if="opt.scanImageUrl"
                    class="option-redirect"
                  >
                    做单后扫码
                  </span>
                </div>
              </template>
            </van-cell>
          </van-cell-group>
        </van-radio-group>
      </div>
    </div>

    <!-- 底部操作栏：翻卡背面未就绪时先不渲染，避免用户在无数据的详情上做单 -->
    <van-action-bar v-if="!embeddedPlaceholder">
      <van-action-bar-icon
        v-if="!isShareMode"
        icon="share-o"
        text="转发分享"
        @click="handleShare"
      />
      <!-- 收藏：与产品大厅 / 收藏页共用同一套收藏接口，未登录点击引导登录 -->
      <van-action-bar-icon
        class="fav-action"
        :class="{ 'is-active': inCart }"
        :icon="inCart ? 'star' : 'star-o'"
        :text="inCart ? '已收藏' : '收藏'"
        :aria-label="inCart ? '取消收藏' : '收藏'"
        :aria-pressed="inCart"
        :disabled="!favoriteAvailable || favoritePending"
        @click="handleToggleFavorite"
      />
      <van-action-bar-button
        type="primary"
        text="去做单"
        :disabled="allOptionsExhausted"
        @click="handleGoOrder"
      />
    </van-action-bar>

    <!-- 分享弹窗 -->
    <van-popup
      v-model:show="shareVisible"
      position="center"
      round
      :style="{ width: '300px' }"
    >
      <div class="share-container">
        <div class="share-header">
          <span class="share-title">{{ product.title }}</span>
          <van-icon
            name="cross"
            @click="shareVisible = false"
          />
        </div>
        <p class="share-hint">
          朋友点开就能下单，不用注册
        </p>
        <div class="share-qrcode">
          <img
            v-if="shareQrCode"
            :src="shareQrCode"
            alt="分享二维码"
            class="qrcode-image"
          >
          <div
            v-else
            class="qrcode-loading"
          >
            <van-loading type="spinner" />
          </div>
        </div>
        <div class="share-tip">
          扫码即可做单
        </div>
        <van-button
          class="save-poster-btn"
          size="small"
          round
          block
          :loading="posterLoading"
          @click="handleSavePoster"
        >
          保存海报
        </van-button>
        <van-button
          class="copy-recommend-btn"
          size="small"
          round
          block
          @click="handleCopyRecommend"
        >
          复制推荐语
        </van-button>
      </div>
    </van-popup>

    <!-- 海报预览弹窗 -->
    <van-popup
      v-model:show="posterVisible"
      position="center"
      round
      :style="{ width: '300px' }"
    >
      <div class="poster-container">
        <div class="poster-header">
          <span class="poster-title">推广海报</span>
          <van-icon
            name="cross"
            @click="posterVisible = false"
          />
        </div>
        <img
          v-if="posterImage"
          :src="posterImage"
          alt="推广海报"
          class="poster-image"
        >
        <div class="poster-tip">
          长按图片保存到相册
        </div>
      </div>
    </van-popup>

    <!-- 用户信息填写弹窗 -->
    <van-popup
      v-model:show="infoFormVisible"
      position="bottom"
      round
      :close-on-click-overlay="!submitting"
      :style="infoFormPopupStyle"
    >
      <div class="info-form-container">
        <div class="info-form-header">
          <span class="info-form-title">请填写您的信息</span>
          <van-icon
            name="cross"
            @click="closeInfoForm"
          />
        </div>
        <van-form
          class="info-form-main"
          @submit="submitInfoForm"
        >
          <!-- 表单内容独立滚动，底部提交按钮始终留在可视区域内 -->
          <div class="info-form-scroll">
            <!-- 已选产品选项：静态展示选项组与选项值，帮助用户核对，不参与交互 -->
            <div
              v-if="chosenOption"
              class="info-form-option"
            >
              <span class="info-form-option__group">产品选项</span>
              <span class="info-form-option__value">{{ chosenOption.label }}</span>
            </div>
            <van-cell-group inset>
              <van-field
                v-model="infoForm.name"
                name="name"
                label="姓名"
                placeholder="请输入姓名"
                :rules="[{ required: true, message: '请填写姓名' }]"
              />
              <van-field
                v-model="infoForm.phone"
                name="phone"
                label="手机号"
                type="tel"
                placeholder="请输入手机号"
                :rules="[
                  { required: true, message: '请填写手机号' },
                  { pattern: PHONE_PATTERN, message: '请输入正确的手机号' }
                ]"
              />
            </van-cell-group>
            <!-- 最近使用的被推广人：点选回填，12 小时未再使用自动过期 -->
            <div
              v-if="recentContacts.length"
              class="recent-contacts"
            >
              <div class="recent-contacts-head">
                <span class="recent-contacts-title">最近使用（12 小时内）</span>
                <button
                  type="button"
                  class="recent-contacts-clear"
                  @click="handleClearRecentContacts"
                >
                  清空
                </button>
              </div>
              <div class="recent-contacts-list">
                <div
                  v-for="contact in recentContacts"
                  :key="`${contact.name}|${contact.phone}`"
                  class="recent-contact"
                  role="button"
                  tabindex="0"
                  @click="handleSelectRecentContact(contact)"
                  @keydown.enter.prevent="handleSelectRecentContact(contact)"
                >
                  <span class="recent-contact-name">{{ contact.name }}</span>
                  <span class="recent-contact-phone">{{ maskOrderContactPhone(contact.phone) }}</span>
                  <button
                    type="button"
                    class="recent-contact-remove"
                    aria-label="删除该记录"
                    @click.stop="handleRemoveRecentContact(contact)"
                  >
                    ×
                  </button>
                </div>
              </div>
            </div>
          </div>
          <div class="info-form-footer">
            <!-- 提交失败在弹窗内提示，并保留已填内容，便于直接重试 -->
            <div
              v-if="submitError"
              class="info-form-error"
            >
              {{ submitError }}
            </div>
            <van-button
              type="primary"
              native-type="submit"
              block
              :loading="submitting"
              :disabled="submitting"
            >
              {{ submitting ? '提交中...' : '确认提交并做单' }}
            </van-button>
          </div>
        </van-form>
      </div>
    </van-popup>

    <!-- 做单成功后的开户小程序码：解不出网址，改为展示原图让用户长按识别 -->
    <van-popup
      v-model:show="scanImageVisible"
      position="center"
      round
      :style="{ width: '300px' }"
    >
      <div class="scan-image-container">
        <div class="scan-image-header">
          <span class="scan-image-title">做单成功</span>
          <van-icon
            name="cross"
            @click="scanImageVisible = false"
          />
        </div>
        <img
          v-if="orderScanImage"
          :src="orderScanImage"
          alt="开户小程序码"
          class="scan-image"
        >
        <div class="scan-image-tip">
          {{ ORDER_SCAN_IMAGE_HINT }}
        </div>
      </div>
    </van-popup>
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { computed, reactive, ref, onMounted, onBeforeUnmount, watch, type CSSProperties } from 'vue'
import type { ProductOption } from '@promo/shared/types'
import { useRouter, useRoute } from 'vue-router'
import { showToast, showDialog, showImagePreview } from 'vant'
import { post } from '@promo/shared/utils/request'
import { sanitizeHtml } from '@promo/shared/components/rich-editor/sanitizeHtml'
import { getErrorMessage, ErrorCode } from '@promo/shared/utils/errors'
import { PHONE_PATTERN } from '@promo/shared/utils/constants'
import {
  beginShareVisit,
  buildOrderIdempotencySignature,
  buildOrderPayload,
  endShareVisit,
  jumpToUrl,
  normalizeJumpUrl,
  ORDER_SCAN_IMAGE_HINT,
  PRODUCT_REDIRECT_PENDING_MESSAGE,
  PRODUCT_UNAVAILABLE_MESSAGE,
  resolveOrderIdempotencyKey,
  resolveSharerId,
  rotateOrderIdempotencyKey,
} from '../composables/useProductOrder'
import { useProductDetail } from '../composables/useProductDetail'
import { usePriceVisibility } from '../composables/usePriceVisibility'
import ProductDetailSkeleton from '../components/ProductDetailSkeleton.vue'
import {
  clearOrderContacts,
  loadOrderContacts,
  maskOrderContactPhone,
  rememberOrderContact,
  removeOrderContact,
  type OrderContact,
} from '../composables/useOrderContacts'

// 路由实例
const router = useRouter()
const route = useRoute()

/**
 * 组件入参
 *
 * 产品大厅的「翻卡」把本组件当作卡片背面复用：此时路由仍是 /home，
 * 产品 id 由大厅传入；返回按钮改为通知大厅翻回正面，而不是路由后退。
 */
interface ProductDetailProps {
  /** 产品 id：翻卡背面由大厅传入，缺省读路由参数 */
  productId?: string
  /** 翻卡背面模式：保留同一份详情实现，只切换「产品来源」与「返回方式」 */
  embedded?: boolean
}

const props = withDefaults(defineProps<ProductDetailProps>(), {
  productId: '',
  embedded: false
})

const emit = defineEmits<{ (e: 'close'): void }>()

// 后端返回的产品 id 与当前请求 id 的取值口径一致：翻卡背面优先用入参
const resolveProductId = (): string => props.productId || String(route.params.id || '')

// 分享归因跟随本次产品页访问：同一次访问内连续做单保持归因，
// 离开页面、切换产品或从非分享入口进入时失效
const syncShareVisit = () => beginShareVisit(route, resolveProductId())
syncShareVisit()
watch(() => route.params.id, syncShareVisit)
watch(
  () => route.query.sharerId,
  (sharerId) => {
    // 下单成功后我们会移除 URL 参数，此时保持内存中的本次访问归因
    if (typeof sharerId === 'string' && sharerId) syncShareVisit()
  }
)
onBeforeUnmount(endShareVisit)

// 产品详情（加载/选项选择/分享）
const {
  product,
  selectedOption,
  isShareMode,
  priceMasked,
  shareVisible,
  shareQrCode,
  getUserId,
  fetchProductDetail,
  initDetail,
  buildShareUrl,
  handleShare,
  inCart,
  favoritePending,
  favoriteAvailable,
  toggleFavorite,
  detailLoaded,
  detailFailed,
} = useProductDetail(route, { resolveProductId })

/**
 * 翻卡背面的加载占位：首屏详情未返回（或返回失败）时展示，
 * 独立详情页保持原有表现，不受影响
 */
const embeddedFailed = computed(() => props.embedded && detailLoaded.value && detailFailed.value)
const embeddedPlaceholder = computed(
  () => props.embedded && (!detailLoaded.value || embeddedFailed.value)
)

// 失败态重试：请求中禁止重复点击，成功后占位自动消失
const retrying = ref(false)
const retryDetail = async (): Promise<void> => {
  if (retrying.value) return
  retrying.value = true
  try {
    await fetchProductDetail()
  } finally {
    retrying.value = false
  }
}

/**
 * 返回：翻卡背面交给大厅翻回正面（大厅负责消费掉本次翻卡的历史记录）；
 * 独立详情页沿用路由后退
 */
const handleBack = (): void => {
  if (props.embedded) {
    emit('close')
    return
  }
  router.back()
}


// 复制推荐语：优先 Clipboard API，不可用或非安全上下文时回退 execCommand
const writeClipboard = async (text: string): Promise<boolean> => {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 权限被拒等情况下继续走降级方案
    }
  }

  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.top = '-9999px'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  textarea.setSelectionRange(0, textarea.value.length)
  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  }
  document.body.removeChild(textarea)
  return copied
}

const handleCopyRecommend = async () => {
  // 复用分享弹窗同一份 URL（含 sharerId 归因），不额外拼接参数
  const text = `「${product.title}」点开直接下单👉\n${buildShareUrl()}`
  const copied = await writeClipboard(text)
  showToast(copied ? '推荐语已复制，发给朋友就能下单' : '复制失败，请长按选择文字')
}

// 价格可见性按账号存服务端，详情页与大厅/收藏共用同一份状态；访客脱敏优先，两者不叠加成两套占位
const { priceHidden, load: loadPriceVisibility } = usePriceVisibility()
const priceHiddenByUser = computed(() => priceHidden.value && !priceMasked.value)

// 服务端已净化，渲染前再做一次客户端兜底，避免服务端净化回归后直接形成存储型 XSS
const safeDescription = computed(() => sanitizeHtml(product.description || ''))

// 描述图片：容器内自适应展示，点击后全屏预览（多图左右切换）
const descContentRef = ref<HTMLDivElement>()
const handleDescContentClick = (event: MouseEvent) => {
  const target = event.target as HTMLElement | null
  if (!target || target.tagName !== 'IMG') return

  const images = Array.from(descContentRef.value?.querySelectorAll('img') || [])
  const srcList = images
    .map((image) => (image as HTMLImageElement).src)
    .filter((src) => !!src)
  if (!srcList.length) return

  showImagePreview({
    images: srcList,
    startPosition: Math.max(0, images.indexOf(target as HTMLImageElement)),
    closeable: true
  })
}

// 信息填写弹窗（做单流程）
const infoFormVisible = ref(false)
// 做单成功后的开户小程序码浮层：小程序码解不出网址，只能让用户长按识别
const scanImageVisible = ref(false)
const orderScanImage = ref('')
// iOS 键盘弹起时布局视口不变、只有 visualViewport 缩小：
// 把底部弹窗抬到键盘上方，并把可用高度限制在可视视口内，
// 让表单内容内部滚动，保证底部提交按钮始终可见、可直接点击。
const KEYBOARD_MIN_INSET = 120
const keyboardInset = ref(0)
const visualViewportHeight = ref(0)

const syncKeyboardInset = () => {
  const viewport = window.visualViewport
  if (!viewport) return
  // 键盘遮挡 = 布局视口底部 - 可视视口底部；小于阈值视为浏览器工具栏收起等噪声
  const obscured = window.innerHeight - viewport.height - viewport.offsetTop
  keyboardInset.value = obscured > KEYBOARD_MIN_INSET ? Math.round(obscured) : 0
  visualViewportHeight.value = Math.round(viewport.height)
}

const infoFormPopupStyle = computed<CSSProperties>(() => {
  const style: CSSProperties = { height: 'auto' }
  if (keyboardInset.value > 0) {
    style.bottom = `${keyboardInset.value}px`
  }
  if (visualViewportHeight.value > 0) {
    // 预留 8px 间隙，避免弹窗顶到可视区域最上方
    style['--info-form-max-height'] = `${Math.max(0, visualViewportHeight.value - 8)}px`
  }
  return style
})

const bindKeyboardInset = () => {
  syncKeyboardInset()
  window.visualViewport?.addEventListener('resize', syncKeyboardInset)
  window.visualViewport?.addEventListener('scroll', syncKeyboardInset)
}

const unbindKeyboardInset = () => {
  window.visualViewport?.removeEventListener('resize', syncKeyboardInset)
  window.visualViewport?.removeEventListener('scroll', syncKeyboardInset)
}

onMounted(bindKeyboardInset)
onBeforeUnmount(unbindKeyboardInset)

// 当前选中的选项：弹窗内静态展示「选项组 + 选项值」，帮助用户核对，避免选错
const chosenOption = computed(() => {
  if (selectedOption.value < 0) return null
  return product.options[selectedOption.value] || null
})

/** 剩余额度为 0 视为已限量；未返回 remaining 的旧数据按可做单处理 */
const isOptionExhausted = (opt: ProductOption): boolean => opt.remaining === 0
const allOptionsExhausted = computed(
  () => product.options.length > 0 && product.options.every(isOptionExhausted)
)
const selectOption = (idx: number) => {
  const option = product.options[idx]
  if (!option) return
  if (isOptionExhausted(option)) {
    showToast('该选项已限量')
    return
  }
  selectedOption.value = idx
}
// O2：做单请求进行中禁用提交，避免双击产生重复订单
const submitting = ref(false)

/**
 * 整页跳转后的兜底提示。
 *
 * 浏览器/微信一旦发起跨域导航，不会把目标页面的加载结果回调给当前页：
 * - 微信风控页、DNS 失败等会由浏览器自己展示错误/警告页，用户能感知；
 * - 若 WebView 或安全策略静默拦截了导航，页面不会离开，也收不到任何事件。
 * 因此同标签页跳转后监听 pagehide；若 5 秒后页面仍可见，视为跳转未发生，
 * 给出统一提示，避免「点了没反应」。
 */
const JUMP_FALLBACK_HINT_MS = 5000
let jumpFallbackTimer: ReturnType<typeof setTimeout> | null = null

const clearJumpFallbackTimer = () => {
  if (jumpFallbackTimer !== null) {
    clearTimeout(jumpFallbackTimer)
    jumpFallbackTimer = null
  }
}

const notifyProductUnavailable = () => {
  showToast({ message: PRODUCT_UNAVAILABLE_MESSAGE, duration: 4000, teleport: 'body' })
}

// 所选选项还没配置「提交后跳转」：经理正在上架产品，做单不成立
const notifyProductRedirectPending = () => {
  showToast({ message: PRODUCT_REDIRECT_PENDING_MESSAGE, duration: 4000, teleport: 'body' })
}

const handlePageLeave = () => {
  clearJumpFallbackTimer()
}

const watchJumpFallback = () => {
  clearJumpFallbackTimer()
  jumpFallbackTimer = setTimeout(() => {
    jumpFallbackTimer = null
    // 页面仍在前台可见：导航没有真正离开，按不可用处理
    if (document.visibilityState === 'visible') {
      notifyProductUnavailable()
    }
  }, JUMP_FALLBACK_HINT_MS)
}

onMounted(() => {
  window.addEventListener('pagehide', handlePageLeave)
  window.addEventListener('beforeunload', handlePageLeave)
})

onBeforeUnmount(() => {
  clearJumpFallbackTimer()
  window.removeEventListener('pagehide', handlePageLeave)
  window.removeEventListener('beforeunload', handlePageLeave)
})

const infoForm = reactive({
  name: '',
  phone: ''
})
// 弹窗内错误提示：失败时保留输入，用户可直接重试
const submitError = ref('')
// 当前账号最近使用的被推广人（最多 5 条，12 小时内有效）
const recentContacts = ref<OrderContact[]>([])

// 进入详情页不继承上一页的滚动位置：大厅与详情共用同一个滚动容器（TabbarLayout 的 .tabbar-content），
// 保留大厅的滚动距离会让详情页初始状态顶部（返回按钮、价格）被顶出可视区，需手动下拉才恢复。
// 文档本身滚动（独立页）与元素级滚动容器（列表页所在布局）都要清零。
const pageRef = ref<HTMLElement | null>(null)
const resetScrollPosition = (): void => {
  window.scrollTo(0, 0)
  let el: HTMLElement | null = pageRef.value
  while (el) {
    if (el.scrollTop > 0) el.scrollTop = 0
    el = el.parentElement
  }
}

onMounted(async () => {
  // 翻卡背面挂在大厅之上：这里复位滚动会连带把大厅滚回顶部，必须跳过
  if (!props.embedded) resetScrollPosition()
  // 与详情请求并行取偏好：未取到之前价格按隐藏渲染，不阻塞页面
  void loadPriceVisibility()
  await initDetail()
  // 收藏页「直接做单」：详情加载完成后自动打开做单表单
  if (!props.embedded && route.query.order === '1' && !isShareMode.value) {
    handleGoOrder()
  }
})

// 同组件内切换产品（路由 id 变化）时重新加载，避免继续展示/下单上一个产品
watch(
  () => route.params.id,
  (id, oldId) => {
    if (!id || id === oldId) return
    selectedOption.value = -1
    // 上一个产品的扫码浮层不能带到新产品上
    scanImageVisible.value = false
    orderScanImage.value = ''
    initDetail()
  }
)

// 检查是否已登录
const isLoggedIn = () => !!localStorage.getItem('user_token')

// 需要登录的操作（支持访客模式）
const requireLogin = async (action: string): Promise<boolean> => {
  if (isLoggedIn()) {
    return true
  }
  if (isShareMode.value) {
    return true
  }
  try {
    await showDialog({
      title: '提示',
      message: `${action}建议先登录，是否前往登录？`,
      showCancelButton: true,
      confirmButtonText: '去登录',
      cancelButtonText: '访客继续',
    })
    router.push({ name: 'Login', query: { redirect: route.fullPath } })
    return false
  } catch {
    return true
  }
}

// 访客点击被脱敏的价格：复用既有登录引导，不新增「无权限」措辞
const handlePriceLogin = () => {
  void requireLogin('查看价格')
}

/**
 * 收藏 / 取消收藏：收藏归属账号，未登录时先引导登录而不是静默失败；
 * 已登录用户由 useProductDetail 做乐观更新 + 失败回滚。
 * 不用 requireLogin：分享模式下它会把访客直接放行，而收藏必须带登录态。
 */
const handleToggleFavorite = async () => {
  if (!isLoggedIn()) {
    try {
      await showDialog({
        title: '提示',
        message: '登录后才能收藏产品，是否前往登录？',
        showCancelButton: true,
        confirmButtonText: '去登录',
        cancelButtonText: '取消',
      })
      router.push({ name: 'Login', query: { redirect: route.fullPath } })
    } catch {
      // 取消登录：停留在详情页继续浏览
    }
    return
  }
  await toggleFavorite()
}

// 去做单
const handleGoOrder = async () => {
  // 请求进行中不重复打开/重置表单
  if (submitting.value) return
  if (!(await requireLogin('去做单'))) return

  // 如果有单选框组，必须先选择
  if (product.options.length > 0 && selectedOption.value < 0) {
    showToast('请先选择推广选项')
    return
  }

  const chosen = selectedOption.value >= 0 ? product.options[selectedOption.value] : null
  if (chosen && isOptionExhausted(chosen)) {
    showToast('该选项已限量')
    return
  }

  // 已选选项的做单入口：外链跳转，或小程序码图（解不出网址，做单后展示图片）
  const chosenRedirectUrl = (chosen?.redirectUrl || '').replace(/`/g, '').trim()
  const chosenScanImageUrl = (chosen?.scanImageUrl || '').trim()
  if (chosen && !chosenRedirectUrl && !chosenScanImageUrl) {
    // 两种入口都没配置：经理还在上架产品，不打开表单、不落单
    notifyProductRedirectPending()
    return
  }
  if (chosenRedirectUrl && !normalizeJumpUrl(chosenRedirectUrl) && !chosenScanImageUrl) {
    notifyProductUnavailable()
    return
  }

  // 库存校验由后端保证：-1/NULL 为不限量，0 为售罄，>0 为剩余数量。
  // 前端只展示状态，不在本地误拦（最终以服务端扣减结果为准）

  // 保留上次失败时填写的内容，避免用户重填；成功后才会清空
  submitError.value = ''
  // 每次打开都重新读取：过期项会被过滤，退出登录/换账号后自动读不到
  recentContacts.value = loadOrderContacts()
  infoFormVisible.value = true
}

// 点选最近使用的被推广人：已有手动输入且内容不同时先确认，避免静默覆盖
const handleSelectRecentContact = async (contact: OrderContact) => {
  const nameConflict = !!infoForm.name.trim() && infoForm.name.trim() !== contact.name
  const phoneConflict = !!infoForm.phone.trim() && infoForm.phone.trim() !== contact.phone
  if (nameConflict || phoneConflict) {
    try {
      await showDialog({
        title: '提示',
        message: '选择后将覆盖当前已填写的内容，是否继续？',
        showCancelButton: true,
        confirmButtonText: '覆盖',
        cancelButtonText: '取消',
      })
    } catch {
      return
    }
  }
  infoForm.name = contact.name
  infoForm.phone = contact.phone
  submitError.value = ''
}

// 删除单条最近使用记录
const handleRemoveRecentContact = (contact: OrderContact) => {
  removeOrderContact(contact)
  recentContacts.value = loadOrderContacts()
}

// 清空当前账号的最近使用记录
const handleClearRecentContacts = () => {
  clearOrderContacts()
  recentContacts.value = []
}

// 关闭信息弹窗（提交中禁止关闭，避免请求与界面状态脱节）
const closeInfoForm = () => {
  if (submitting.value) return
  infoFormVisible.value = false
}

// 提交信息表单
const submitInfoForm = () => {
  if (submitting.value) return
  submitGoOrder(infoForm.name, infoForm.phone)
}

// 执行做单
interface OrderSubmitData {
  priceUnverified?: boolean
  priceNotice?: { code?: number; message?: string; currentPrice?: number }
}

// 访客无价格成交后的软提示：不弹窗、不阻断跳转，仅在产品页顶部留一个登录入口
const guestLoginHintVisible = ref(false)
const handleGuestLogin = () => {
  router.push({ name: 'Login', query: { redirect: route.fullPath } })
}

/**
 * 真实价格变动：展示新旧价格供确认，确认后带新价格重试同一单。
 * 返回 true 表示已按价格变动流程处理（含用户取消），外层不再展示普通错误。
 */
const confirmPriceChangeAndRetry = async (
  error: unknown,
  userName: string,
  userPhone: string
): Promise<boolean> => {
  const err = error as {
    code?: number
    data?: { currentPrice?: unknown; submittedPrice?: unknown }
  }
  if (err?.code !== ErrorCode.PRICE_CHANGED) return false

  const currentPrice = Number(err.data?.currentPrice)
  if (!Number.isFinite(currentPrice)) return false
  const submitted = Number(err.data?.submittedPrice)
  const oldPrice = Number.isFinite(submitted) ? submitted : Number(product.price) || 0
  const fmt = (value: number) => `¥${value.toFixed(2)}`

  try {
    await showDialog({
      title: '价格已变动',
      message: `原价 ${fmt(oldPrice)}，现价 ${fmt(currentPrice)}，是否按新价格提交？`,
      showCancelButton: true,
      confirmButtonText: '按新价提交',
      cancelButtonText: '取消',
    })
  } catch {
    return true
  }

  // 按用户确认的新价格重试，页面展示价同步更新
  product.price = String(currentPrice)
  await submitGoOrder(userName, userPhone, currentPrice)
  return true
}

const submitGoOrder = async (
  userName: string,
  userPhone: string,
  priceOverride?: number
): Promise<void> => {
  // 价格被脱敏时不提交展示价：服务端跳过比价、按标价成交并返回登录提示；
  // 价格变动确认后重试时，使用用户确认的新价格。
  const submittedPrice = priceOverride !== undefined
    ? priceOverride
    : priceMasked.value
      ? undefined
      : Number(product.price) || 0

  const { payload, jumpUrl, hasConfiguredRedirectUrl, scanImageUrl } = buildOrderPayload({
    productId: product.id,
    options: product.options,
    selectedOption: selectedOption.value,
    userName,
    userPhone,
    userId: getUserId(),
    sharerId: resolveSharerId(product.id),
    productPrice: submittedPrice,
  })

  // 与后端归属规则一致：未登录且无分享归因（sharerId）时不允许下单
  if (!isLoggedIn() && !payload.sharerId) {
    showToast('请先登录后再下单')
    router.push({ name: 'Login', query: { redirect: route.fullPath } })
    return
  }

  // 配置了跳转链接但地址非法：不落单，避免生成无法交付的订单
  // （选项只配了小程序码图时没有外链，不需要这条校验）
  if (hasConfiguredRedirectUrl && !jumpUrl && !scanImageUrl) {
    notifyProductUnavailable()
    return
  }

  submitting.value = true
  submitError.value = ''
  const idempotencySignature = buildOrderIdempotencySignature(payload)
  try {
    // 先提交订单，成功后再跳转；幂等键让重试/重提落到同一订单
    const res = await post<OrderSubmitData>('/orders', payload, {
      headers: { 'Idempotency-Key': resolveOrderIdempotencyKey(idempotencySignature) },
    })
    // 成功响应已拿到：立即轮换幂等键，下一次做单生成新键（允许同客户同产品再次购买）
    rotateOrderIdempotencyKey(idempotencySignature)
    logger.debug('[做单] 成功, 响应:', JSON.stringify(res))

    // 提交成功后写入/刷新最近使用记录（12 小时从本次使用时间重新计算）
    rememberOrderContact(userName, userPhone)

    // 成功后关闭弹窗并清空，失败时保持原样以便重试
    infoFormVisible.value = false
    infoForm.name = ''
    infoForm.phone = ''

    // 归因只对本次分享访问有效：移除地址栏参数，刷新后不再复用；
    // 内存中的访问归因保留，同页继续做单仍归到该分享人
    if (route.query.sharerId) {
      const restQuery = { ...route.query }
      delete restQuery.sharerId
      router.replace({ query: restQuery })
    }

    // 复合码 180 秒内同客户重复提交：服务端已合并到原订单，仍按成功处理并照常跳转
    // 订单已落库（新单或合并单）：通知底部「交单」角标刷新（与交单页共用同一份汇总状态）
    window.dispatchEvent(new Event('submission-changed'))

    // 访客价格被脱敏、未携带展示价：订单已按服务端标价成交。
    // 仅展示不打扰的软提示（产品页顶部登录入口 + 一句 toast），不弹窗、不阻断跳转
    const priceUnverified =
      res.data?.priceUnverified ||
      res.data?.priceNotice?.code === ErrorCode.GUEST_PRICE_UNVERIFIED
    if (priceUnverified) {
      guestLoginHintVisible.value = true
    }

    // 订单提交成功后执行跳转；选项只有小程序码时改为展示扫码图
    if (scanImageUrl) {
      logger.debug('[做单] 订单提交成功，展示开户小程序码:', scanImageUrl)
      if (priceUnverified) showToast('想查看订单进度？登录一下')
      // 库存已变化，静默刷新详情，浮层关闭后看到的就是最新状态
      fetchProductDetail()
      orderScanImage.value = scanImageUrl
      scanImageVisible.value = true
    } else if (jumpUrl) {
      logger.debug('[做单] 订单提交成功，准备跳转:', jumpUrl)
      if (priceUnverified) showToast('想查看订单进度？登录一下')
      const jumpResult = jumpToUrl(jumpUrl)
      if (!jumpResult.ok) {
        // 地址非法/降级跳转抛错：订单已落库，但产品页无法打开
        notifyProductUnavailable()
        return
      }
      if (jumpResult.mode === 'same-tab') {
        watchJumpFallback()
      }
    } else if (hasConfiguredRedirectUrl) {
      // 理论上已被提交前校验拦截；保留兜底，避免静默无反馈
      notifyProductUnavailable()
    } else {
      // 没有跳转链接时刷新详情
      fetchProductDetail()
      showToast(priceUnverified ? '做单成功，想查看订单进度？登录一下' : '做单成功')
    }
  } catch (error) {
    logger.error('[做单] 失败:', error)
    // 选项「提交后跳转」未配置（服务端在落库前拦截）：本次未落单，
    // 给出明确提示；同时轮换幂等键，下一次提交重新走后端校验、不复用旧结果
    if ((error as { code?: number })?.code === ErrorCode.PRODUCT_REDIRECT_PENDING) {
      rotateOrderIdempotencyKey(idempotencySignature)
      submitError.value = PRODUCT_REDIRECT_PENDING_MESSAGE
      return
    }
    // 真实价格变动：带新旧价格确认，确认后按新价重试；其余错误在弹窗内原地提示
    if (!(await confirmPriceChangeAndRetry(error, userName, userPhone))) {
      submitError.value = getErrorMessage(error, '做单失败')
    }
  } finally {
    submitting.value = false
  }
}

// ============ 保存海报 ============
const posterVisible = ref(false)
const posterImage = ref('')
const posterLoading = ref(false)

const POSTER_FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'

/**
 * 海报配色：与用户端暖米白主题（方向 A）统一，主题色调整时只改这里。
 * 金额用更深的 #722312，保证微信内缩小显示时价格仍有足够对比度。
 */
const POSTER_COLORS = {
  bgFrom: '#F8F5EF',
  bgMid: '#F5EBD9',
  bgTo: '#EFE0C6',
  stripe: 'rgba(120, 92, 50, 0.05)',
  label: '#7A6852',
  accent: '#B4863F',
  title: '#241C14',
  price: '#722312',
  card: '#FFFFFF',
  cardLine: 'rgba(180, 134, 63, 0.45)',
  footer: '#756A5B'
}

/**
 * 圆角矩形路径（不依赖较新的 CanvasRenderingContext2D.roundRect）
 */
const traceRoundedRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) => {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

/**
 * 按宽度换行，超出最大行数时截断并补省略号
 */
const wrapPosterText = (
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] => {
  const chars = Array.from(text)
  const lines: string[] = []
  let current = ''
  let index = 0

  while (index < chars.length) {
    if (current && ctx.measureText(current + chars[index]).width > maxWidth) {
      lines.push(current)
      current = ''
      if (lines.length === maxLines - 1) {
        let rest = chars.slice(index).join('')
        while (rest && ctx.measureText(`${rest}…`).width > maxWidth) {
          rest = rest.slice(0, -1)
        }
        lines.push(rest ? `${rest}…` : '…')
        return lines
      }
    } else {
      current += chars[index]
      index += 1
    }
  }
  if (current) {
    lines.push(current)
  }
  return lines
}

/**
 * 用 Canvas 绘制暖米白风格推广海报（750×1100），返回 PNG dataURL
 */
const buildPosterImage = async (): Promise<string> => {
  const W = 750
  const H = 1100
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持海报绘制')

  // 背景渐变与页面主视觉保持一致
  const bg = ctx.createLinearGradient(0, 0, W, H)
  bg.addColorStop(0, POSTER_COLORS.bgFrom)
  bg.addColorStop(0.55, POSTER_COLORS.bgMid)
  bg.addColorStop(1, POSTER_COLORS.bgTo)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  // 斜向细纹
  ctx.strokeStyle = POSTER_COLORS.stripe
  ctx.lineWidth = 2
  for (let x = -160; x < W; x += 14) {
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x + 140, H)
    ctx.stroke()
  }

  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'

  // 顶部标签与短线
  ctx.fillStyle = POSTER_COLORS.label
  ctx.font = `500 24px ${POSTER_FONT}`
  ctx.fillText('好物推荐', 60, 76)
  ctx.fillStyle = POSTER_COLORS.accent
  ctx.fillRect(60, 116, 76, 4)

  // 标题（最多 3 行）
  ctx.fillStyle = POSTER_COLORS.title
  ctx.font = `650 50px ${POSTER_FONT}`
  const titleLines = wrapPosterText(ctx, product.title || '优选产品', W - 120, 3)
  titleLines.forEach((line, idx) => {
    ctx.fillText(line, 60, 164 + idx * 68)
  })

  // 价格：访客脱敏与登录用户主动隐藏时整块不绘制，避免海报出现 ¥0 或占位符
  if (!priceMasked.value && !priceHiddenByUser.value) {
    const priceY = 164 + titleLines.length * 68 + 34
    ctx.fillStyle = POSTER_COLORS.price
    ctx.font = `600 30px ${POSTER_FONT}`
    ctx.fillText('¥', 60, priceY + 14)
    ctx.font = `750 68px ${POSTER_FONT}`
    ctx.fillText(String(product.price || '0'), 92, priceY)
  }

  // 二维码卡片：白底实心，保证扫码留白不被底色吃掉
  const cardY = H - 520
  traceRoundedRect(ctx, (W - 340) / 2, cardY, 340, 340, 24)
  ctx.fillStyle = POSTER_COLORS.card
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = POSTER_COLORS.cardLine
  traceRoundedRect(ctx, (W - 340) / 2, cardY, 340, 340, 24)
  ctx.stroke()

  const qrImage = new Image()
  await new Promise<void>((resolve, reject) => {
    qrImage.onload = () => resolve()
    qrImage.onerror = () => reject(new Error('海报二维码加载失败'))
    qrImage.src = shareQrCode.value
  })
  ctx.drawImage(qrImage, (W - 300) / 2, cardY + 20, 300, 300)

  // 底部提示
  ctx.textAlign = 'center'
  ctx.fillStyle = POSTER_COLORS.footer
  ctx.font = `400 24px ${POSTER_FONT}`
  ctx.fillText('微信扫码 · 免注册直接下单', W / 2, H - 128)

  return canvas.toDataURL('image/png')
}

/**
 * 生成并预览海报（由分享弹窗进入，海报弹窗支持长按保存）
 */
const handleSavePoster = async () => {
  if (!shareQrCode.value) {
    showToast('二维码生成中，请稍候')
    return
  }
  if (posterLoading.value) return
  posterLoading.value = true
  try {
    posterImage.value = await buildPosterImage()
    shareVisible.value = false
    posterVisible.value = true
  } catch (error) {
    logger.error('[海报] 生成失败:', error)
    showToast('海报生成失败，请稍后重试')
  } finally {
    posterLoading.value = false
  }
}
</script>

<style scoped lang="scss" src="./ProductDetailView.scss"></style>
