/**
 * 排单序号文本：①②③… 与产品卡片上的序号共用同一套编号，
 * 超过 20 个（圈号字符只有 ①–⑳）退回普通数字。
 */
const CIRCLED_INDEX = [
  '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩',
  '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳',
]

/** position 为 1 起的队列位次 */
export function formatQueueIndex(position: number): string {
  if (!Number.isInteger(position) || position < 1) return ''
  return CIRCLED_INDEX[position - 1] ?? String(position)
}
