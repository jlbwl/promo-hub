/**
 * 三方信号决策矩阵：备注（停单/换资料/新增/价格变动）× 价格表行 × 库内产品状态
 *
 * 结果只描述「建议动作」与原因，不产生任何写操作；写库由提交阶段二次校验后执行。
 * 关键约束：
 * - 编号必须同时命中价格表行与 docx 文件名才允许自动执行，否则转人工；
 * - 新建产品一律落草稿；
 * - 上架产品的改价/换文件必须二次确认；下架产品更新不需要确认但要写日志（由提交阶段保证）；
 * - 管理员下架产品经理无权改动，一律转人工。
 */
import type { DecisionInput, DecisionResult, ManualCode, PositionalDecisionInput, SheetNoteType, SkipCode } from './types.js'
import { collectLinks } from './options.js'
import { applyPriceDeduction, formatPriceYuan } from './price.js'
import { optionMatchKey, parseDocxTitle } from './title.js'
import { linksEqual } from './text.js'

/** 价格变动高亮阈值：超过 50%（含上浮与下调）需二次确认 */
export const PRICE_ALERT_RATIO = 0.5

/**
 * 备注里点名的产品是否就是该库内产品。
 * 按产品名比对（忽略空白/连字符/日期/编号/「数据」段），要求完全一致，避免误下架同名卡种。
 */
export function noteNameMatchesTitle(name: string, title: string): boolean {
  const nameKey = String(name ?? '').replace(/[\s\-_]/g, '')
  const titleKey = optionMatchKey(title)
  return Boolean(nameKey && titleKey) && nameKey === titleKey
}

function priceChangePercent(oldPrice: number, newPrice: number): number | null {
  if (!Number.isFinite(oldPrice) || oldPrice <= 0) return null
  return ((newPrice - oldPrice) / oldPrice) * 100
}

function formatPercent(percent: number): string {
  const rounded = Math.round(percent * 10) / 10
  return `${rounded > 0 ? '+' : ''}${rounded}%`
}

function skip(code: SkipCode, reason: string, base: DecisionBase): DecisionResult {
  return {
    ...base,
    action: 'skip',
    code,
    reasons: [reason],
    price: null,
    priceChangePercent: null,
    priceChangeLevel: 'none',
    fileChanged: false,
    requiresPublishedConfirm: false
  }
}

function manual(code: ManualCode, reason: string, base: DecisionBase, extraWarnings: string[] = []): DecisionResult {
  return {
    ...base,
    warnings: [...base.warnings, ...extraWarnings],
    action: 'manual',
    code,
    reasons: [reason],
    price: null,
    priceChangePercent: null,
    priceChangeLevel: 'none',
    fileChanged: false,
    requiresPublishedConfirm: false
  }
}

/** 备注是否要求本条做文件替换 */
function hasNote(notes: SheetNoteType[], type: SheetNoteType): boolean {
  return notes.includes(type)
}

type DecisionBase = Pick<
  DecisionResult,
  'finalTitle' | 'titleSource' | 'warnings' | 'requiresPublishedConfirm' | 'republish' | 'priceChangePercent' | 'priceChangeLevel' | 'fileChanged'
>

export function decideItem(input: DecisionInput): DecisionResult {
  const { library, sheetRow, link } = input
  const notes = input.noteTypes
  const rawSheetPrice = sheetRow?.price ?? null
  const deducted = rawSheetPrice === null ? null : applyPriceDeduction(rawSheetPrice, input.priceDeductionCents)
  // 入库价统一按扣减后计算；扣减后 <= 0 的行不允许写库
  const sheetPrice = deducted ? deducted.value : null
  const deductionReason = (rawCents: number): string =>
    `任务 ${input.orderNo || '未知'} 扣减后单价为负数（原始 ${formatPriceYuan(rawCents)} 元，扣减 ${formatPriceYuan(input.priceDeductionCents)} 元），请检查扣减配置`
  const finalTitle = library?.title || input.parsedTitle
  const titleSource: 'library' | 'parsed' = library ? 'library' : 'parsed'
  const warnings: string[] = []
  const reasons: string[] = []

  // 标题已去掉日期/编号，只有产品名不同才提示（纯日期/编号差异属正常换批次）
  if (library && library.title !== input.parsedTitle && optionMatchKey(library.title) !== optionMatchKey(input.parsedTitle)) {
    warnings.push(`库内标题与文件名不一致，沿用库内标题「${library.title}」`)
  }
  if (sheetRow && input.productName && sheetRow.productName) {
    const left = optionMatchKey(sheetRow.productName)
    const right = optionMatchKey(input.productName)
    if (left && right && left !== right) {
      warnings.push(`编号已匹配，但名称不一致（价格表：${sheetRow.productName} / 文件：${input.productName}），请核对`)
    }
  }

  const base: DecisionBase = {
    finalTitle,
    titleSource,
    warnings,
    requiresPublishedConfirm: false,
    republish: false,
    priceChangePercent: null,
    priceChangeLevel: 'none',
    fileChanged: false
  }

  // ===== 库内无同编号产品：新建草稿 =====
  if (!library) {
    if (hasNote(notes, 'offline')) {
      return skip('SKIP_NO_PRODUCT', '库内无该编号产品，停单备注无需处理', base)
    }
    if (!sheetRow) {
      return manual('MANUAL_NO_SHEET_ROW', '价格表中未找到该编号订单，无法自动创建', base)
    }
    if (deducted !== null && deducted.cents <= 0) {
      return manual('MANUAL_PRICE_DEDUCTION_INVALID', deductionReason(deducted.rawCents), base)
    }
    if (sheetPrice === null) {
      return manual('MANUAL_PRICE_INVALID', '价格表中该订单未识别到有效单价，请人工核对', base)
    }
    if (input.titleTaken) {
      return manual('MANUAL_TITLE_CONFLICT', `标题「${finalTitle}」已被其它产品占用，请人工修改标题`, base)
    }
    reasons.push('新建草稿')
    reasons.push(
      input.priceDeductionCents > 0 && rawSheetPrice !== null
        ? `推广费 ${sheetPrice}（原始 ${rawSheetPrice} − 扣减 ${formatPriceYuan(input.priceDeductionCents)}）`
        : `推广费 ${sheetPrice}`
    )
    if (hasNote(notes, 'new')) reasons.push('价格表标记为新增')
    return {
      ...base,
      action: 'create',
      code: null,
      reasons,
      price: sheetPrice,
      priceChangePercent: null,
      priceChangeLevel: 'none'
    }
  }

  // ===== 库内已有同编号产品：改价 / 换文件 / 停单 / 跳过 / 人工 =====
  const status = String(library.status || '').toLowerCase()
  const offlineNote = hasNote(notes, 'offline')

  if (status === 'admin_offline') {
    if (offlineNote) {
      return skip('SKIP_ALREADY_OFFLINE', '产品已被管理员下架，无需再次下架', base)
    }
    return manual('MANUAL_ADMIN_OFFLINE', '产品已被管理员下架，经理无权修改', base)
  }

  if (offlineNote) {
    if (status === 'published') {
      return {
        ...base,
        action: 'offline',
        code: null,
        reasons: ['价格表标记停单：下架产品'],
        price: library.price
      }
    }
    return skip('SKIP_ALREADY_OFFLINE', '价格表标记停单，但产品当前非上架状态', base)
  }

  if (!sheetRow) {
    return manual('MANUAL_NO_SHEET_ROW', '价格表中未找到该编号订单，请人工核对价格', base)
  }
  if (deducted !== null && deducted.cents <= 0) {
    return manual('MANUAL_PRICE_DEDUCTION_INVALID', deductionReason(deducted.rawCents), base)
  }
  if (sheetPrice === null) {
    return manual('MANUAL_PRICE_INVALID', '价格表中该订单未识别到有效单价，请人工核对', base)
  }

  const priceChanged = Math.abs(sheetPrice - library.price) > 1e-6
  const percent = priceChanged ? priceChangePercent(library.price, sheetPrice) : null

  const links = collectLinks(library.options)
  // 资料是否更换看「做单链接」：编号没变、链接等价时保持不动（不刷新任何字段）
  const linkChanged = Boolean(link) && !links.some((existing) => linksEqual(existing, link))
  // 库内产品编号（标题或选项标签里的编号）；历史产品没有编号时无法比较，视为未变
  const libraryOrderNos = Array.from(
    new Set(
      [library.title, ...(library.options ?? []).map((option) => option.label)]
        .map((candidate) => parseDocxTitle(candidate).orderNo)
        .filter(Boolean)
    )
  )
  const orderNoChanged =
    Boolean(input.orderNo) && libraryOrderNos.length > 0 && !libraryOrderNos.includes(input.orderNo)
  // 「新增」备注在库内已有同编号产品时按换子产品处理（新增子产品必然带新资料）
  const fileChanged =
    orderNoChanged || linkChanged || hasNote(notes, 'file_replace') || hasNote(notes, 'new')

  if (priceChanged) {
    reasons.push(
      `${sheetPrice > library.price ? '涨价' : '降价'}：单价 ${library.price} → ${sheetPrice}${percent === null ? '' : `（${formatPercent(percent)}）`}`
    )
  }
  if (orderNoChanged) {
    reasons.push(`编号变化：${libraryOrderNos.join('/')} → ${input.orderNo}，按新编号更新资料`)
  }
  if (hasNote(notes, 'file_replace')) {
    reasons.push('价格表标记换资料：替换资料文件')
  } else if (hasNote(notes, 'new')) {
    reasons.push('价格表标记新增：库内已有同编号产品，按换子产品更新')
  } else if (linkChanged) {
    reasons.push('做单链接变化：替换资料文件')
  }

  if (!priceChanged && !fileChanged) {
    // 下架（经理自己下架）的产品被本次价格单/资料命中：应当重新上架，
    // 不能因为「价格与链接都没变」就当成无变化跳过（否则下架品永远回不来）。
    if (status === 'offline') {
      reasons.push('产品当前为下架状态：重新上架')
      return {
        ...base,
        action: 'republish',
        code: null,
        reasons,
        price: library.price,
        priceChangePercent: null,
        priceChangeLevel: 'none',
        fileChanged: false,
        republish: true
      }
    }
    return skip('SKIP_NOCHANGE', '价格与资料文件均无变化', base)
  }

  if (hasNote(notes, 'price_change') && !priceChanged) {
    warnings.push('备注标记价格变动，但价格表中单价与库内一致，请核对')
  }
  if (status === 'offline') {
    // 下架产品被更新（换子产品/改价）按业务约定恢复上架，而不是继续停留在下架态
    warnings.push('产品当前为下架状态，本次更新后将重新上架')
    reasons.push('更新后重新上架')
  }
  if (status === 'published') {
    warnings.push('产品已上架，提交前需二次确认')
  }

  const level: DecisionResult['priceChangeLevel'] =
    percent !== null && Math.abs(percent) > PRICE_ALERT_RATIO * 100 ? 'danger' : priceChanged ? 'warn' : 'none'
  if (level === 'danger') {
    warnings.push(`单价变动 ${formatPercent(percent as number)}，超过 50%，请重点核对`)
  }

  const action = priceChanged && fileChanged ? 'update_price_file' : priceChanged ? 'update_price' : 'update_file'

  return {
    ...base,
    action,
    code: null,
    reasons,
    price: sheetPrice,
    priceChangePercent: percent,
    priceChangeLevel: level,
    fileChanged,
    republish: status === 'offline',
    requiresPublishedConfirm: status === 'published'
  }
}

/**
 * 无编号渠道的决策：一个价格单行（可能挂多份资料）→ 建议动作。
 *
 * 与 decideItem 共用同一套动作语义，差异只有两处：
 * - 身份是业务键（券商|户类型|卡种）而不是订单编号；
 * - 资料可能有多份，任一份链接或份数变化都算「换资料」。
 */
export function decidePositionalItem(input: PositionalDecisionInput): DecisionResult {
  const library = input.library
  const warnings: string[] = []
  const reasons: string[] = []
  const base: DecisionBase = {
    finalTitle: library?.title || input.title,
    titleSource: library ? 'library' : 'parsed',
    warnings,
    requiresPublishedConfirm: false,
    republish: false,
    priceChangePercent: null,
    priceChangeLevel: 'none',
    fileChanged: false
  }

  if (input.priceConflict) {
    return manual('MANUAL_AMBIGUOUS_ROW', '价格表中同一产品出现多行且单价不一致，请人工确认', base)
  }

  const deducted =
    input.sheetPrice === null ? null : applyPriceDeduction(input.sheetPrice, input.priceDeductionCents)
  if (deducted !== null && deducted.cents <= 0) {
    return manual(
      'MANUAL_PRICE_DEDUCTION_INVALID',
      `产品 ${input.title || '未知'} 扣减后单价为负数（原始 ${formatPriceYuan(deducted.rawCents)} 元，扣减 ${formatPriceYuan(input.priceDeductionCents)} 元），请检查扣减配置`,
      base
    )
  }
  const sheetPrice = deducted ? deducted.value : null

  // ===== 库内无同业务键产品：新建草稿 =====
  if (!library) {
    if (sheetPrice === null) {
      return manual('MANUAL_PRICE_INVALID', '价格表中该产品未识别到有效单价，请人工核对', base)
    }
    if (input.titleTaken) {
      return manual('MANUAL_TITLE_CONFLICT', `标题「${base.finalTitle}」已被其它产品占用，请人工修改标题`, base)
    }
    reasons.push('新建草稿')
    reasons.push(
      input.priceDeductionCents > 0 && input.sheetPrice !== null
        ? `推广费 ${sheetPrice}（原始 ${input.sheetPrice} − 扣减 ${formatPriceYuan(input.priceDeductionCents)}）`
        : `推广费 ${sheetPrice}`
    )
    if (input.docCount > 1) reasons.push(`合并 ${input.docCount} 份资料为同一产品的多个选项`)
    return {
      ...base,
      action: 'create',
      code: null,
      reasons,
      price: sheetPrice,
      priceChangePercent: null,
      priceChangeLevel: 'none'
    }
  }

  const status = String(library.status || '').toLowerCase()
  if (status === 'admin_offline') {
    return manual('MANUAL_ADMIN_OFFLINE', '产品已被管理员下架，经理无权修改', base)
  }
  if (sheetPrice === null) {
    return manual('MANUAL_PRICE_INVALID', '价格表中该产品未识别到有效单价，请人工核对', base)
  }

  const priceChanged = Math.abs(sheetPrice - library.price) > 1e-6
  const percent = priceChanged ? priceChangePercent(library.price, sheetPrice) : null
  const existingLinks = collectLinks(library.options)
  const linkChanged = input.links.some(
    (link) => Boolean(link) && !existingLinks.some((existing) => linksEqual(existing, link))
  )
  const countChanged = input.docCount !== (library.options ?? []).length
  const fileChanged = linkChanged || countChanged

  if (priceChanged) {
    reasons.push(
      `${sheetPrice > library.price ? '涨价' : '降价'}：单价 ${library.price} → ${sheetPrice}${percent === null ? '' : `（${formatPercent(percent)}）`}`
    )
  }
  if (linkChanged) reasons.push('做单链接变化：替换该资料选项')
  else if (countChanged) reasons.push(`资料份数变化：${(library.options ?? []).length} → ${input.docCount}`)

  if (!priceChanged && !fileChanged) {
    // 同 decideItem：经理自己下架的产品被命中时应当重新上架，不按无变化跳过
    if (status === 'offline') {
      reasons.push('产品当前为下架状态：重新上架')
      return {
        ...base,
        action: 'republish',
        code: null,
        reasons,
        price: library.price,
        priceChangePercent: null,
        priceChangeLevel: 'none',
        fileChanged: false,
        republish: true
      }
    }
    return skip('SKIP_NOCHANGE', '价格与资料文件均无变化', base)
  }
  if (status === 'offline') {
    warnings.push('产品当前为下架状态，本次更新后将重新上架')
    reasons.push('更新后重新上架')
  }
  if (status === 'published') warnings.push('产品已上架，提交前需二次确认')

  const level: DecisionResult['priceChangeLevel'] =
    percent !== null && Math.abs(percent) > PRICE_ALERT_RATIO * 100 ? 'danger' : priceChanged ? 'warn' : 'none'
  if (level === 'danger') warnings.push(`单价变动 ${formatPercent(percent as number)}，超过 50%，请重点核对`)

  const action = priceChanged && fileChanged ? 'update_price_file' : priceChanged ? 'update_price' : 'update_file'

  return {
    ...base,
    action,
    code: null,
    reasons,
    price: sheetPrice,
    priceChangePercent: percent,
    priceChangeLevel: level,
    fileChanged,
    republish: status === 'offline',
    requiresPublishedConfirm: status === 'published'
  }
}
