/**
 * 手机号唯一规范化（AI 获客系统内部口径）。
 *
 * 为什么必须唯一实现：promo 的 users.phoneHash 回填、lead_source.phoneHash 写入、
 * identities/lookup 查询、以及 growth 侧留资入参，全部依赖同一份规范化规则。
 * 任一侧自行 trim/补 +86，都会产生"数据看着都对、就是匹配不上"的隐性不一致，
 * 且事后无法从库里分辨某行哈希出自哪套口径（因此 keyId 是算法+规范化+密钥的联合版本）。
 *
 * 8 步顺序不可调换：
 *   1 空值 → 2 掩码 → 3 全角转半角 → 4 去零宽 → 5 去空白 → 6 去分隔符
 *   → 7 仅当剩余正好 11 位且形如手机号时剥离 +86/0086/86 → 8 终校验 ^1[3-9]\d{9}$
 *
 * 红线：掩码号必须在清洗之前判定。把 138****8000 清洗成 1388000 再哈希，
 * 会生成一个永远匹配不上的假哈希，且无法与真实哈希区分。
 */

export type NormalizeFailReason =
  | 'empty'
  | 'masked'
  | 'length'
  | 'non_digit'
  | 'not_mobile'
  | 'non_cn'

export type NormalizeResult =
  | { ok: true; value: string }
  | { ok: false; reason: NormalizeFailReason }

export const CN_MOBILE_PATTERN = /^1[3-9]\d{9}$/

export function normalizePhone(input: unknown): NormalizeResult {
  if (input === null || input === undefined) return { ok: false, reason: 'empty' }

  // 1 空值
  let s = String(input)
  if (s.trim() === '') return { ok: false, reason: 'empty' }

  // 2 掩码（半角 * 与全角 ＊）
  if (s.includes('*') || s.includes('＊')) return { ok: false, reason: 'masked' }

  // 3 全角转半角：数字、加号、括号、连字符
  s = s.replace(/[\uFF10-\uFF19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  s = s
    .replace(/\uFF0B/g, '+')
    .replace(/\uFF08/g, '(')
    .replace(/\uFF09/g, ')')
    .replace(/\uFF0D/g, '-')

  // 4 去零宽字符
  s = s.replace(/[\u200B-\u200D\uFEFF\u2060]/g, '')

  // 5 去空白（含 U+3000 全角空格）
  s = s.replace(/[\s\u3000]/g, '')

  // 6 去分隔符
  s = s.replace(/[-().·_]/g, '')

  // 7 剥离国家码：只有"剥离后正好 11 位且形如手机号"才允许，避免 861380013800 被误剥
  s = s
    .replace(/^\+86(1[3-9]\d{9})$/, '$1')
    .replace(/^0086(1[3-9]\d{9})$/, '$1')
    .replace(/^86(1[3-9]\d{9})$/, '$1')

  // 8 终校验 + reason 优先级
  if (CN_MOBILE_PATTERN.test(s)) return { ok: true, value: s }
  if (/^\+/.test(s) || /^00/.test(s)) return { ok: false, reason: 'non_cn' }
  if (/\D/.test(s)) return { ok: false, reason: 'non_digit' }
  if (s.length !== 11) return { ok: false, reason: 'length' }
  return { ok: false, reason: 'not_mobile' }
}

/** 仅保留后 4 位，用于客服核对展示；不可反推 */
export const phoneTailOf = (normalized: string): string => normalized.slice(-4)
