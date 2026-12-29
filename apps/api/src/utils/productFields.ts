import { normalizeStockInput } from './stock.js'
import { parsePrepayRatio } from './commissionSnapshot.js'

/**
 * 商品写接口的入参校验与归一化（控制器与服务层共用）。
 *
 * 历史缺陷：校验读的是 `productPrice`，而实际落库字段是 `price`，
 * 导致价格上下限/小数位/负数校验全部失效。这里统一以 `price` 为准，
 * 仅在旧客户端只传 `productPrice` 时兼容读取。
 */

export const PRODUCT_PRICE_MIN = 0
export const PRODUCT_PRICE_MAX = 10000
export const PRODUCT_STOCK_MIN = -1
export const PRODUCT_STOCK_MAX = 1000000

/** 经理可写状态：不能把商品置为管理员下架态 */
export const MANAGER_WRITABLE_STATUSES = ['draft', 'published', 'offline'] as const

/** 全部合法状态（admin_offline 仅管理员可写） */
export const PRODUCT_STATUSES = ['draft', 'published', 'offline', 'admin_offline'] as const

export function isValidProductStatus(status: unknown): boolean {
  return typeof status === 'string' && (PRODUCT_STATUSES as readonly string[]).includes(status.trim().toLowerCase())
}

/**
 * 校验价格与库存，返回错误文案；合法返回 null。
 */
export function validateProductFields(body: Record<string, unknown>): string | null {
  const rawPrice = body.price ?? body.productPrice
  if (rawPrice !== undefined && rawPrice !== null && rawPrice !== '') {
    const price = Number(rawPrice)
    if (!Number.isFinite(price) || price < PRODUCT_PRICE_MIN || price > PRODUCT_PRICE_MAX) {
      return `产品价格需在 ${PRODUCT_PRICE_MIN}-${PRODUCT_PRICE_MAX} 之间`
    }
    if (Math.abs(price * 100 - Math.round(price * 100)) > 1e-6) {
      return '产品价格最多保留两位小数'
    }
  }

  // 渠道价：与价格同区间、同精度；放单价由服务层按「渠道价 − 差价」推导，不在此处校验
  const rawChannelPrice = body.channelPrice
  if (rawChannelPrice !== undefined && rawChannelPrice !== null && rawChannelPrice !== '') {
    const channelPrice = Number(rawChannelPrice)
    if (!Number.isFinite(channelPrice) || channelPrice < PRODUCT_PRICE_MIN || channelPrice > PRODUCT_PRICE_MAX) {
      return `渠道价需在 ${PRODUCT_PRICE_MIN}-${PRODUCT_PRICE_MAX} 之间`
    }
    if (Math.abs(channelPrice * 100 - Math.round(channelPrice * 100)) > 1e-6) {
      return '渠道价最多保留两位小数'
    }
  }

  const rawStock = body.stock
  if (rawStock !== undefined && rawStock !== null && rawStock !== '') {
    const stock = Number(rawStock)
    if (
      !Number.isInteger(stock) ||
      stock < PRODUCT_STOCK_MIN ||
      stock > PRODUCT_STOCK_MAX
    ) {
      return `库存必须为 ${PRODUCT_STOCK_MIN}-${PRODUCT_STOCK_MAX} 的整数（-1 表示不限量）`
    }
  }

  if (body.status !== undefined && body.status !== null && body.status !== '' && !isValidProductStatus(body.status)) {
    return '商品状态不合法'
  }

  // 预付比例：格式上按 0-100、最多两位小数解析；空值表示未配置（不预付）。
  // 注意：新产品/显式修改在 ProductService 层另有 85% 上限（PREPAY_RATIO_CAP=85），存量 >85 仅允许保持或下调。
  if (Object.prototype.hasOwnProperty.call(body, 'prepayRatio')) {
    const parsed = parsePrepayRatio(body.prepayRatio)
    if (!parsed.ok) return parsed.message
  }

  return null
}

/**
 * 归一化：价格统一写 `price`（数字），库存空值统一为 -1（不限量）。
 * 不修改入参对象，返回浅拷贝。
 */
export function normalizeProductFields(body: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...body }

  const rawPrice = body.price ?? body.productPrice
  if (rawPrice !== undefined && rawPrice !== null && rawPrice !== '') {
    normalized.price = Number(rawPrice)
  }

  // 渠道价：存在即归一化为数字；空值不下发该字段，避免把「未填写」写成 NULL 覆盖已有渠道价
  if (body.channelPrice !== undefined && body.channelPrice !== null && body.channelPrice !== '') {
    normalized.channelPrice = Number(body.channelPrice)
  } else {
    delete normalized.channelPrice
  }

  if (Object.prototype.hasOwnProperty.call(body, 'stock')) {
    const stock = normalizeStockInput(body.stock)
    if (stock !== null) normalized.stock = stock
  }

  // 仅在调用方显式传了字段时归一化，避免未传字段被写成 null（0 必须保留）
  if (Object.prototype.hasOwnProperty.call(body, 'prepayRatio')) {
    const parsed = parsePrepayRatio(body.prepayRatio)
    if (parsed.ok) normalized.prepayRatio = parsed.value
  }

  return normalized
}
