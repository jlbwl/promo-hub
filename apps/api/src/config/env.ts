/**
 * 统一环境变量校验（唯一事实源）。
 *
 * - 所有启动期配置在这里一次性解析、校验，业务模块不再各自读 process.env 做隐式回退。
 * - 生产环境缺少 JWT_SECRET 直接失败；开发/测试环境使用固定占位值并给出告警，
 *   不再生成随机密钥（随机密钥会让多实例/重启后的 Token 全部失效且无法排查）。
 * - 错误信息只包含变量名与规则，不回显密钥值。
 */
import logger from '../utils/logger.js'

export interface EnvConfig {
  nodeEnv: 'development' | 'test' | 'production'
  isProduction: boolean
  port: number
  jwtSecret: string
  dataDir: string
  corsOrigins: string[]
  redis: {
    host: string
    port: number
    password?: string
    db: number
  }
  /** promo → growth 知识库内部接口（HMAC，密钥与 INTERNAL_KEYS 分开） */
  growth: {
    baseUrl: string
    keys: Record<string, string>
    keyId: string
    timeoutMs: number
  }
}

export interface EnvParseResult {
  env: EnvConfig
  warnings: string[]
}

const DEV_JWT_SECRET = 'dev-only-jwt-secret-please-set-JWT_SECRET-in-.env'
const DEFAULT_CORS_ORIGINS = ['http://localhost:5173', 'http://localhost:5174']

function parseNodeEnv(raw: string | undefined, issues: string[]): EnvConfig['nodeEnv'] {
  const value = (raw || 'development').trim()
  if (value === 'development' || value === 'test' || value === 'production') return value
  issues.push(`NODE_ENV 只能是 development/test/production，当前为 "${value}"`)
  return 'development'
}

function parseIntInRange(
  name: string,
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  issues: string[]
): number {
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    issues.push(`${name} 必须是 ${min}-${max} 的整数，当前为 "${raw}"`)
    return fallback
  }
  return value
}

/**
 * 纯函数版本的解析入口，便于单测直接传入自定义环境。
 */
export function parseEnv(source: Record<string, string | undefined> = process.env): EnvParseResult {
  const issues: string[] = []
  const warnings: string[] = []

  const nodeEnv = parseNodeEnv(source.NODE_ENV, issues)
  const isProduction = nodeEnv === 'production'
  const port = parseIntInRange('PORT', source.PORT, 3000, 1, 65535, issues)

  // SESSION_SECRET 已废弃，仅作为历史环境的回退来源保留一个版本周期
  const rawJwtSecret = (source.JWT_SECRET || source.SESSION_SECRET || '').trim()
  if (!rawJwtSecret) {
    if (isProduction) {
      issues.push('JWT_SECRET 未设置：生产环境必须显式配置（至少 32 字符）')
    } else {
      warnings.push('JWT_SECRET 未设置，开发/测试环境使用固定占位密钥；请勿用于生产')
    }
  } else if (rawJwtSecret.length < 32) {
    warnings.push(`JWT_SECRET 长度不足 32 字符（当前 ${rawJwtSecret.length}），建议更换为更强的密钥`)
  }

  const corsOrigins = (source.CORS_ORIGIN || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

  if (isProduction && corsOrigins.length === 0) {
    warnings.push('CORS_ORIGIN 未设置：生产环境将回退到本地调试来源，跨域请求可能被拒绝')
  }

  const redisPort = parseIntInRange('REDIS_PORT', source.REDIS_PORT, 6379, 1, 65535, issues)
  const redisDb = parseIntInRange('REDIS_DB', source.REDIS_DB, 0, 0, 15, issues)

  // promo → growth 知识库维护：未配置密钥时接口返回「功能未开启」，
  // 不影响现有登录/订单/结算链路，因此这里只解析不报错。
  const growthKeys = parseGrowthKeys(source.GROWTH_INTERNAL_KEYS)
  const growthKeyId = (source.GROWTH_INTERNAL_KEY_ID || '').trim()
  if (growthKeyId && !growthKeys[growthKeyId]) {
    warnings.push(`GROWTH_INTERNAL_KEY_ID=${growthKeyId} 在 GROWTH_INTERNAL_KEYS 中不存在`)
  }
  if (Object.keys(growthKeys).length === 0) {
    warnings.push('GROWTH_INTERNAL_KEYS 未配置：AI 知识库维护页将不可用（6005）')
  }
  const growthTimeout = parseIntInRange(
    'GROWTH_INTERNAL_TIMEOUT_MS',
    source.GROWTH_INTERNAL_TIMEOUT_MS,
    5000,
    100,
    60000,
    issues
  )

  if (issues.length > 0) {
    throw new Error(`环境变量校验失败：\n - ${issues.join('\n - ')}`)
  }

  return {
    env: {
      nodeEnv,
      isProduction,
      port,
      jwtSecret: rawJwtSecret || DEV_JWT_SECRET,
      dataDir: (source.DATA_DIR || '').trim(),
      corsOrigins: corsOrigins.length > 0 ? corsOrigins : DEFAULT_CORS_ORIGINS,
      redis: {
        host: (source.REDIS_HOST || 'localhost').trim(),
        port: redisPort,
        password: source.REDIS_PASSWORD || undefined,
        db: redisDb,
      },
      growth: {
        baseUrl: (source.GROWTH_INTERNAL_BASE_URL || 'http://127.0.0.1:3100').trim().replace(/\/+$/, ''),
        keys: growthKeys,
        keyId: growthKeyId,
        timeoutMs: growthTimeout,
      },
    },
    warnings,
  }
}

/** 解析 {"keyId":"secret"}；容忍外层引号与非法 JSON（返回空对象） */
function parseGrowthKeys(raw: string | undefined): Record<string, string> {
  const trimmed = (raw || '').trim().replace(/^['"]|['"]$/g, '')
  if (!trimmed) return {}
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [keyId, secret] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof secret === 'string' && secret.length > 0) out[keyId] = secret
    }
    return out
  } catch {
    return {}
  }
}

const parsed = parseEnv()

export const env = parsed.env
export const envWarnings = parsed.warnings

/** 启动时统一输出环境告警，避免散落在各模块的 logger.warn */
export function logEnvWarnings(): void {
  for (const warning of envWarnings) {
    logger.warn(`[env] ${warning}`)
  }
}
