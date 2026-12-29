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
import { linksEqual } from './text.js'

function normalizeLabel(input: string): string {
  return String(input ?? '').trim()
}

/** 现有选项中的链接集合（用于判断文件是否变化） */
export function collectLinks(options: ProductOption[] | undefined): string[] {
  return (options ?? [])
    .map((option) => String(option.redirectUrl ?? '').trim())
    .filter(Boolean)
}

/** 计算换文件后的 options；link 与 scanImageUrl 都为空表示无有效入口，保持原样 */
export function planOptions(
  existing: ProductOption[] | undefined,
  label: string,
  link: string,
  scanImageUrl = ''
): ProductOption[] {
  const options = (existing ?? []).map((option) => ({ ...option }))
  const nextLabel = normalizeLabel(label)
  const nextLink = String(link ?? '').trim()
  const nextScan = String(scanImageUrl ?? '').trim()
  if (!nextLink && !nextScan) return options

  /**
   * 命中选项后写入的入口字段：一个选项只有一种入口。
   * 换成外链资料时清掉旧的扫码图、换成扫码图资料时清掉旧外链，
   * 否则旧入口会残留，用户做单后被引到上一份资料的页面。
   */
  const apply = (option: ProductOption): void => {
    option.label = nextLabel
    if (nextLink) {
      option.redirectUrl = nextLink
      delete option.scanImageUrl
    } else if (nextScan) {
      option.scanImageUrl = nextScan
      delete option.redirectUrl
    }
  }

  const key = optionMatchKey(nextLabel)
  const nextOrderNo = parseDocxTitle(nextLabel).orderNo

  const byLabel = options.find((option) => normalizeLabel(option.label) === nextLabel)
  if (byLabel) {
    apply(byLabel)
    return options
  }

  const sameKey = key ? options.filter((option) => optionMatchKey(option.label) === key) : []
  const byOrderNo = nextOrderNo
    ? sameKey.find((option) => parseDocxTitle(option.label).orderNo === nextOrderNo)
    : undefined
  if (byOrderNo) {
    apply(byOrderNo)
    return options
  }

  if (sameKey.length === 1) {
    apply(sameKey[0])
    return options
  }

  if (options.length === 1) {
    apply(options[0])
    return options
  }

  options.push({
    label: nextLabel,
    ...(nextLink ? { redirectUrl: nextLink } : {}),
    ...(nextScan ? { scanImageUrl: nextScan } : {})
  })
  return options
}

/** 无编号渠道：一行挂多份资料时的选项计划输入 */
export interface GroupOptionDoc {
  /** 资料文件名主体（作为选项名，供经理识别是哪份资料） */
  label: string
  /** 二维码链接，空串表示未识别到 */
  link: string
  /** 小程序码图片地址（没有外链时作为做单入口展示），空串表示没有 */
  scanImageUrl?: string
}

/**
 * 无编号渠道的选项计划：一份资料 = 一个选项，多份资料合并进同一个产品。
 *
 * 匹配优先级：label 完全一致 → 做单链接等价（同一份资料换了扫码入口）→
 * 份数一致时按位置替换（同一产品的资料整体刷新）。只增不删，避免误删其它卡种。
 */
export function planGroupOptions(
  existing: ProductOption[] | undefined,
  docs: GroupOptionDoc[]
): ProductOption[] {
  const options = (existing ?? []).map((option) => ({ ...option }))
  if (docs.length === 0) return options
  const sameCount = options.length === docs.length

  docs.forEach((doc, index) => {
    const label = normalizeLabel(doc.label)
    const link = String(doc.link ?? '').trim()
    const scanImageUrl = String(doc.scanImageUrl ?? '').trim()
    const target =
      (label ? options.find((option) => normalizeLabel(option.label) === label) : undefined) ??
      (link ? options.find((option) => linksEqual(String(option.redirectUrl ?? ''), link)) : undefined) ??
      (sameCount ? options[index] : undefined)
    if (target) {
      if (label) target.label = label
      // 一个选项只有一种入口：换了外链就丢掉旧扫码图，反之亦然
      if (link) {
        target.redirectUrl = link
        delete target.scanImageUrl
      } else if (scanImageUrl) {
        target.scanImageUrl = scanImageUrl
        delete target.redirectUrl
      }
      return
    }
    if (!label && !link && !scanImageUrl) return
    options.push({
      label,
      ...(link ? { redirectUrl: link } : {}),
      ...(scanImageUrl ? { scanImageUrl } : {})
    })
  })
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
        scanImageUrl: String(option.scanImageUrl ?? '').trim(),
        compoundCode: option.compoundCode === true
      }))
    )
  return serialize(left) === serialize(right)
}
