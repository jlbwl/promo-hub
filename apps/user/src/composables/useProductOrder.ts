/**
 * 产品详情做单流程：payload 组装、分享归因、跳转链接处理
 * 纯逻辑与 DOM 跳转策略独立于视图，便于复用与测试
 */
import { logger } from '@promo/shared/utils/logger'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { ProductOption } from '@promo/shared/types'

/**
 * 做单请求 payload
 */
export interface OrderPayload {
  productId: string
  userId: string
  userName?: string
  userPhone?: string
  sharerId?: string
  optionLabel?: string
  redirectUrl?: string
  /** 页面展示价：仅供服务端做一致性比对，不参与金额计算 */
  productPrice?: number
}

/**
 * 本次分享访问的归因记录：只存在于内存，绑定的产品页关闭/切换即失效
 */
interface ShareVisit {
  productId: string
  sharerId: string
}

let currentShareVisit: ShareVisit | null = null

/**
 * 建立本次分享访问：URL 无 sharerId 时视为非分享入口，直接清空归因
 */
export const beginShareVisit = (
  route: Pick<RouteLocationNormalizedLoaded, 'query'>,
  productId: string
): void => {
  const fromQuery = typeof route.query.sharerId === 'string' ? route.query.sharerId : ''
  currentShareVisit = fromQuery ? { productId, sharerId: fromQuery } : null
}

/**
 * 结束本次分享访问：离开产品详情页时调用
 */
export const endShareVisit = (): void => {
  currentShareVisit = null
}

/**
 * 解析本次分享访问的归因：仅同一产品有效。
 * 归因不随下单消费，保证同一次分享访问内连续做单仍归属同一分享人
 */
export const resolveSharerId = (productId: string): string => {
  if (!currentShareVisit || currentShareVisit.productId !== productId) return ''
  return currentShareVisit.sharerId
}

/**
 * 产品关联链接不可用时的统一提示：
 * 涵盖地址非法、浏览器/微信风控拦截、目标站点不可达等无法正常跳转的场景。
 */
export const PRODUCT_UNAVAILABLE_MESSAGE = '该产品暂时不可用，请重试或者联系群管理核实原因'

/**
 * 所选选项的「提交后跳转」为空时的统一提示：
 * 说明经理还在上架产品，做单缺少任务链接，此时不产生有效做单。
 */
export const PRODUCT_REDIRECT_PENDING_MESSAGE = '产品经理正在上架产品，请稍后再试'

/**
 * 做单成功后展示开户小程序码时的提示：
 * 小程序码是图片而非网址，只能由用户在微信里长按识别，因此文案必须点明手势。
 */
export const ORDER_SCAN_IMAGE_HINT = '长按识别下方小程序码，进入开户页'

/**
 * 跳转结果。
 * 注意：跨域整页导航一旦发起，浏览器不会把目标页面的结果回调给当前页，
 * 因此这里只能反映「发起跳转前」就能确定的失败；同标签页是否真正离开
 * 由调用方结合 pagehide + 延时兜底判断。
 */
export type JumpResult =
  | { ok: true; mode: 'same-tab' | 'popup' }
  | { ok: false; reason: 'invalid-url' | 'blocked' | 'exception' }

const HTTP_URL_PREFIX = /^https?:\/\//i
const NON_HTTP_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i
const DANGEROUS_SCHEME = /^(javascript|data|vbscript|file|blob):/i
// host:port 形式（如 example.com:8080/path）允许补 https 前缀；其余 scheme 一律拒绝
const HOST_PORT = /^[^/?#]+:\d+(?:[/?#]|$)/

/**
 * 规整并校验外部跳转链接：
 * - 去掉反引号、零宽字符与首尾空白（后台粘贴常见）
 * - 无协议时补 https://
 * - 只允许 http(s)，非法地址返回空串
 */
export const normalizeJumpUrl = (raw?: string | null): string => {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .replace(/`/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
  if (!cleaned) return ''

  const hasHttpScheme = HTTP_URL_PREFIX.test(cleaned)
  if (!hasHttpScheme) {
    if (DANGEROUS_SCHEME.test(cleaned)) return ''
    // 显式的非 http(s) 协议（ftp://、weixin:// 等）不允许被误当成域名
    if (NON_HTTP_SCHEME.test(cleaned)) return ''
    // 无 // 的 scheme（javascript:alert(1) 等）同样拒绝；host:port 形式放行
    if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned) && !HOST_PORT.test(cleaned)) return ''
  }

  const candidate = hasHttpScheme ? cleaned : `https://${cleaned}`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    if (!parsed.hostname) return ''
  } catch {
    return ''
  }
  return candidate
}

/**
 * 组装做单 payload 并计算选中的跳转链接
 */
export const buildOrderPayload = (input: {
  productId: string
  options: ProductOption[]
  selectedOption: number
  userName: string
  userPhone: string
  userId: string
  sharerId?: string
  productPrice?: number
}): {
  payload: OrderPayload
  jumpUrl: string
  hasConfiguredRedirectUrl: boolean
  /** 做单提交后要展示的小程序码图（没有则为空串） */
  scanImageUrl: string
} => {
  const { productId, options, selectedOption, userName, userPhone, userId, sharerId, productPrice } = input
  const chosenOption = options.length > 0 ? options[selectedOption] : null

  logger.debug('[做单] 选中的选项:', JSON.stringify(chosenOption))

  const payload: OrderPayload = { productId, userId, userName, userPhone }
  // 展示价随请求带上，由服务端比对；金额仍以服务端标价为准
  if (typeof productPrice === 'number') {
    payload.productPrice = productPrice
  }
  if (sharerId) {
    payload.sharerId = sharerId
  }

  // 获取跳转链接
  let jumpUrl = ''
  let hasConfiguredRedirectUrl = false
  // 小程序码（解不出网址）：做单成功后展示图片，由用户长按识别，不参与跳转
  let scanImageUrl = ''
  if (chosenOption) {
    payload.optionLabel = chosenOption.label
    // 清理 redirectUrl 中的反引号和首尾空格/换行
    const redirectUrl = (chosenOption.redirectUrl || '').replace(/`/g, '').trim()
    payload.redirectUrl = redirectUrl
    hasConfiguredRedirectUrl = redirectUrl.length > 0
    scanImageUrl = (chosenOption.scanImageUrl || '').trim()
    logger.debug('[做单] 原始redirectUrl:', chosenOption.redirectUrl)
    logger.debug('[做单] 清理后redirectUrl:', payload.redirectUrl)
    logger.debug('[做单] 扫码图:', scanImageUrl)

    jumpUrl = normalizeJumpUrl(redirectUrl)
    logger.debug('[做单] 跳转链接:', jumpUrl)
  }

  logger.debug('[做单] 开始提交, payload:', JSON.stringify(payload))
  return { payload, jumpUrl, hasConfiguredRedirectUrl, scanImageUrl }
}

/**
 * 做单幂等键（前端侧）
 *
 * - 同一「做单意图签名」在有效期内复用同一个键：覆盖超时重试、弱网重复点击
 * - 拿到成功响应后立即调用 rotateOrderIdempotencyKey 轮换：下一次提交生成新键，
 *   保证同客户同产品的第二次真实独立购买照常生成第二单
 * - 未拿到成功结果（超时/断网）时不轮换，重试仍命中同一订单
 * - 窗口与服务端幂等 TTL 对齐；服务端记录只用于重试保护，不影响新键产生新单
 */
const ORDER_IDEMPOTENCY_TTL_MS = 10 * 60 * 1000
const ORDER_IDEMPOTENCY_STORAGE_PREFIX = 'order_idem:'

/**
 * 做单意图签名：同签名视为同一次提交尝试。
 * 包含客户姓名/手机号：超时后改成另一位客户重试时必须换键，
 * 否则服务端会回放上一位客户的幂等结果，导致新客户实际未落单。
 * 同名同手机号的重复提交由服务端 180 秒同客户合并兜底，不会凭空多单。
 */
export const buildOrderIdempotencySignature = (payload: OrderPayload): string =>
  [
    payload.productId,
    payload.optionLabel || '',
    payload.userId || '',
    payload.sharerId || '',
    (payload.userName || '').trim(),
    (payload.userPhone || '').replace(/[\s-]/g, ''),
  ].join('|')

const idempotencyStorageKey = (signature: string): string =>
  `${ORDER_IDEMPOTENCY_STORAGE_PREFIX}${signature}`

/**
 * 取当前做单意图的幂等键：有效期内复用，过期或不存在则生成新键。
 * sessionStorage 不可用（隐私模式等）时退化为本次提交专用键。
 */
export const resolveOrderIdempotencyKey = (signature: string): string => {
  const storageKey = idempotencyStorageKey(signature)
  try {
    const cached = sessionStorage.getItem(storageKey)
    if (cached) {
      const parsed = JSON.parse(cached) as { key?: string; expiresAt?: number }
      if (parsed.key && typeof parsed.expiresAt === 'number' && parsed.expiresAt > Date.now()) {
        return parsed.key
      }
    }
  } catch {
    // 读取/解析失败时按缺失处理
  }

  const key =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  try {
    sessionStorage.setItem(
      storageKey,
      JSON.stringify({ key, expiresAt: Date.now() + ORDER_IDEMPOTENCY_TTL_MS })
    )
  } catch {
    // 写入失败不影响本次提交
  }
  return key
}

/**
 * 做单成功（拿到成功响应）后轮换：丢弃该签名对应的键，下一次提交生成新键。
 * 审核层允许同客户同产品重复购买，因此成功一次后不能继续复用旧键。
 * 注意：服务端幂等记录是进程内内存（单实例 fork），改 cluster/多实例前必须换成 Redis SET NX。
 */
export const rotateOrderIdempotencyKey = (signature: string): void => {
  try {
    sessionStorage.removeItem(idempotencyStorageKey(signature))
  } catch {
    // sessionStorage 不可用时无副作用
  }
}

/**
 * 提交成功后的跳转策略：微信内直接跳，其余优先新窗口、被拦截则降级当前页。
 *
 * 返回值只表示「是否成功发起跳转」：
 * - invalid-url：地址非法/协议不允许，可直接提示产品不可用；
 * - popup：新窗口已打开，原页面保留；
 * - same-tab：已发起整页跳转，但浏览器不会回调结果，需调用方用
 *   pagehide + 延时兜底判断是否被静默拦截（微信风控页/WebView 禁止外跳）。
 */
export const jumpToUrl = (url: string): JumpResult => {
  const target = normalizeJumpUrl(url)
  if (!target) {
    logger.warn('[做单] 跳转链接无效:', url)
    return { ok: false, reason: 'invalid-url' }
  }

  try {
    if (navigator.userAgent.includes('MicroMessenger')) {
      logger.debug('[做单] 微信环境检测')
      window.location.href = target
      return { ok: true, mode: 'same-tab' }
    }

    // window.open 成功时返回的窗口对象 closed === false；
    // 被拦截时返回 null 或一个已关闭（closed === true）的对象
    const newWindow = window.open(target, '_blank')
    // 切断 window.opener，避免第三方落地页通过 opener 反向操作本页
    if (newWindow) newWindow.opener = null
    if (!newWindow || newWindow.closed) {
      logger.debug('[做单] window.open 被拦截，降级为当前页跳转')
      window.location.href = target
      return { ok: true, mode: 'same-tab' }
    }
    return { ok: true, mode: 'popup' }
  } catch (err) {
    logger.error('[做单] 跳转失败:', err)
    try {
      window.location.href = target
      return { ok: true, mode: 'same-tab' }
    } catch (fallbackErr) {
      logger.error('[做单] 降级跳转失败:', fallbackErr)
      return { ok: false, reason: 'exception' }
    }
  }
}
