/**
 * 佣金审单：券商名称归一化与比对（纯函数）
 *
 * 报表里的券商名列是工商全称（`国投证券股份有限公司`、`中国银河证券股份有限公司`），
 * 佣金记录的选项是短名（`国投证券`、`银河证券`）。这里只做「等值 + 前缀/后缀包含」
 * 这类可解释的比对，不做模糊相似度打分，避免把两家不同券商错并成一家。
 */

/** 工商主体后缀：从长到短匹配，先命中先截断（不含「证券」二字，避免把券商主体名截掉） */
const COMPANY_SUFFIXES = [
  '股份有限公司',
  '有限责任公司',
  '有限公司',
  '集团有限公司',
] as const

/** 券商名比对的最短有效长度：低于 4 个字（如「证券」）不参与包含判定，防止全表互撞 */
const MIN_BROKER_LENGTH = 4

/** 去掉工商主体后缀（`国投证券股份有限公司` → `国投证券`） */
export function normalizeBrokerName(input: string): string {
  let name = String(input ?? '').replace(/[\s\u3000]/g, '')
  for (const suffix of COMPANY_SUFFIXES) {
    if (name.endsWith(suffix) && name.length > suffix.length) {
      name = name.slice(0, -suffix.length)
      break
    }
  }
  return name
}

/** 去掉地域前缀「中国」（`中国银河证券` → `银河证券`），用于与库内短名对齐 */
export function stripChinaPrefix(input: string): string {
  return input.startsWith('中国') && input.length > MIN_BROKER_LENGTH ? input.slice(2) : input
}

/**
 * 券商名是否指同一家：
 * - 归一化后等值；
 * - 或一方是另一方的前缀/后缀（≥4 字），覆盖「银河证券 / 中国银河证券」
 *   与「国泰海通证券 / 国泰海通证券湖南长沙…营业部」这类报表写法差异。
 */
export function brokerNamesCompatible(rawA: string, rawB: string): boolean {
  const left = normalizeBrokerName(rawA)
  const right = normalizeBrokerName(rawB)
  if (!left || !right) return false
  const variants = (value: string): string[] => {
    const stripped = stripChinaPrefix(value)
    return stripped === value ? [value] : [value, stripped]
  }
  for (const a of variants(left)) {
    for (const b of variants(right)) {
      if (a === b) return true
      if (a.length < MIN_BROKER_LENGTH || b.length < MIN_BROKER_LENGTH) continue
      if (a.startsWith(b) || b.startsWith(a) || a.endsWith(b) || b.endsWith(a)) return true
    }
  }
  return false
}

/** 报表券商名 → 用于展示与库内选项比对的短名 */
export function brokerKeyOf(raw: string): string {
  const normalized = normalizeBrokerName(raw)
  return stripChinaPrefix(normalized)
}
