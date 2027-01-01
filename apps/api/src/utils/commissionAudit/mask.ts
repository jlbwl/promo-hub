/**
 * 佣金审单：脱敏值比对（纯函数）
 *
 * 券商报表里的客户名称/银行卡号/保证金账号都是脱敏值（`鲁*锋`、`62170012900****3664`），
 * 库内是同一条业务数据的明文。比对只能按「可见段」做，且必须区分三种结论：
 * - match    可见段一致，可以认为是同一个值
 * - mismatch 可见段存在矛盾（如卡号前缀/后缀不同）
 * - unknown  可见段太短，无法判断（不能据此认定相同，也不能认定不同）
 *
 * 约定：银行卡号前缀至少 6 位、后缀至少 4 位才参与判定；不足则视为 unknown，
 * 避免 `12**34` 这种极短可见段把两个人错并成一个。
 */

/** 卡号/账号前缀参与比对的最小位数 */
export const MIN_CARD_PREFIX = 6
/** 卡号/账号后缀参与比对的最小位数 */
export const MIN_CARD_SUFFIX = 4

export type MaskCompareResult = 'match' | 'mismatch' | 'unknown'

/**
 * 卡号/账号归一化：全角数字转半角，去掉空格与常见分隔符，统一脱敏符为 `*`。
 * 只保留数字与 `*`，其余字符（含 OCR 误识的标点）直接丢弃。
 */
export function normalizeMaskedNumber(input: string): string {
  return String(input ?? '')
    .replace(/[\uFF10-\uFF19]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[＊xX×]/g, '*')
    .replace(/[^\d*]/g, '')
}

/** 脱敏值拆分：首段数字（prefix）、是否含脱敏符、尾段数字（suffix） */
export interface MaskedParts {
  prefix: string
  suffix: string
  masked: boolean
  /** 可见数字总位数 */
  visibleDigits: number
}

export function splitMasked(input: string): MaskedParts {
  const value = normalizeMaskedNumber(input)
  const digits = value.replace(/\*/g, '')
  const hasMask = value.includes('*')
  if (!hasMask) {
    return { prefix: digits, suffix: digits, masked: false, visibleDigits: digits.length }
  }
  const start = value.search(/\d/)
  let prefix = ''
  if (start >= 0) {
    const matched = value.slice(start).match(/^\d+/)
    prefix = matched ? matched[0] : ''
  }
  const end = value.search(/\d(?=\D*$)/)
  let suffix = ''
  if (end >= 0) {
    const tail = value.slice(0, end + 1)
    const matched = tail.match(/\d+$/)
    suffix = matched ? matched[0] : ''
  }
  return { prefix, suffix, masked: true, visibleDigits: digits.length }
}

/**
 * 前缀一致性：短的一侧必须是长的一侧的前缀。
 * 额外容忍 1 位「粘连噪声」：OCR 常把序号列与账号列并进同一单元格，
 * 导致账号前面多出 1 位数字（真实样本 `4` + `88880790****2072`），
 * 因此允许长侧跳过首位后仍匹配。粘连超过 1 位时不做容错，宁可转人工。
 */
function prefixCompatible(a: string, b: string): boolean {
  const short = a.length <= b.length ? a : b
  const long = a.length <= b.length ? b : a
  if (long.startsWith(short)) return true
  // 粘连容错：仅在长度相差 1 位时启用，避免放宽后误并两个不同账号
  return long.length === short.length + 1 && long.slice(1).startsWith(short)
}

function suffixCompatible(a: string, b: string): boolean {
  const short = a.length <= b.length ? a : b
  const long = a.length <= b.length ? b : a
  return long.endsWith(short)
}

/**
 * 脱敏卡号/账号比对。任一侧为空返回 unknown（库内没有可比对数据时不能判为不一致）。
 *
 * 可见段不足最小位数时「不参与判定」而不是判为矛盾：
 * `12**34` 这种极短可见段既不能证明相同，也不能证明不同。
 */
export function compareMaskedNumber(a: string, b: string): MaskCompareResult {
  const pa = splitMasked(a)
  const pb = splitMasked(b)
  if (pa.visibleDigits === 0 || pb.visibleDigits === 0) return 'unknown'

  // 两侧都是明文：直接等值比较
  if (!pa.masked && !pb.masked) return pa.prefix === pb.prefix ? 'match' : 'mismatch'

  let confirmed = false
  let contradicted = false

  if (pa.prefix && pb.prefix && Math.min(pa.prefix.length, pb.prefix.length) >= MIN_CARD_PREFIX) {
    if (prefixCompatible(pa.prefix, pb.prefix)) confirmed = true
    else contradicted = true
  }
  if (pa.suffix && pb.suffix && Math.min(pa.suffix.length, pb.suffix.length) >= MIN_CARD_SUFFIX) {
    if (suffixCompatible(pa.suffix, pb.suffix)) confirmed = true
    else contradicted = true
  }

  if (contradicted) return 'mismatch'
  return confirmed ? 'match' : 'unknown'
}

/** 姓名归一化：去空白与间隔符，全角转半角不受影响（中文姓名不含数字） */
export function normalizeName(input: string): string {
  return String(input ?? '').replace(/[\s\u3000·•._-]/g, '')
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 脱敏姓名比对：`鲁*锋` 可匹配 `鲁权锋`、`鲁佳锋`；
 * 每个 `*` 代表 1~3 个被隐藏的字符（中文姓名脱敏通常隐藏 1 个字）。
 * 明文姓名走严格等值比较，不做任何模糊匹配。
 */
export function nameMaskCompatible(maskedName: string, realName: string): boolean {
  const masked = normalizeName(maskedName)
  const real = normalizeName(realName)
  if (!masked || !real) return false
  if (!masked.includes('*')) return !real.includes('*') && masked === real
  if (real.includes('*')) {
    // 两侧都脱敏：只有完全一致的脱敏串才认为相容（无法比明文时的保守结论）
    return masked === real
  }
  const pattern = masked.split('*').map(escapeRegExp).join('.{1,3}')
  return new RegExp(`^${pattern}$`).test(real)
}

/** 脱敏姓名是否包含被隐藏的字符（用于在结果里说明「按脱敏姓名比对」） */
export function isMaskedText(input: string): boolean {
  return String(input ?? '').includes('*')
}

/** 手机号前缀参与比对的最小位数 */
export const MIN_PHONE_PREFIX = 3
/** 手机号后缀参与比对的最小位数 */
export const MIN_PHONE_SUFFIX = 4

/**
 * 手机号归一化：全角转半角、脱敏符统一。
 *
 * 渠道清单里的号码常写成 `135-7621`（中间用分隔符省略，实为「135****7621」），
 * OCR 也可能把 `****` 读成分隔符。明文手机号是 11 位，位数不足且中间有分隔符时
 * 按「前缀 * 后缀」处理，否则按普通数字处理（分隔符直接丢弃）。
 */
function normalizePhoneInput(input: string): string {
  const value = String(input ?? '')
    .replace(/[\uFF10-\uFF19]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[＊xX×]/g, '*')
  const digits = value.replace(/\D/g, '')
  if (digits.length < 11 && /\d[\s-]+\d/.test(value)) {
    return value
      .replace(/[^\d*]+/g, '*')
      .replace(/\*+/g, '*')
      .replace(/^\*|\*$/g, '')
  }
  return value.replace(/[^\d*]/g, '')
}

/**
 * 二次精确查询用的可见段模式。
 *
 * 只描述「哪些字符是截图上确实可见的」：明文整值走等值查询，脱敏值按首尾可见段收窄。
 * SQL 拼装（LIKE/转义）不在这里做，保证本文件保持纯函数、可单测。
 */
export interface LookupPattern {
  /** 明文整值：应当等值匹配 */
  exact?: string
  /** 首段可见字符 */
  prefix?: string
  /** 尾段可见字符 */
  suffix?: string
}

/** 姓名查询模式：明文严格等值；脱敏按首尾可见字收窄（可见字不足 2 个返回 null，避免过宽） */
export function buildNameLookupPattern(input: string): LookupPattern | null {
  const value = normalizeName(input)
  if (!value) return null
  if (!value.includes('*')) return value.length >= 2 ? { exact: value } : null
  const parts = value.split('*').filter(Boolean)
  const prefix = parts[0] ?? ''
  const suffix = parts.length > 1 ? parts[parts.length - 1] : ''
  if (prefix.length + suffix.length < 2) return null
  return {
    ...(prefix ? { prefix } : {}),
    ...(suffix && suffix !== prefix ? { suffix } : {}),
  }
}

/** 手机号查询模式：明文且 ≥7 位走等值；可见段按前缀（≥3 位）/后缀（≥4 位）收窄 */
export function buildPhoneLookupPattern(input: string): LookupPattern | null {
  const value = normalizePhoneInput(input)
  const parts = splitMasked(value)
  if (parts.visibleDigits === 0) return null
  if (!parts.masked) return parts.visibleDigits >= 7 ? { exact: parts.prefix } : null
  const prefix = parts.prefix.length >= MIN_PHONE_PREFIX ? parts.prefix : ''
  const suffix = parts.suffix.length >= MIN_PHONE_SUFFIX ? parts.suffix : ''
  if (!prefix && !suffix) return null
  return {
    ...(prefix ? { prefix } : {}),
    ...(suffix && suffix !== prefix ? { suffix } : {}),
  }
}

/**
 * 卡号/账号/营业部查询模式：可见数字 ≥6 位才参与。
 * 明文（如营业部代码 `277576`）走等值，脱敏按前后可见段收窄；
 * 库内这些数字可能落在 fundAccount，也可能写在订单备注（`中泰[卡277576]`），由调用方决定字段。
 */
export function buildNumberLookupPattern(input: string): LookupPattern | null {
  const parts = splitMasked(input)
  if (parts.visibleDigits < MIN_CARD_PREFIX) return null
  if (!parts.masked) return { exact: parts.prefix }
  const prefix = parts.prefix.length >= MIN_CARD_PREFIX ? parts.prefix : ''
  const suffix = parts.suffix.length >= MIN_CARD_SUFFIX ? parts.suffix : ''
  if (!prefix && !suffix) return null
  return {
    ...(prefix ? { prefix } : {}),
    ...(suffix && suffix !== prefix ? { suffix } : {}),
  }
}

/**
 * 手机号比对（截图侧常是可见段：`137****0485`、`135-7621`，库内是明文 11 位）。
 *
 * 规则与卡号一致，但门槛更贴合手机号：前缀 ≥3 位、后缀 ≥4 位才参与判定；
 * 截图侧为明文且短于库内时，按「前缀或后缀一致」判定（`135-7621` → `1357621xxxx`）。
 */
export function comparePhone(screenshotPhone: string, storedPhone: string): MaskCompareResult {
  const a = splitMasked(normalizePhoneInput(screenshotPhone))
  const b = splitMasked(normalizePhoneInput(storedPhone))
  if (a.visibleDigits === 0 || b.visibleDigits === 0) return 'unknown'
  if (!a.masked && !b.masked) {
    if (a.prefix === b.prefix) return 'match'
    const short = a.prefix.length <= b.prefix.length ? a.prefix : b.prefix
    const long = a.prefix.length <= b.prefix.length ? b.prefix : a.prefix
    if (short.length >= MIN_PHONE_SUFFIX && (long.startsWith(short) || long.endsWith(short))) return 'match'
    return 'mismatch'
  }
  let confirmed = false
  let contradicted = false
  if (a.prefix && b.prefix && Math.min(a.prefix.length, b.prefix.length) >= MIN_PHONE_PREFIX) {
    if (prefixCompatible(a.prefix, b.prefix)) confirmed = true
    else contradicted = true
  }
  if (a.suffix && b.suffix && Math.min(a.suffix.length, b.suffix.length) >= MIN_PHONE_SUFFIX) {
    if (suffixCompatible(a.suffix, b.suffix)) confirmed = true
    else contradicted = true
  }
  if (contradicted) return 'mismatch'
  return confirmed ? 'match' : 'unknown'
}
