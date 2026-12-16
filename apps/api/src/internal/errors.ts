import { ErrorCode, HttpStatus } from '@promo/shared'
import { AppError } from '../utils/response.js'

/**
 * 内部调用（growth → promo）专用错误码，6xxx 段，只加不改。
 *
 * 与现有 2xxx 的分工：
 * - 401 类鉴权失败统一 6001–6004，客户端据 code 决定是否重试；
 * - 手机号/验证码语义错误**复用** 2xxx（2004/2005/2006），避免两套同义码；
 * - 6005 表示能力开关关闭（功能未开启），返回 403。
 */
export const InternalErrorCode = {
  /** 签名校验失败（任何原因都不回显细节，防探测） */
  SIGNATURE_INVALID: 6001,
  /** 时间戳超出 ±300s 窗口 */
  TIMESTAMP_OUT_OF_WINDOW: 6002,
  /** nonce 重复（600s 内） */
  NONCE_REPLAYED: 6003,
  /** 密钥已禁用/未知 keyId */
  KEY_DISABLED: 6004,
  /** 功能未开启（能力开关关闭） */
  FEATURE_DISABLED: 6005,
  /** 请求体不合契约 */
  INVALID_PAYLOAD: 6006,
  /** 幂等键冲突（同 leadId 内容不一致） */
  IDEMPOTENCY_CONFLICT: 6007,
  /** 频控命中 */
  RATE_LIMITED: 6008,
  /** 记录不存在 */
  NOT_FOUND: 6009,
} as const

export type InternalErrorCodeValue = (typeof InternalErrorCode)[keyof typeof InternalErrorCode]

/**
 * 鉴权失败：响应体固定为「未授权」，不带任何细节。
 * 原因只进日志（且脱敏），避免给探测者提供"是时间戳错还是密钥错"的信号。
 */
export const unauthorizedError = (): AppError =>
  new AppError('未授权', InternalErrorCode.SIGNATURE_INVALID, HttpStatus.UNAUTHORIZED)

export const featureDisabledError = (): AppError =>
  new AppError('功能未开启', InternalErrorCode.FEATURE_DISABLED, HttpStatus.FORBIDDEN)

export const invalidPayloadError = (message: string): AppError =>
  new AppError(message, InternalErrorCode.INVALID_PAYLOAD, HttpStatus.BAD_REQUEST)

export const notFoundError = (message: string): AppError =>
  new AppError(message, InternalErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND)

export const rateLimitedError = (message = '请求过于频繁'): AppError =>
  new AppError(message, InternalErrorCode.RATE_LIMITED, 429)

/** 手机号语义错误复用既有 2xxx 段 */
export const invalidPhoneError = (message = '手机号格式不正确'): AppError =>
  new AppError(message, ErrorCode.INVALID_PHONE, HttpStatus.BAD_REQUEST)

export const invalidCodeError = (message = '验证码错误或已过期'): AppError =>
  new AppError(message, ErrorCode.INVALID_CODE, HttpStatus.BAD_REQUEST)
