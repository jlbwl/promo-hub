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
