/**
 * options 变更计划：同编号产品的「换文件」是原地替换，不新建产品。
 *
 * 选项匹配优先级：
 * 1) label 完全一致（同一文件名重复导入）；
 * 2) 产品名一致且编号一致（新格式「产品名-编号」下，多选项靠编号区分卡种）；
 * 3) 忽略日期前缀/编号/「数据」段后的产品名唯一一致（12.19-…-12299 → 财通…-12299）；
 * 4) 产品仅有一个选项时直接替换（同编号产品只对应一个资料文件）；
 * 5) 其余情况追加新选项，避免覆盖其它卡种的链接。
 */
import type { ProductOption } from '@promo/shared'
import { optionMatchKey, parseDocxTitle } from './title.js'

function normalizeLabel(input: string): string {
  return String(input ?? '').trim()
}

/** 现有选项中的链接集合（用于判断文件是否变化） */
export function collectLinks(options: ProductOption[] | undefined): string[] {
  return (options ?? [])
    .map((option) => String(option.redirectUrl ?? '').trim())
    .filter(Boolean)
}

/** 计算换文件后的 options；link 为空表示未识别到二维码，保持原样 */
export function planOptions(
  existing: ProductOption[] | undefined,
  label: string,
  link: string
): ProductOption[] {
  const options = (existing ?? []).map((option) => ({ ...option }))
  const nextLabel = normalizeLabel(label)
  const nextLink = String(link ?? '').trim()
  if (!nextLink) return options

  const key = optionMatchKey(nextLabel)
  const nextOrderNo = parseDocxTitle(nextLabel).orderNo

  const byLabel = options.find((option) => normalizeLabel(option.label) === nextLabel)
  if (byLabel) {
    byLabel.redirectUrl = nextLink
    return options
  }

  const sameKey = key ? options.filter((option) => optionMatchKey(option.label) === key) : []
  const byOrderNo = nextOrderNo
    ? sameKey.find((option) => parseDocxTitle(option.label).orderNo === nextOrderNo)
    : undefined
  if (byOrderNo) {
    byOrderNo.label = nextLabel
    byOrderNo.redirectUrl = nextLink
    return options
  }

  if (sameKey.length === 1) {
    sameKey[0].label = nextLabel
    sameKey[0].redirectUrl = nextLink
    return options
  }

  if (options.length === 1) {
    options[0].label = nextLabel
    options[0].redirectUrl = nextLink
    return options
  }

  options.push({ label: nextLabel, redirectUrl: nextLink })
  return options
}

/** options 是否与目标一致（用于提交前判断是否真的需要写库） */
export function optionsEqual(left: ProductOption[] | undefined, right: ProductOption[] | undefined): boolean {
  const serialize = (options: ProductOption[] | undefined): string =>
    JSON.stringify(
      (options ?? []).map((option) => ({
        label: normalizeLabel(option.label),
        limit: option.limit ?? '',
        redirectUrl: String(option.redirectUrl ?? '').trim(),
        compoundCode: option.compoundCode === true
      }))
    )
  return serialize(left) === serialize(right)
}
