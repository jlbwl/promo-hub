/**
 * 拉新实名敏感信息：归一化、校验、掩码、AES-256-GCM 加密与域隔离 HMAC。
 *
 * 身份证、姓名、银行卡只允许以密文/HMAC/掩码三种形态存在；
 * 密文带 `v1:` 版本前缀，便于后续轮换密钥时逐条识别。
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from 'node:crypto'
import { throwBadRequest, throwServerError } from '@promo/shared'

const ENC_VERSION = 'v1'
const IV_BYTES = 12
const TAG_BYTES = 16
const DEV_ENC_FALLBACK = 'promo-referral-dev-enc-fallback'
const DEV_HMAC_FALLBACK = 'promo-referral-dev-hmac-fallback'

const ID_CARD_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
const ID_CARD_CHECK_CODES = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2']

function resolveKey(name: 'REFERRAL_ENC_KEY' | 'REFERRAL_HMAC_KEY', fallback: string): Buffer {
  const raw = process.env[name]?.trim()
  if (raw) {
    const base64 = Buffer.from(raw, 'base64')
    return base64.length === 32 ? base64 : createHash('sha256').update(raw).digest()
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(`[referral] 生产环境缺少 ${name}，实名加密不可用`)
  }
  return createHash('sha256').update(fallback).digest()
}

function encryptSensitive(plain: string, keyName: 'REFERRAL_ENC_KEY', fallback: string): string {
  const key = resolveKey(keyName, fallback)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${ENC_VERSION}:${Buffer.concat([iv, tag, ciphertext]).toString('base64')}`
}

function decryptSensitive(payload: string, keyName: 'REFERRAL_ENC_KEY', fallback: string): string {
  const [version, encoded] = payload.split(':', 2)
  if (version !== ENC_VERSION || !encoded) {
    throwServerError('实名信息解密失败')
  }
  try {
    const raw = Buffer.from(encoded, 'base64')
    const iv = raw.subarray(0, IV_BYTES)
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
    const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES)
    const decipher = createDecipheriv('aes-256-gcm', resolveKey(keyName, fallback), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    throwServerError('实名信息解密失败')
  }
}

function hmacOf(domain: string, value: string): string {
  return createHmac('sha256', resolveKey('REFERRAL_HMAC_KEY', DEV_HMAC_FALLBACK))
    .update(`${domain}:${value}`)
    .digest('hex')
}

export function normalizeRealName(raw: string): string {
  return String(raw ?? '').replace(/\s+/g, '').trim()
}

export function normalizeIdCard(raw: string): string {
  return String(raw ?? '').replace(/\s+/g, '').toUpperCase()
}

export function normalizeBankCard(raw: string): string {
  return String(raw ?? '').replace(/[\s-]/g, '')
}

export function isValidRealName(name: string): boolean {
  return /^[\u3400-\u9fff·]{2,20}$/.test(name)
}

function isValidIdCardChecksum(idCard: string): boolean {
  let sum = 0
  for (let i = 0; i < 17; i += 1) {
    sum += Number(idCard[i]) * ID_CARD_WEIGHTS[i]
  }
  return ID_CARD_CHECK_CODES[sum % 11] === idCard[17]
}

function isValidIdCardBirthday(idCard: string): boolean {
  const year = Number(idCard.slice(6, 10))
  const month = Number(idCard.slice(10, 12))
  const day = Number(idCard.slice(12, 14))
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

export function isValidIdCard(idCard: string): boolean {
  return (
    /^\d{17}[\dX]$/.test(idCard) &&
    isValidIdCardBirthday(idCard) &&
    isValidIdCardChecksum(idCard)
  )
}

export function isValidBankCard(bankCard: string): boolean {
  return /^\d{12,19}$/.test(bankCard)
}

export function assertRealName(raw: string): string {
  const name = normalizeRealName(raw)
  if (!isValidRealName(name)) throwBadRequest('请输入正确的真实姓名')
  return name
}

export function assertIdCard(raw: string): string {
  const idCard = normalizeIdCard(raw)
  if (!isValidIdCard(idCard)) throwBadRequest('请输入正确的身份证号')
  return idCard
}

export function assertBankCard(raw: string): string {
  const bankCard = normalizeBankCard(raw)
  if (!isValidBankCard(bankCard)) throwBadRequest('请输入正确的银行卡号')
  return bankCard
}

export function maskRealName(name: string): string {
  if (!name) return ''
  return `${name.slice(0, 1)}${'*'.repeat(Math.min(Math.max(name.length - 1, 1), 4))}`
}

export function maskIdCard(idCard: string): string {
  if (idCard.length < 10) return ''
  return `${idCard.slice(0, 6)}********${idCard.slice(-4)}`
}

export function maskBankCard(bankCard: string): string {
  if (bankCard.length < 8) return ''
  return `${bankCard.slice(0, 4)} **** ${bankCard.slice(-4)}`
}

/** 支付宝账号掩码：手机号保留头 3 尾 4，邮箱保留本地部分前 2 位 */
export function maskAlipayAccount(account: string): string {
  const value = account.trim()
  if (!value) return ''
  let masked = ''
  const at = value.indexOf('@')
  if (at > 0) {
    masked = `${value.slice(0, Math.min(2, at))}***${value.slice(at)}`
  } else if (/^\d{11}$/.test(value)) {
    masked = `${value.slice(0, 3)}****${value.slice(-4)}`
  } else if (value.length <= 4) {
    masked = `${value.slice(0, 1)}***`
  } else {
    masked = `${value.slice(0, 3)}****${value.slice(-4)}`
  }
  return masked.length <= 64 ? masked : `${masked.slice(0, 30)}...${masked.slice(-30)}`
}

export function encryptRealName(name: string): string {
  return encryptSensitive(name, 'REFERRAL_ENC_KEY', DEV_ENC_FALLBACK)
}

export function encryptIdCard(idCard: string): string {
  return encryptSensitive(idCard, 'REFERRAL_ENC_KEY', DEV_ENC_FALLBACK)
}

export function encryptBankCard(bankCard: string): string {
  return encryptSensitive(bankCard, 'REFERRAL_ENC_KEY', DEV_ENC_FALLBACK)
}

export function decryptRealName(payload: string): string {
  return decryptSensitive(payload, 'REFERRAL_ENC_KEY', DEV_ENC_FALLBACK)
}

export function decryptIdCard(payload: string): string {
  return decryptSensitive(payload, 'REFERRAL_ENC_KEY', DEV_ENC_FALLBACK)
}

export function decryptBankCard(payload: string): string {
  return decryptSensitive(payload, 'REFERRAL_ENC_KEY', DEV_ENC_FALLBACK)
}

export function encryptPayoutAccount(account: string): string {
  return encryptSensitive(account, 'REFERRAL_ENC_KEY', DEV_ENC_FALLBACK)
}

export function decryptPayoutAccount(payload: string): string {
  return decryptSensitive(payload, 'REFERRAL_ENC_KEY', DEV_ENC_FALLBACK)
}

/** 身份证去重摘要（全局唯一索引使用） */
export function hashIdCard(idCard: string): string {
  return hmacOf('idcard', idCard)
}

/** 银行卡指纹：用于同主体判定与跨账号重复提示 */
export function fingerprintBankCard(bankCard: string): string {
  return hmacOf('bankcard', bankCard)
}