/**
 * LIKE 模式转义（P3-1）
 *
 * 关键词搜索直接拼 `%${keyword}%` 时，用户输入的 `%` / `_` 会被 MySQL 当作通配符，
 * 既可能越界匹配，也会退化为全表扫描。统一转义后配合 SQL 中的 `ESCAPE '!'` 使用，
 * 选择 `!` 而非反斜杠作为转义符，避免受 sql_mode（NO_BACKSLASH_ESCAPES）影响。
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[!%_]/g, (ch) => `!${ch}`)
}

/** 包含匹配参数：`%keyword%`（已转义） */
export function likeContains(value: string): string {
  return `%${escapeLikePattern(value)}%`
}

/**
 * 否定前缀（P3-2）
 *
 * 产品标题里的「不限三」「不限制3户」与「限三」「限制3户」互为反义，
 * 朴素的包含匹配会让「限三」把「不限三」一起搜出来。这里统一约定：
 * 无否定前缀的关键词，匹配前先把「不 + 关键词」整段剔除。
 *
 * 反向不成立：关键词本身以「不」开头（如「不限三」）时按原样匹配，
 * 否则会把自身写法也剔除掉，永远搜不到。
 */
const NEGATION_PREFIX = '不'

/** 需要从待匹配文本中剔除的否定写法；关键词本身已带否定前缀时返回 null */
export function negatedFormOf(keyword: string): string | null {
  if (!keyword || keyword.startsWith(NEGATION_PREFIX)) return null
  return `${NEGATION_PREFIX}${keyword}`
}

/**
 * 文本内存匹配（文件存储降级链路）
 * 先剔除否定写法再判断包含，与 SQL 侧
 * `REPLACE(字段, '不<keyword>', '') LIKE '%<keyword>%'` 保持同一口径。
 */
export function matchesKeyword(text: string | null | undefined, keyword: string): boolean {
  if (!text || !keyword) return false
  const target = keyword.toLowerCase()
  const negated = negatedFormOf(keyword)
  const haystack = (negated ? text.split(negated.toLowerCase()).join('') : text).toLowerCase()
  return haystack.includes(target)
}
