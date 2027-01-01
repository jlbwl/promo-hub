/**
 * Redis 缓存服务
 * 提供高性能的缓存功能，支持自动降级到内存缓存
 */
import { createClient, RedisClientType } from 'redis'
import logger from '../../utils/logger.js'
import { env } from '../../config/env.js'

/**
 * Redis 配置接口
 */
export interface RedisConfig {
  host: string
  port: number
  password?: string
  db?: number
}

/**
 * 缓存配置
 */
export interface CacheConfig {
  ttl: number
  prefix: string
}

/**
 * 缓存默认值
 */
const DEFAULT_CACHE_TTL = 300 // 5分钟
const DEFAULT_PREFIX = 'promo:'
/** O5：内存缓存定时清扫间隔（5 分钟） */
const MEMORY_CLEANUP_INTERVAL_MS = 5 * 60 * 1000
/** 健康检查写路径自检用的探针键 TTL（秒级，自愈，不残留脏键） */
const COUNTER_PROBE_TTL_MS = 10_000
/** 计数通道降级后重新尝试 Redis 的间隔：退避期内读写全部走内存，避免一半 Redis 一半内存 */
const COUNTER_REDIS_RETRY_MS = 10_000
/** 计数降级日志节流窗口：同类错误每分钟最多一条，避免刷爆 pm2 日志 */
const COUNTER_DEGRADED_LOG_INTERVAL_MS = 60_000

/**
 * 固定窗口计数脚本（Redis 2.6+ 兼容）。
 *
 * 历史上这里用 `MULTI / INCR / EXPIRE key ttl NX / PTTL`，但 `EXPIRE ... NX`
 * 是 Redis 7.0 才有的语法，线上 6.2 直接回 `ERR wrong number of arguments for
 * 'expire' command`，整条 MULTI 被拒后又静默退回内存，导致所有 Redis 计数限流失效。
 * 改成单条 Lua：INCR 原子自增；键没有 TTL 时（首次自增或历史脏键）补一次 PEXPIRE；
 * 一次往返带回计数与剩余 PTTL。窗口内不续期，保持固定窗口语义不变。
 */
const COUNTER_LUA_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  pttl = redis.call('PTTL', KEYS[1])
end
return {current, pttl}
`

/**
 * 缓存值 JSON 解析：返回 unknown 而不是直接断言成业务类型。
 * 解析失败（脏数据 / 半截写入）按未命中处理，不抛错——缓存不可用不应让请求 500。
 */
function parseCachedJson(raw: string): { hit: boolean; value?: unknown } {
  try {
    return { hit: true, value: JSON.parse(raw) }
  } catch (error) {
    logger.warn('[Cache] 缓存值不是合法 JSON，按未命中处理', { error: (error as Error).message })
    return { hit: false }
  }
}

/** 解析计数脚本返回值 [count, pttlMs]；结构异常返回 null，由调用方按故障降级 */
function parseCounterReply(reply: unknown): { count: number; pttlMs: number } | null {  if (!Array.isArray(reply)) return null
  const count = Number(reply[0])
  if (!Number.isFinite(count) || count <= 0) return null
  const pttlMs = Number(reply[1])
  return { count, pttlMs: Number.isFinite(pttlMs) ? pttlMs : -1 }
}

/**
 * Redis缓存服务类
 */
export class CacheService {
  private client: RedisClientType | null = null
  private memoryCache: Map<string, { value: unknown; expiry: number }> = new Map()
  private isRedisConnected = false
  private reconnectAttempts = 0
  private maxReconnectAttempts = 3
  private config: RedisConfig
  private cacheConfig: CacheConfig
  /** O5：内存缓存定时清扫器，避免过期键与登出黑名单常驻 */
  private cleanupTimer: ReturnType<typeof setInterval> | null = null
  /** 计数通道是否已降级到内存（Redis 声称连接正常但计数命令失败） */
  private counterDegraded = false
  /** 进程内累计降级次数与最近一次降级时间，供 /api/health 与排障读取 */
  private counterDegradedCount = 0
  private counterDegradedAt: number | null = null
  /** 降级退避截止时间：到点前读写都走内存，到点后放一次真实请求出去探测恢复 */
  private counterRedisRetryAt = 0
  private counterDegradedLoggedAt = 0
  /** 启动能力探测得到的 Redis 版本（仅用于日志与降级诊断，不对外输出） */
  private redisVersion: string | null = null

  constructor(redisConfig?: RedisConfig, cacheConfig?: Partial<CacheConfig>) {
    this.config = redisConfig || {
      host: env.redis.host,
      port: env.redis.port,
      password: env.redis.password,
      db: env.redis.db
    }

    this.cacheConfig = {
      ttl: cacheConfig?.ttl || DEFAULT_CACHE_TTL,
      prefix: cacheConfig?.prefix || DEFAULT_PREFIX
    }

    this.startCleanupTimer()
  }

  /**
   * O5：每 5 分钟清理一次过期键；unref 避免测试/脚本因定时器无法退出
   */
  private startCleanupTimer(): void {
    if (this.cleanupTimer) return
    this.cleanupTimer = setInterval(() => {
      const removed = this.pruneMemoryCache()
      if (removed > 0) {
        logger.info('[Cache] 已清理过期内存缓存', { removed })
      }
    }, MEMORY_CLEANUP_INTERVAL_MS)
    this.cleanupTimer.unref?.()
  }

  /** 清理所有已过期的内存缓存键，返回清理数量 */
  pruneMemoryCache(): number {
    const now = Date.now()
    let removed = 0
    for (const [key, entry] of this.memoryCache) {
      if (entry.expiry <= now) {
        this.memoryCache.delete(key)
        removed += 1
      }
    }
    return removed
  }

  async connect(): Promise<void> {
    try {
      this.client = createClient({
        socket: {
          host: this.config.host,
          port: this.config.port,
          reconnectStrategy: (retries) => {
            if (retries > this.maxReconnectAttempts) {
              return false
            }
            return Math.min(retries * 100, 3000)
          }
        },
        password: this.config.password,
        database: this.config.db
      })

      this.client.on('error', () => {
        this.isRedisConnected = false
      })

      this.client.on('connect', () => {
        this.isRedisConnected = true
        this.reconnectAttempts = 0
      })

      this.client.on('reconnecting', () => {
        this.reconnectAttempts++
      })

      await this.client.connect()
      this.isRedisConnected = true
      // 启动即探版本与计数脚本能力：避免「代码写 Redis 7 语法、服务器是 6.x」再次静默降级
      await this.probeCapabilities()
    } catch (error) {
      logger.warn('Redis connect failed', { error: (error as Error).message })
      this.isRedisConnected = false
    }
  }

  /**
   * 启动能力探测：读取 Redis 版本并判断本服务的计数脚本是否可用。
   *
   * 计数走 Lua（INCR + PEXPIRE + PTTL，Redis 2.6+ 全部支持）；
   * `EXPIRE key ttl NX` 需要 Redis 7.0+，低于 7 时这条命令必然报错，
   * 这里显式在启动日志里写清楚，禁止再回退到该语法。
   */
  async probeCapabilities(): Promise<{ version: string | null; counterScriptSupported: boolean }> {
    if (!this.client || !this.isRedisConnected) {
      return { version: null, counterScriptSupported: false }
    }

    let version: string | null = null
    try {
      const info = await this.client.info('server')
      version = /redis_version:([^\s]+)/.exec(info)?.[1] ?? null
      this.redisVersion = version
    } catch (error) {
      logger.warn('[Cache] 读取 Redis 版本失败，无法校验计数脚本兼容性', {
        error: (error as Error).message,
      })
    }

    const [major, minor] = (version ?? '').split('.').map(Number)
    const counterScriptSupported =
      version !== null && Number.isFinite(major) && (major > 2 || (major === 2 && (minor ?? 0) >= 6))

    if (version === null) {
      logger.warn('[Cache] 未能获取 Redis 版本，计数脚本能力未知（限流降级风险）')
    } else if (!counterScriptSupported) {
      logger.error('[Cache] Redis 版本过低，Lua 计数脚本不可用，限流将只能进程内生效', { version })
    } else {
      logger.info('[Cache] Redis 能力探测', {
        version,
        counterScript: 'lua(INCR+PEXPIRE)',
        expireOptions: major >= 7,
      })
      if (major < 7) {
        logger.warn('[Cache] Redis < 7.0：不支持 EXPIRE 的 NX/XX/GT/LT 选项，计数请继续使用 Lua 脚本', {
          version,
        })
      }
    }

    return { version, counterScriptSupported }
  }

  /**
   * 断开Redis连接
   */
  async disconnect(): Promise<void> {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer)
      this.cleanupTimer = null
    }
    if (this.client) {
      await this.client.quit()
      this.client = null
      this.isRedisConnected = false
    }
  }

  /**
   * 生成缓存键
   */
  private buildKey(key: string): string {
    return `${this.cacheConfig.prefix}${key}`
  }

  /**
   * 读取原始缓存值（JSON 解析后的 unknown）。
   *
   * 全类唯一的 JSON 解析入口：解析失败不抛错，按「未命中」返回，避免脏数据把调用方打挂。
   * 需要业务类型的调用方请用 getAs 传 guard，不要自己把 unknown 断言成业务类型。
   */
  private async readParsed(key: string): Promise<{ hit: boolean; value?: unknown }> {
    const fullKey = this.buildKey(key)

    if (this.isRedisConnected && this.client) {
      try {
        const value = await this.client.get(fullKey)
        if (value) {
          return parseCachedJson(value)
        }
      } catch (error) {
        logger.warn('Redis get failed, falling back to memory', { key: fullKey, error: (error as Error).message })
      }
    }

    const memValue = this.memoryCache.get(fullKey)
    if (memValue) {
      if (memValue.expiry > Date.now()) {
        return { hit: true, value: memValue.value }
      }
      this.memoryCache.delete(fullKey)
    }

    return { hit: false }
  }

  /** 原子读取并删除原始缓存值（Redis GETDEL），解析口径与 readParsed 一致 */
  private async takeParsed(key: string): Promise<{ hit: boolean; value?: unknown }> {
    const fullKey = this.buildKey(key)

    if (this.isRedisConnected && this.client) {
      try {
        const value = await this.client.getDel(fullKey)
        return value ? parseCachedJson(value) : { hit: false }
      } catch (error) {
        logger.warn('Redis getAndDelete failed, falling back to memory', { key: fullKey, error: (error as Error).message })
      }
    }

    const entry = this.memoryCache.get(fullKey)
    if (!entry) return { hit: false }
    this.memoryCache.delete(fullKey)
    if (entry.expiry <= Date.now()) return { hit: false }
    return { hit: true, value: entry.value }
  }

  /**
   * 按 guard 校验后读取缓存（推荐入口）。
   *
   * guard 返回 null 表示结构不符：视为未命中并记一条 warn，绝不把畸形数据带进业务逻辑。
   * 典型用法：`cache.getAs(key, (value) => toAuthUser(value))`。
   */
  async getAs<T>(key: string, guard: (value: unknown) => T | null): Promise<T | null> {
    const parsed = await this.readParsed(key)
    if (!parsed.hit) return null
    return this.applyGuard(key, parsed.value, guard)
  }

  /** 按 guard 校验后原子读取并删除（用于一次性凭据） */
  async getAndDeleteAs<T>(key: string, guard: (value: unknown) => T | null): Promise<T | null> {
    const parsed = await this.takeParsed(key)
    if (!parsed.hit) return null
    return this.applyGuard(key, parsed.value, guard)
  }

  /** 统一处理 guard 拒绝：记 warn 后按未命中返回 */
  private applyGuard<T>(key: string, value: unknown, guard: (value: unknown) => T | null): T | null {
    const guarded = guard(value)
    if (guarded === null) {
      logger.warn('[Cache] 缓存值未通过结构校验，按未命中处理', { key: this.buildKey(key) })
    }
    return guarded
  }

  /**
   * 直接读取并按调用方声明的类型返回。
   *
   * 保留该方法是为兼容既有调用点：它不做结构校验，安全敏感的读取请改用 getAs；
   * 解析与断言都收敛在本类内部（readParsed + 此处一处断言）。
   */
  async get<T>(key: string): Promise<T | null> {
    const parsed = await this.readParsed(key)
    if (!parsed.hit) return null
    return parsed.value as T
  }

  async set<T>(key: string, value: T, ttl?: number): Promise<void> {
    const fullKey = this.buildKey(key)
    const expiryTime = ttl || this.cacheConfig.ttl
    const serialized = JSON.stringify(value)

    let storedInRedis = false
    if (this.isRedisConnected && this.client) {
      try {
        await this.client.setEx(fullKey, expiryTime, serialized)
        storedInRedis = true
      } catch (error) {
        logger.warn('Redis set failed, using memory only', { key: fullKey, error: (error as Error).message })
      }
    }

    // O5：Redis 正常时不再镜像写内存，避免同一份数据双份常驻
    if (storedInRedis) {
      this.memoryCache.delete(fullKey)
      return
    }

    this.memoryCache.set(fullKey, {
      value,
      expiry: Date.now() + expiryTime * 1000
    })
  }

  /**
   * 仅当键不存在时写入（Redis SET NX EX），用于跨进程互斥锁。
   * Redis 不可用时退化为进程内 Map 判断（单进程内仍为原子）。
   */
  async setIfAbsent(key: string, value: unknown, ttlSeconds: number): Promise<boolean> {
    const fullKey = this.buildKey(key)
    const ttl = Math.max(1, Math.ceil(ttlSeconds))

    if (this.isRedisConnected && this.client) {
      try {
        const result = await this.client.set(fullKey, JSON.stringify(value), { NX: true, EX: ttl })
        if (result === 'OK') {
          this.memoryCache.delete(fullKey)
          return true
        }
        return false
      } catch (error) {
        logger.warn('Redis setIfAbsent failed, falling back to memory', { key: fullKey, error: (error as Error).message })
      }
    }

    const now = Date.now()
    const existing = this.memoryCache.get(fullKey)
    if (existing && existing.expiry > now) return false
    this.memoryCache.set(fullKey, { value, expiry: now + ttl * 1000 })
    return true
  }

  /**
   * 计数读写是否走 Redis。
   * 未连接、或刚发生过命令失败（退避期内）一律走内存：
   * 读写必须同源，否则会出现「写进内存、读 Redis 永远为空」的混合态，限流整体失效。
   */
  private shouldUseRedisCounter(): boolean {
    return Boolean(this.client) && this.isRedisConnected && Date.now() >= this.counterRedisRetryAt
  }

  /** 计数命令失败：切到内存并进入退避期，同时做节流 error 日志与进程内计数 */
  private markCounterDegraded(error: unknown): void {
    const now = Date.now()
    this.counterDegraded = true
    this.counterDegradedCount += 1
    this.counterDegradedAt = now
    this.counterRedisRetryAt = now + COUNTER_REDIS_RETRY_MS

    if (now - this.counterDegradedLoggedAt < COUNTER_DEGRADED_LOG_INTERVAL_MS) return
    this.counterDegradedLoggedAt = now
    logger.error('[Cache] 计数通道降级为进程内计数（Redis 命令失败），限流/频控不再跨进程生效', {
      error: (error as Error)?.message ?? String(error),
      redisVersion: this.redisVersion,
      degradedCount: this.counterDegradedCount,
      retryInMs: COUNTER_REDIS_RETRY_MS,
    })
  }

  /** 计数命令恢复正常：解除降级状态（读写一起切回 Redis） */
  private markCounterRecovered(): void {
    if (!this.counterDegraded) return
    this.counterDegraded = false
    this.counterRedisRetryAt = 0
    logger.warn('[Cache] 计数通道已恢复使用 Redis', {
      degradedCount: this.counterDegradedCount,
      lastDegradedAt: this.counterDegradedAt ? new Date(this.counterDegradedAt).toISOString() : null,
    })
  }

  /** 计数通道降级状态（供 /api/health 与排障读取；不含 Redis 版本等对外敏感信息） */
  getCounterStats(): { degraded: boolean; fallbackCount: number; lastDegradedAt: string | null } {
    return {
      degraded: this.counterDegraded,
      fallbackCount: this.counterDegradedCount,
      lastDegradedAt: this.counterDegradedAt ? new Date(this.counterDegradedAt).toISOString() : null,
    }
  }

  /**
   * 写路径自检：用探针键真实跑一次计数脚本（含 TTL 设置）。
   * 仅 PING 不能证明写路径可用——线上正是 PING 正常、计数命令全部失败。
   */
  async counterWriteCheck(): Promise<boolean> {
    if (!this.client || !this.isRedisConnected) return false

    const probeKey = this.buildKey(`health:counter:probe:${process.pid}`)
    try {
      const reply = await this.client.eval(COUNTER_LUA_SCRIPT, {
        keys: [probeKey],
        arguments: [String(COUNTER_PROBE_TTL_MS)],
      })
      const parsed = parseCounterReply(reply)
      if (!parsed) {
        this.markCounterDegraded(new Error('unexpected counter probe reply'))
        return false
      }
      this.markCounterRecovered()
      return true
    } catch (error) {
      this.markCounterDegraded(error)
      return false
    }
  }

  /**
   * 固定窗口计数器自增：首次自增时设置过期时间，窗口内只累加不续期。
   * Redis 下由单条 Lua 脚本原子完成 INCR + 首次 PEXPIRE + PTTL（兼容 Redis 2.6+）。
   * 返回自增后的计数与窗口重置时间，供限流与发送计数共用。
   */
  async incrementCounter(key: string, ttlSeconds: number): Promise<{ count: number; resetAt: number }> {
    const fullKey = this.buildKey(key)
    const ttl = Math.max(1, Math.ceil(ttlSeconds))
    const now = Date.now()

    if (this.shouldUseRedisCounter()) {
      try {
        const reply = await this.client!.eval(COUNTER_LUA_SCRIPT, {
          keys: [fullKey],
          arguments: [String(ttl * 1000)],
        })
        const parsed = parseCounterReply(reply)
        if (parsed) {
          // Redis 是唯一来源：清掉可能残留的内存快照，避免下次故障回退读到旧值
          this.memoryCache.delete(fullKey)
          this.markCounterRecovered()
          const remainingMs = parsed.pttlMs > 0 ? parsed.pttlMs : ttl * 1000
          return { count: parsed.count, resetAt: now + remainingMs }
        }
        this.markCounterDegraded(new Error('unexpected counter reply'))
      } catch (error) {
        this.markCounterDegraded(error)
      }
    }

    const existing = this.memoryCache.get(fullKey)
    const active = existing && existing.expiry > now
    const count = active ? (Number(existing.value) || 0) + 1 : 1
    const expiry = active ? existing.expiry : now + ttl * 1000
    this.memoryCache.set(fullKey, { value: count, expiry })
    return { count, resetAt: expiry }
  }

  /** 读取计数器当前值与重置时间，不存在返回 null；数据源与 incrementCounter 保持一致 */
  async getCounter(key: string): Promise<{ count: number; resetAt: number } | null> {
    const fullKey = this.buildKey(key)
    const now = Date.now()

    if (this.shouldUseRedisCounter()) {
      try {
        const raw = await this.client!.get(fullKey)
        if (raw === null) {
          // Redis 是当前唯一来源，读不到就是没有计数（不能再回读内存，否则又是混合态）
          this.markCounterRecovered()
          return null
        }
        const count = Number(raw)
        if (!Number.isFinite(count)) return null
        const pttl = Number(await this.client!.pTTL(fullKey))
        this.markCounterRecovered()
        const remainingMs = Number.isFinite(pttl) && pttl > 0 ? pttl : 0
        return { count, resetAt: now + remainingMs }
      } catch (error) {
        this.markCounterDegraded(error)
      }
    }

    const entry = this.memoryCache.get(fullKey)
    if (!entry || entry.expiry <= now) return null
    return { count: Number(entry.value) || 0, resetAt: entry.expiry }
  }

  /**
   * 原子读取并删除（Redis GETDEL），用于一次性凭据消费。
   * 与 get 一样不做结构校验，安全敏感的读取请改用 getAndDeleteAs。
   */
  async getAndDelete<T>(key: string): Promise<T | null> {
    const parsed = await this.takeParsed(key)
    if (!parsed.hit) return null
    return parsed.value as T
  }

  async delete(key: string): Promise<void> {
    const fullKey = this.buildKey(key)

    if (this.isRedisConnected && this.client) {
      try {
        await this.client.del(fullKey)
      } catch (error) {
        logger.warn('Redis delete failed', { key: fullKey, error: (error as Error).message })
      }
    }

    this.memoryCache.delete(fullKey)
  }

  /**
   * 仅当键当前值与期望持锁标识相等时删除，用于分布式锁安全释放。
   * Redis 下用 Lua 脚本原子「比对 + 删除」，避免误删已过期易主后被他人重新获取的锁；
   * 内存降级模式为单进程 Map，先比对再删天然原子。
   * 返回 false 表示锁已易主或已过期（调用方应视为需要观测的异常信号）。
   */
  async releaseIfMatch(key: string, expectedValue: string): Promise<boolean> {
    const fullKey = this.buildKey(key)

    if (this.isRedisConnected && this.client) {
      try {
        // setIfAbsent 写入侧为 JSON.stringify(value)，比对需用同一序列化口径
        const result = await this.client.eval(
          'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
          { keys: [fullKey], arguments: [JSON.stringify(expectedValue)] }
        )
        const released = Number(result) === 1
        if (released) this.memoryCache.delete(fullKey)
        return released
      } catch (error) {
        logger.warn('Redis releaseIfMatch failed, falling back to memory', { key: fullKey, error: (error as Error).message })
      }
    }

    const entry = this.memoryCache.get(fullKey)
    if (entry && entry.value === expectedValue) {
      this.memoryCache.delete(fullKey)
      return true
    }
    return false
  }

  async deletePattern(pattern: string): Promise<void> {
    const fullPattern = this.buildKey(pattern)
    
    const matchesPattern = (key: string): boolean => {
      if (pattern.endsWith('*')) {
        const prefixPattern = pattern.slice(0, -1)
        const fullPrefix = this.buildKey(prefixPattern)
        return key.startsWith(fullPrefix)
      }
      return key.includes(fullPattern.replace(/\*/g, ''))
    }

    if (this.isRedisConnected && this.client) {
      try {
        // O6：用 SCAN 游标遍历替代 KEYS，避免大键空间阻塞 Redis 主线程
        let cursor = '0'
        do {
          const reply = await this.client.scan(cursor, { MATCH: fullPattern, COUNT: 100 })
          cursor = reply.cursor
          if (reply.keys.length > 0) {
            await this.client.del(reply.keys)
          }
        } while (cursor !== '0')
      } catch (error) {
        logger.warn('Redis scan/delete failed', { pattern: fullPattern, error: (error as Error).message })
      }
    }

    const allMemoryKeys = Array.from(this.memoryCache.keys())
    const keysToDelete: string[] = []
    for (const key of allMemoryKeys) {
      if (matchesPattern(key)) {
        keysToDelete.push(key)
      }
    }
    
    keysToDelete.forEach(key => this.memoryCache.delete(key))
  }

  /**
   * 安全：不提供全库清空能力。
   * 应用与 Redis 共用同一 DB（同一 promo: 前缀），FLUSHDB 会连带删除
   * refresh_token / access_token_blacklist / admin_active_token 等令牌键，
   * 造成全站掉线且已吊销令牌复活。批量清理请使用 deletePattern(业务前缀)。
   */

  /**
   * M22：对外暴露 Redis 连接状态，供鉴权层明确降级行为（而非静默退化为内存）
   */
  isRedisAvailable(): boolean {
    return this.isRedisConnected
  }

  /**
   * 获取缓存统计信息
   */
  getStats(): {
    redisConnected: boolean
    memoryCacheSize: number
    memoryCacheKeys: string[]
  } {
    // 安全：getStats 用于 /api/health 公开端点，只返回去重后的键类型前缀，
    // 避免泄漏 refresh_token 等敏感键名（完整键名含 JWT，可被用于刷新令牌劫持账号）
    return {
      redisConnected: this.isRedisConnected,
      memoryCacheSize: this.memoryCache.size,
      memoryCacheKeys: Array.from(
        new Set(
          Array.from(this.memoryCache.keys()).map(k =>
            k.replace(this.cacheConfig.prefix, '').split(':')[0]
          )
        )
      )
    }
  }

  /**
   * 健康检查
   */
  async healthCheck(): Promise<boolean> {
    if (!this.isRedisConnected || !this.client) {
      return false
    }

    try {
      await this.client.ping()
      return true
    } catch (error) {
      logger.warn('Redis health check failed', { error: (error as Error).message })
      return false
    }
  }
}

// 缓存键常量
export const CacheKeys = {
  // 产品相关
  PRODUCT: 'product',
  PRODUCT_LIST: 'product:list',
  PRODUCT_DETAIL: (id: string) => `product:${id}`,

  // 用户相关
  USER: 'user',
  USER_PROFILE: (id: string) => `user:${id}`,

  // 经理相关
  MANAGER: 'manager',
  MANAGER_PROFILE: (id: string) => `manager:${id}`,

  // 订单相关
  ORDER: 'order',
  ORDER_LIST: 'order:list',

  // 统计相关
  STATS: 'stats',
  STATS_SUMMARY: (userId: string) => `stats:${userId}`,
}

// 缓存TTL配置（秒）
export const CacheTTL = {
  SHORT: 60,      // 1分钟 - 频繁变化的数据
  MEDIUM: 300,    // 5分钟 - 一般数据
  LONG: 1800,     // 30分钟 - 相对稳定的数据
  VERY_LONG: 3600 // 1小时 - 几乎不变的数据
}

let cacheServiceInstance: CacheService | null = null

export function getCacheService(): CacheService {
  if (!cacheServiceInstance) {
    cacheServiceInstance = new CacheService()
  }
  return cacheServiceInstance
}

export async function initCacheService(): Promise<void> {
  const svc = getCacheService()
  await svc.connect()
}

export async function closeCacheService(): Promise<void> {
  if (cacheServiceInstance) {
    await cacheServiceInstance.disconnect()
    cacheServiceInstance = null
  }
}
