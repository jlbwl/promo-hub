/**
 * 同做单链接冲突校验（二手单治理）
 *
 * 业务口径（与产品经理确认）：
 * - 比较范围：全平台（跨渠道经理）所有「已上架(published)」产品的 options[].redirectUrl，
 *   草稿 / 已下架 / 管理员下架的产品不占用链接；同一产品自身不算冲突；
 * - 链接归一化：忽略空白、大小写、协议、末尾斜杠等差异（复用 AI 工作台的 normalizeLinkKey）；
 * - 新上架价低于同链接已上架产品：阻止上架，提示里列出全部冲突产品；
 * - 新上架价高于同链接已上架产品：放行，并把已有的低价产品置为下架（原因是「被更高价产品替代」），
 *   本质是排除二手单，保证用户端展示的是一手单的高价；
 * - 价格相同：同样拦下，提示已存在同一做单链接的产品（不再有同价互相放行的分支）；
 * - 同一链接存在多个已上架产品（历史脏数据）时，以最高价那个作为比价对象：
 *   新价 <= 最高价 → 阻止；只有新价严格高于全部旧价时才放行，并把低于新价的旧产品一并下架。
 *
 * 所有能进入「已上架」的入口（经理端新建/编辑保存、管理后台上架审核通过、AI 工作台重新上架）
 * 都必须经过本服务，禁止在别处再写一套比较逻辑。
 */
import { AppError, ErrorCode, HttpStatus, getErrorMessage, type ProductOption } from '@promo/shared'
import { insertOperationLog, readManager, readPublishedProductsForLinkCheck, updateProduct } from '../data/index.js'
import { normalizeLinkKey } from '../utils/aiWorkbench/text.js'
import { LockTimeoutError, withRedisLock } from '../utils/redisLock.js'
import { notifyProductReplacedOffline } from './ManagerNotificationService.js'
import { CacheKeys, getCacheService } from './cache/index.js'
import logger from '../utils/logger.js'

/** 金额比较容差：避免浮点误差把「同价」判成「高价/低价」 */
const PRICE_EPSILON = 1e-6

/** 上架锁：只覆盖「校验 + 写入 + 强制下架」，粒度按归一化后的做单链接 */
const PUBLISH_LOCK_PREFIX = 'product:publish:link:'
const PUBLISH_LOCK_TTL_SECONDS = 15
const PUBLISH_LOCK_RETRIES = 20
const PUBLISH_LOCK_RETRY_DELAY_MS = 50

/** 系统自动下架操作在操作日志里的操作人标识 */
const SYSTEM_OPERATOR = { adminId: 'system', adminPhone: '', adminName: '系统' }

/** 一个已上架的同链接产品（battle 对象） */
export interface LinkConflictItem {
  productId: string
  title: string
  managerId: string
  managerName: string
  /** 推广费（元） */
  price: number
  /** 命中的做单链接（原始文本，用于提示与日志） */
  link: string
}

/** 待上架产品的写入门面 */
export interface PublishLinkCheckInput {
  /** 编辑既有产品时传自身 ID，排除自身；新建产品不传 */
  productId?: string
  productTitle: string
  managerId?: string
  /** 上架后的推广费（元） */
  price: number
  options?: ProductOption[]
}

export interface PublishLinkCheckResult {
  /** 需要强制下架的已上架产品（本产品价格严格高于它们，旧产品被替代） */
  replaced: LinkConflictItem[]
}

/** 加锁上架的结果：写入结果 + 面向本次上架人的提示 */
export interface GuardedPublishResult<T> {
  result: T
  /** 已自动下架的低价产品说明；无需提示时为 null */
  notice: string | null
}

function formatPrice(price: number): string {
  return `${(Number(price) || 0).toFixed(2)} 元`
}

function describeProduct(item: LinkConflictItem): string {
  const manager = item.managerName || item.managerId || '未知渠道'
  return `「${item.title}」（渠道经理：${manager}，推广费 ${formatPrice(item.price)}，链接 ${item.link}）`
}

/** 收集待上架产品的做单链接：归一化键 → 原始链接 */
function collectLinkKeys(options?: ProductOption[]): Map<string, string> {
  const links = new Map<string, string>()
  for (const option of options ?? []) {
    const raw = String(option?.redirectUrl ?? '').trim()
    const key = normalizeLinkKey(raw)
    if (!key || links.has(key)) continue
    links.set(key, raw)
  }
  return links
}

export class ProductLinkConflictService {
  /**
   * 按做单链接加锁的上架入口：**所有**能进入「已上架」的写入都应走这里，
   * 而不是自己组合 assertCanPublish + 写入 + forceOfflineReplaced。
   *
   * 锁粒度 = 归一化后的做单链接（多链接产品按字典序依次加锁，避免互等死锁），
   * 因此无关产品不会互相等待；同一链接的并发上架被串行化，后到的一方会在锁内
   * 重新校验并被 409 拦下，不会出现双方都通过。
   *
   * 锁内只做「校验 + 写入 + 强制下架」，不开启长事务、不做耗时外部调用。
   */
  async guardPublish<T>(
    input: PublishLinkCheckInput,
    write: () => Promise<T>
  ): Promise<GuardedPublishResult<T>> {
    const run = async (): Promise<GuardedPublishResult<T>> => {
      // 必须在锁内校验：等锁期间旧产品可能已被别的上架操作下架/改价
      const check = await this.assertCanPublish(input)
      const result = await write()
      await this.forceOfflineReplaced(check.replaced, {
        productTitle: input.productTitle,
        managerId: input.managerId,
        price: input.price,
      })
      return { result, notice: this.buildNotice(check) }
    }

    const keys = Array.from(collectLinkKeys(input.options).keys()).sort()
    if (keys.length === 0) return run()

    try {
      return await this.withLinkLocks(keys, run)
    } catch (error) {
      if (!(error instanceof LockTimeoutError)) throw error
      // 锁等待超时：给出可读提示（409），不是 500
      throw new AppError(
        '该做单链接正在被其他上架操作占用，请稍后重试',
        ErrorCode.PRODUCT_LINK_BUSY,
        HttpStatus.CONFLICT,
        { reason: 'PRODUCT_LINK_BUSY', link: keys.join(',') }
      )
    }
  }

  /** 依次抢占多个链接锁（按调用方排好序），锁内再执行最后的链接 */
  private async withLinkLocks<T>(keys: string[], task: () => Promise<T>): Promise<T> {
    const [head, ...rest] = keys
    if (!head) return task()
    return withRedisLock(
      `${PUBLISH_LOCK_PREFIX}${head}`,
      () => this.withLinkLocks(rest, task),
      {
        ttlSeconds: PUBLISH_LOCK_TTL_SECONDS,
        retries: PUBLISH_LOCK_RETRIES,
        retryDelayMs: PUBLISH_LOCK_RETRY_DELAY_MS,
        failOnTimeout: true,
      }
    )
  }

  /**
   * 上架前置校验：只要同链接已存在「价格不低于本产品」的已上架产品就直接抛 409 阻止上架
   * （同价也算冲突）；只有价格严格高于全部旧价时才放行，并返回需要一并下架的旧产品。
   */
  async assertCanPublish(input: PublishLinkCheckInput): Promise<PublishLinkCheckResult> {
    const links = collectLinkKeys(input.options)
    if (links.size === 0) return { replaced: [] }

    const published = await readPublishedProductsForLinkCheck(input.productId)
    const conflicts: LinkConflictItem[] = []

    for (const row of published) {
      const hit = (row.options ?? [])
        .map((option) => String(option?.redirectUrl ?? '').trim())
        .find((link) => {
          const key = normalizeLinkKey(link)
          return Boolean(key) && links.has(key)
        })
      if (!hit) continue
      conflicts.push({
        productId: row.id,
        title: row.title,
        managerId: row.managerId,
        managerName: row.managerName,
        price: row.price,
        link: hit,
      })
    }

    if (conflicts.length === 0) return { replaced: [] }

    const price = Number(input.price) || 0
    // 只要存在「价格不低于本产品」的同链接已上架产品，就阻止上架（同价不再放行）
    if (conflicts.some((item) => item.price >= price - PRICE_EPSILON)) {
      const highest = conflicts.reduce((max, item) => (item.price > max.price ? item : max), conflicts[0])
      const hasHigher = conflicts.some((item) => item.price > price + PRICE_EPSILON)
      const head = hasHigher
        ? `同一做单链接已存在更高价的一手单产品，疑似二手单，已阻止「${input.productTitle}」上架：`
        : `同一做单链接已存在同价产品，已阻止「${input.productTitle}」重复上架：`
      throw new AppError(
        `${head}${conflicts.map(describeProduct).join('；')}。`
          + `该链接当前已上架最高价为 ${formatPrice(highest.price)}；`
          + `如需上架请将推广费调整为高于 ${formatPrice(highest.price)}，或联系管理员核实该做单链接是否被重复上架。`,
        ErrorCode.PRODUCT_LINK_CONFLICT,
        HttpStatus.CONFLICT,
        {
          reason: 'PRODUCT_LINK_CONFLICT',
          productId: input.productId,
          price,
          conflicts,
        }
      )
    }

    return {
      replaced: conflicts.filter((item) => item.price < price - PRICE_EPSILON),
    }
  }

  /**
   * 强制下架被高价产品替代的旧产品：写入下架原因 + 清理产品缓存 + 给原渠道经理发站内消息 + 写操作日志。
   * 单条失败不阻断其它产品，也不回滚已成功的上架（日志里保留失败明细便于排查）。
   */
  async forceOfflineReplaced(
    replaced: LinkConflictItem[],
    replacement: { productTitle: string; managerId?: string; price: number; link?: string }
  ): Promise<void> {
    if (replaced.length === 0) return
    const replacementManager = await this.resolveManagerName(replacement.managerId)

    for (const item of replaced) {
      const link = item.link || replacement.link || ''
      const reason = [
        `同一做单链接已由更高价产品「${replacement.productTitle}」替代（疑似二手单），系统自动下架`,
        `替代产品推广费 ${formatPrice(replacement.price)}`,
        replacementManager ? `渠道经理：${replacementManager}` : '',
        link ? `做单链接 ${link}` : '',
      ]
        .filter(Boolean)
        .join('；')

      try {
        await updateProduct(item.productId, {
          status: 'offline',
          offlineReason: reason,
          offlineAt: new Date(),
        })
        await this.invalidateProduct(item.productId)
        await insertOperationLog({
          ...SYSTEM_OPERATOR,
          operationType: 'offline',
          targetType: 'product',
          targetId: item.productId,
          targetName: item.title,
          reason,
          detail: JSON.stringify({
            summary: `同链接更高价产品「${replacement.productTitle}」上架，系统下架低价产品「${item.title}」（疑似二手单）`,
            meta: {
              冲突链接: link,
              原推广费: formatPrice(item.price),
              替代产品: replacement.productTitle,
              替代产品推广费: formatPrice(replacement.price),
              替代产品渠道经理: replacementManager || '-',
            },
          }),
        })
      } catch (error) {
        logger.error('[同链接冲突] 强制下架低价产品失败', {
          productId: item.productId,
          error: getErrorMessage(error),
        })
        // 下架没成功就不发「已被下架」的消息，避免误导经理
        continue
      }

      // 站内消息：失败只记日志（notify* 内部已兜底），绝不影响下架/上架结果
      await notifyProductReplacedOffline({
        managerId: item.managerId,
        productTitle: item.title,
        productPrice: item.price,
        link,
        replacementTitle: replacement.productTitle,
        replacementPrice: replacement.price,
        replacementManagerName: replacementManager,
      })
    }
  }

  /**
   * 面向「本次上架人」的提示文案（已自动下架的低价产品说明）；
   * 同价已改为直接拦下，不再有放行提示。无需提示时返回 null。
   */
  buildNotice(result: PublishLinkCheckResult): string | null {
    if (result.replaced.length === 0) return null
    return `同一做单链接已由本次上架的高价产品替代（疑似排除二手单），已自动下架低价产品：${result.replaced
      .map(describeProduct)
      .join('；')}`
  }

  private async invalidateProduct(productId: string): Promise<void> {
    try {
      const cache = getCacheService()
      await cache.delete(CacheKeys.PRODUCT_DETAIL(productId))
      await cache.deletePattern('product:list:*')
    } catch (error) {
      // 缓存失效失败不影响下架结果，列表最迟在 TTL 后自然恢复
      logger.warn('[同链接冲突] 缓存清理失败', { productId, error: getErrorMessage(error) })
    }
  }

  private async resolveManagerName(managerId?: string): Promise<string> {
    if (!managerId) return ''
    try {
      const manager = await readManager(managerId)
      return manager?.name || ''
    } catch (error) {
      logger.warn('[同链接冲突] 读取渠道经理名称失败', { managerId, error: getErrorMessage(error) })
      return ''
    }
  }
}

export const productLinkConflictService = new ProductLinkConflictService()
