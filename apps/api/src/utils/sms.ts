/**
 * 短信验证码存储（Redis 版，Redis 不可用时自动降级进程内内存）- 安全增强版
 *
 * 2.1：验证码、失败次数、已使用标记、消费锁统一走 CacheService。
 * - 多进程 / 滚动发布时验证码不再丢失，消费锁跨进程生效；
 * - Redis 不可用时退化为进程内 Map，单实例仍可用（多实例下会退化，属既有降级策略）。
 */
import crypto from 'crypto'
import { getErrorMessage } from '@promo/shared'
import logger from './logger.js'
import { getCacheService } from '../services/cache/index.js'

interface SmsCodeRecord {
  code: string
  expiresAt: number
  failedAttempts?: number // 失败尝试次数（H9）
}

/**
 * 验证码场景：不同端、不同用途使用独立命名空间。
 *
 * 同一个手机号可能既是管理员又是用户端账号，若只按手机号存验证码，
 * 两端的码会互相覆盖、共享失败次数与一次性消费，甚至让「用户登录」的码通过「管理端删除」校验。
 */
export const SMS_SCENES = [
  'user-login',
  'user-password',
  'user-payment',
  'manager-login',
  'manager-password',
  'admin-login',
  'admin-password',
  'admin-delete',
] as const

export type SmsScene = (typeof SMS_SCENES)[number]

const CODE_KEY_PREFIX = 'sms:code:'
const USED_KEY_PREFIX = 'sms:used:'
const LOCK_KEY_PREFIX = 'sms:lock:'

const codeKey = (scene: SmsScene, phone: string): string => `${CODE_KEY_PREFIX}${scene}:${phone}`
const usedKey = (scene: SmsScene, phone: string, code: string): string =>
  `${USED_KEY_PREFIX}${scene}:${phone}:${code}`
const lockKey = (scene: SmsScene, phone: string): string => `${LOCK_KEY_PREFIX}${scene}:${phone}`
const USED_CODE_TTL_SECONDS = 10 * 60
/** 消费验证码的跨进程互斥锁 TTL（秒），仅覆盖一次读取+校验+写入的耗时 */
const CONSUME_LOCK_TTL_SECONDS = 5
const CONSUME_LOCK_RETRY_MS = 30
const CONSUME_LOCK_RETRIES = 2
const SMS_HTTP_TIMEOUT_MS = 5000
const isProd = process.env.NODE_ENV === 'production'

const cache = () => getCacheService()

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const remainingTtlSeconds = (expiresAt: number): number =>
  Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000))

/**
 * 生成随机验证码（H9：使用密码学安全随机数，杜绝可预测性）
 */
export const generateSmsCode = (): string => {
  return crypto.randomInt(100000, 1000000).toString()
}

/**
 * 保存验证码
 */
export const saveSmsCode = async (
  scene: SmsScene,
  phone: string,
  code: string,
  expiresInSeconds = 300
): Promise<void> => {
  await cache().set(
    codeKey(scene, phone),
    { code, expiresAt: Date.now() + expiresInSeconds * 1000, failedAttempts: 0 } satisfies SmsCodeRecord,
    Math.max(1, expiresInSeconds)
  )
}

/**
 * 验证并消费验证码（原子操作，确保只能用一次）
 * @returns 验证是否通过，验证后验证码自动失效
 */
export const consumeSmsCode = async (scene: SmsScene, phone: string, code: string): Promise<boolean> => {
  const currentLockKey = lockKey(scene, phone)
  let acquired = false
  for (let i = 0; i <= CONSUME_LOCK_RETRIES; i++) {
    acquired = await cache().setIfAbsent(currentLockKey, 1, CONSUME_LOCK_TTL_SECONDS)
    if (acquired) break
    if (i < CONSUME_LOCK_RETRIES) await sleep(CONSUME_LOCK_RETRY_MS)
  }
  if (!acquired) {
    logger.warn('[SMS] 验证码消费锁获取失败', {
      scene,
      phone: phone.slice(0, 3) + '****' + phone.slice(-4),
    })
    return false
  }

  try {
    const record = await cache().get<SmsCodeRecord>(codeKey(scene, phone))

    if (!record) {
      return false
    }

    if (Date.now() > record.expiresAt) {
      await cache().delete(codeKey(scene, phone))
      return false
    }

    if (record.code !== code) {
      // H9：同一验证码连续失败 5 次立即作废，阻断无限试错
      const failedAttempts = (record.failedAttempts || 0) + 1
      if (failedAttempts >= 5) {
        await cache().delete(codeKey(scene, phone))
      } else {
        await cache().set(
          codeKey(scene, phone),
          { ...record, failedAttempts },
          remainingTtlSeconds(record.expiresAt)
        )
      }
      return false
    }

    // 先记录已使用（保留 10 分钟用于检测重放），再删除验证码
    await cache().set(usedKey(scene, phone, code), true, USED_CODE_TTL_SECONDS)
    await cache().delete(codeKey(scene, phone))
    return true
  } finally {
    await cache().delete(currentLockKey)
  }
}

/**
 * 验证验证码（旧方法，保留兼容性）
 * @returns 验证是否通过
 */
export const verifySmsCode = async (scene: SmsScene, phone: string, code: string): Promise<boolean> => {
  return consumeSmsCode(scene, phone, code)
}

/**
 * 删除验证码
 */
export const deleteSmsCode = async (scene: SmsScene, phone: string): Promise<void> => {
  await cache().delete(codeKey(scene, phone))
}

/**
 * 检查验证码是否已使用
 */
export const isSmsCodeUsed = async (scene: SmsScene, phone: string, code: string): Promise<boolean> => {
  return (await cache().get<boolean>(usedKey(scene, phone, code))) === true
}

const SMS_CONFIG = {
  accessKeyId: process.env.ALIBABA_CLOUD_ACCESS_KEY_ID || '',
  accessKeySecret: process.env.ALIBABA_CLOUD_ACCESS_KEY_SECRET || '',
  signName: process.env.ALIBABA_CLOUD_SIGN_NAME || process.env.ALIBABA_CLOUD_SMS_SIGN_NAME || '金卢比',
  templateCode: process.env.ALIBABA_CLOUD_TEMPLATE_CODE || process.env.ALIBABA_CLOUD_SMS_TEMPLATE_CODE || 'SMS_333916680',
}

function percentEncode(str: string): string {
  return encodeURIComponent(str)
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A')
    .replace(/%7E/g, '~')
}

function sign(accessKeySecret: string, parameters: Record<string, string>): string {
  const sorted = Object.keys(parameters).sort()
  const paramString = sorted.map(k => `${percentEncode(k)}=${percentEncode(parameters[k])}`).join('&')
  const stringToSign = `GET&%2F&${percentEncode(paramString)}`
  const hmac = crypto.createHmac('sha1', `${accessKeySecret}&`)
  return hmac.update(stringToSign).digest('base64')
}

function getTimestamp(): string {
  const now = new Date()
  const year = now.getUTCFullYear()
  const month = String(now.getUTCMonth() + 1).padStart(2, '0')
  const day = String(now.getUTCDate()).padStart(2, '0')
  const hours = String(now.getUTCHours()).padStart(2, '0')
  const minutes = String(now.getUTCMinutes()).padStart(2, '0')
  const seconds = String(now.getUTCSeconds()).padStart(2, '0')
  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}Z`
}

export async function sendSmsCode(phone: string, code: string): Promise<{ success: boolean; message: string }> {
  if (!SMS_CONFIG.accessKeyId || !SMS_CONFIG.accessKeySecret) {
    if (isProd) {
      // M12：生产未配置 AK 必须失败并告警，避免接口假成功、用户收不到验证码
      logger.error('[SMS] 生产环境未配置阿里云短信 AK，拒绝发送')
      return { success: false, message: '短信服务未配置' }
    }
    return { success: true, message: '开发模式：验证码仅打印到日志' }
  }

  try {
    const parameters: Record<string, string> = {
      AccessKeyId: SMS_CONFIG.accessKeyId,
      Action: 'SendSms',
      Format: 'JSON',
      SignatureMethod: 'HMAC-SHA1',
      SignatureNonce: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      SignatureVersion: '1.0',
      TemplateCode: SMS_CONFIG.templateCode,
      Timestamp: getTimestamp(),
      Version: '2017-05-25',
      PhoneNumbers: phone,
      SignName: SMS_CONFIG.signName,
      TemplateParam: JSON.stringify({ code }),
    }

    const signature = sign(SMS_CONFIG.accessKeySecret, parameters)
    const sortedParams = Object.keys(parameters).sort()
    const queryString = sortedParams.map(k => `${percentEncode(k)}=${percentEncode(parameters[k])}`).join('&')
    const url = `https://dysmsapi.aliyuncs.com/?Signature=${percentEncode(signature)}&${queryString}`

    // M12：外部 HTTP 请求必须有超时，避免阿里云无响应时发码接口长时间悬挂
    const response = await fetch(url, { signal: AbortSignal.timeout(SMS_HTTP_TIMEOUT_MS) })
    const result = await response.json()

    if (result.Code === 'OK') {
      return { success: true, message: '发送成功' }
    } else {
      // 携带阿里云错误码，便于上层日志定位（如 InvalidAccessKeyId.Inactive、BUSINESS_LIMIT_CONTROL）
      return { success: false, message: `阿里云短信接口返回 ${result.Code}: ${result.Message || '未知错误'}` }
    }
  } catch (error) {
    return { success: false, message: getErrorMessage(error, '发送异常') }
  }
}
