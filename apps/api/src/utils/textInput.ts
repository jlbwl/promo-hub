/**
 * 纯文本输入校验（P3-2）
 *
 * 对账/导出相关字段（资金账号、团队名称、下架理由）统一做长度上限与控制字符拦截，
 * 避免超长字符串写入失败或异常字符污染导出文件。
 */
export interface PlainTextOptions {
  /** 字段中文名，用于错误文案 */
  label: string
  /** 长度上限（按 trim 后的字符数计） */
  maxLength: number
  /** 是否允许空字符串（如清空团队名称） */
  allowEmpty?: boolean
}

// 控制字符（含换行、制表、DEL）：这些字符不应出现在单行文本字段中
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/

/**
 * 校验纯文本输入
 * @returns 错误文案；通过校验返回 null
 */
export function validatePlainText(value: unknown, options: PlainTextOptions): string | null {
  if (typeof value !== 'string') {
    return `${options.label}格式不正确`
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return options.allowEmpty ? null : `请输入${options.label}`
  }
  if (CONTROL_CHARS.test(trimmed)) {
    return `${options.label}包含非法字符`
  }
  if (trimmed.length > options.maxLength) {
    return `${options.label}不能超过 ${options.maxLength} 个字符`
  }
  return null
}
