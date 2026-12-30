/**
 * 佣金审单：截图明细 → 佣金记录的匹配判定（纯函数）
 *
 * 判定顺序（可解释、可回溯，不做任何「猜」）：
 * 1) 券商名称 + 客户名称（脱敏比对）→ 圈定候选；
 * 2) 候选里优先只保留「待审核」记录，已审核/已发放的记录单独提示（重复上传常见）；
 * 3) 候选唯一：能用保证金账号（库内资金账号）比对时比对，冲突则判 conflict；
 * 4) 候选多条：依次尝试
 *    - 保证金账号（最强，库内几乎为空时天然失效）
 *    - 推广费金额（仅截图含金额列时可用；本券商报表无金额列，不生效）
 *    - 开户日期 ≤ 做单时间（最弱，只作「建议」，默认不勾选）
 *    仍无法区分的判 ambiguous，并在文案里明确「信息不足，需人工核对」。
 *
 * 兜底规则的风险在 reason 里写明，前端据此展示，避免操作者误以为已核实。
 */
import type {
  CommissionAuditCandidate,
  CommissionAuditMatch,
  CommissionAuditPreviewRow,
  CommissionAuditRow,
  CommissionAuditSummary,
} from './types.js'
import { brokerNamesCompatible } from './broker.js'
import { compareMaskedNumber, isMaskedText, nameMaskCompatible, normalizeMaskedNumber, splitMasked } from './mask.js'
import { isUsableCustomerName } from './table.js'

/** 可参与匹配的佣金记录（来自 orders，已按渠道经理过滤） */
export interface MatchableOrder {
  id: string
  productName: string
  optionLabel: string
  userName: string
  fundAccount: string
  amount: number
  status: string
  createdAt: string
  /** 已删除：不参与命中，只用于把「未命中」解释成「记录已被删除」 */
  deleted?: boolean
}

/**
 * 开户日期与做单日期的默认时间窗（天）。
 *
 * 业务事实：客户做单当天的数据可能过几天才在券商报表里出合格记录，
 * 因此不能要求开户日期与做单日期同日。真实样本（建行_阿哲 57 条命中记录）的
 * 分布是「开户日期 - 做单日期 = 0 天 55 条、1 天 2 条」，默认取 3 天留出余量，
 * 可由 COMMISSION_AUDIT_DATE_WINDOW_DAYS 覆盖。
 */
export const DEFAULT_OPEN_DATE_WINDOW_DAYS = 3

export interface MatchOptions {
  /** 开户日期与做单时间允许相差的天数（越小越严） */
  dateWindowDays?: number
}

/** 候选订单摘要最多展示条数 */
const MAX_CANDIDATES = 5
/** 关键字段：这些字段低置信时不自动勾选，必须人工核对 */
const KEY_FIELDS = ['券商名称', '客户名称']

/** YYYYMMDD / YYYY-MM-DD → 当天 0 点的时间戳；无法解析返回 null */
function parseDay(value: string): number | null {
  const digits = String(value ?? '').replace(/\D/g, '')
  if (digits.length < 8) return null
  const year = Number(digits.slice(0, 4))
  const month = Number(digits.slice(4, 6))
  const day = Number(digits.slice(6, 8))
  if (!year || !month || !day) return null
  const time = Date.parse(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T00:00:00+08:00`)
  return Number.isFinite(time) ? time : null
}

/** 做单日期 - 开户日期（天）；任一缺失返回 null */
function dayGap(openDate: string, createdAt: string): number | null {
  const open = parseDay(openDate)
  const created = parseDay(createdAt)
  if (open === null || created === null) return null
  return Math.round((created - open) / 86400000)
}

function toCandidate(order: MatchableOrder): CommissionAuditCandidate {
  return {
    orderId: order.id,
    productName: order.productName,
    optionLabel: order.optionLabel,
    userName: order.userName,
    fundAccount: order.fundAccount,
    amount: order.amount,
    status: order.status,
    createdAt: order.createdAt,
  }
}

/** 关键字段（券商/客户）识别不可靠时，命中结果也不能自动勾选 */
function lowConfidenceKeyFields(row: CommissionAuditRow): string[] {
  return row.lowConfidenceFields.filter((field) => KEY_FIELDS.includes(field))
}

/** 单行匹配（不含跨行重复判定） */
export function matchRow(
  row: CommissionAuditRow,
  orders: MatchableOrder[],
  options: MatchOptions = {}
): CommissionAuditMatch {
  const nameMasked = isMaskedText(row.customerName)
  const dateWindowDays = options.dateWindowDays ?? DEFAULT_OPEN_DATE_WINDOW_DAYS

  // 1) 券商 + 客户名称圈定候选（已删除记录单独留作解释，绝不参与命中）
  const sameCustomerAll = orders.filter((order) => {
    if (!brokerNamesCompatible(row.brokerName, order.optionLabel)) return false
    return nameMaskCompatible(row.customerName, order.userName)
  })
  const sameCustomer = sameCustomerAll.filter((order) => !order.deleted)

  if (sameCustomer.length === 0) {
    const deletedHits = sameCustomerAll
    const sameBroker = orders.filter(
      (order) => !order.deleted && brokerNamesCompatible(row.brokerName, order.optionLabel)
    )
    let reason: string
    if (deletedHits.length > 0) {
      // 截图里有这条数据，但库内对应记录已被删除：必须说清是数据被删，而不是识别错了
      reason = `匹配到的记录已被删除（${deletedHits
        .slice(0, MAX_CANDIDATES)
        .map((order) => `${order.optionLabel}·${order.userName}`)
        .join('、')}），本渠道没有其他可审核记录；请核实是否被合并或误删`
    } else if (sameBroker.length > 0) {
      reason = `「${row.brokerKey || row.brokerName}」下有 ${sameBroker.length} 条记录，但没有客户名称匹配「${row.customerName}」的记录`
    } else {
      reason = `本渠道佣金记录中没有券商「${row.brokerKey || row.brokerName}」`
    }
    return {
      status: 'not_found',
      orderId: null,
      matchedFields: [],
      reason,
      candidates: sameBroker.slice(0, MAX_CANDIDATES).map(toCandidate),
      fallback: false,
    }
  }

  // 2) 同名脱敏候选多条（真实样本：吴春晓 / 吴佳晓 / 吴君 脱敏后都是「吴*晓」「吴*」）：
  //    先用开户日期在「全部候选（含已删除）」上定位——必须早于「只看待审核」判断，
  //    否则截图里属于吴佳晓（已审核）的那行会被错误地算到吴春晓（待审核）头上；
  //    全部候选都已审核时，也要说清定位到的是哪一位、哪条订单。
  //    取「开户日期与做单时间最接近」的那条，唯一命中时才据此定性；并列则继续往下走。
  const pending = sameCustomer.filter((order) => order.status === 'pending')
  const lowKeyFields = lowConfidenceKeyFields(row)
  const lowKeyText = lowKeyFields.length > 0 ? `${lowKeyFields.join('、')}识别置信度偏低，需人工核对` : ''

  const openDate = row.openDate
  // 时间窗：开户日期 ≥ 做单日期，且相差不超过 N 天（N 可配置）。
  // 只用于「收窄候选」，不作为拒绝理由——客户做单后几天才出合格记录是常态。
  const inWindow = (order: MatchableOrder): boolean => {
    const gap = openDate ? dayGap(openDate, order.createdAt) : null
    return gap !== null && gap <= 0 && gap >= -dateWindowDays
  }

  if (sameCustomerAll.length > 1 && openDate) {
    const dated = sameCustomerAll
      .map((order) => ({ order, gap: dayGap(openDate, order.createdAt) }))
      .filter((item): item is { order: MatchableOrder; gap: number } =>
        item.gap !== null && item.gap <= 0 && item.gap >= -dateWindowDays
      )
    const nearest = dated.length > 0 ? Math.min(...dated.map((item) => Math.abs(item.gap))) : null
    const best = nearest === null ? [] : dated.filter((item) => Math.abs(item.gap) === nearest)
    if (best.length === 1) {
      const hit = best[0].order
      if (hit.deleted) {
        return {
          status: 'not_found',
          orderId: null,
          matchedFields: ['券商名称', '客户名称', '开户日期'],
          reason: `同名脱敏客户有 ${sameCustomerAll.length} 位，按开户日期 ${openDate} 定位到「${hit.userName}」的记录（订单 ${hit.id}），该记录已被删除；请核实是否被合并或误删`,
          candidates: sameCustomer.filter((order) => order.status !== 'pending').slice(0, MAX_CANDIDATES).map(toCandidate),
          fallback: false,
        }
      }
      if (hit.status !== 'pending') {
        return {
          status: 'already_reviewed',
          orderId: null,
          matchedFields: ['券商名称', '客户名称', '开户日期'],
          reason: `同名脱敏客户有 ${sameCustomerAll.length} 位（${sameCustomerAll
            .map((order) => order.userName)
            .join('、')
            .slice(0, 60)}），按开户日期 ${openDate} 定位到「${hit.userName}」的记录（订单 ${hit.id}），当前状态为「${hit.status}」，不是待审核；若为重复上传可忽略`,
          candidates: sameCustomer.slice(0, MAX_CANDIDATES).map(toCandidate),
          fallback: false,
        }
      }
    }
  }

  // 3) 已审核记录不参与自动勾选：重复上传同一张截图时这里会命中
  if (pending.length === 0) {
    const latest = sameCustomer[0]
    return {
      status: 'already_reviewed',
      orderId: null,
      matchedFields: ['券商名称', '客户名称'],
      reason: `命中的记录当前状态为「${latest.status}」，不是待审核；若为重复上传可忽略`,
      candidates: sameCustomer.slice(0, MAX_CANDIDATES).map(toCandidate),
      fallback: false,
    }
  }

  // 4) 候选唯一：账号能比对就比对，冲突即判冲突
  if (sameCustomer.length === 1) {
    const order = sameCustomer[0]
    const accountCompare = compareMaskedNumber(row.marginAccount, order.fundAccount)
    if (accountCompare === 'mismatch') {
      return {
        status: 'conflict',
        orderId: null,
        matchedFields: ['券商名称', '客户名称'],
        reason: `保证金账号与佣金记录不一致（截图「${row.marginAccount}」/ 记录「${order.fundAccount}」），请人工核对`,
        candidates: [toCandidate(order)],
        fallback: false,
      }
    }
    const matchedFields = ['券商名称', '客户名称']
    if (accountCompare === 'match') matchedFields.push('保证金账号')
    const notes: string[] = []
    if (accountCompare === 'unknown') notes.push('库内无可用资金账号，账号未参与校验')
    if (row.bankCardNo && !order.fundAccount) notes.push('库内无银行卡号，卡号未参与校验')
    if (lowKeyText) notes.push(lowKeyText)
    return {
      status: lowKeyText ? 'suggested' : 'matched',
      orderId: order.id,
      matchedFields,
      reason: [`券商名称 + ${nameMasked ? '客户名称（脱敏）' : '客户名称'}唯一命中`, ...notes].join('；'),
      candidates: [toCandidate(order)],
      fallback: lowKeyText.length > 0,
    }
  }

  // 5) 同名多条且只有一个待审核：状态本身是最强区分（其余同名记录都已审核过）
  const pendingCount = pending.length
  if (pendingCount === 1) {
    const order = pending[0]
    const accountCompare = compareMaskedNumber(row.marginAccount, order.fundAccount)
    if (accountCompare === 'mismatch') {
      return {
        status: 'conflict',
        orderId: null,
        matchedFields: ['券商名称', '客户名称'],
        reason: `同名脱敏客户中唯一的待审核记录是「${order.userName}」，但保证金账号不一致（截图「${row.marginAccount}」/ 记录「${order.fundAccount}」），请人工核对`,
        candidates: pending.map(toCandidate),
        fallback: false,
      }
    }
    const others = sameCustomer.filter((item) => item.id !== order.id)
    const matchedFields = ['券商名称', '客户名称']
    if (accountCompare === 'match') matchedFields.push('保证金账号')
    const notes: string[] = []
    if (others.length > 0) {
      notes.push(
        `另有 ${others.length} 条同名脱敏记录已审核（${others.map((item) => `${item.userName}·${item.status}`).join('、')}）；库内无银行卡号，无法按卡号区分同名客户，如定位不准请人工核对`
      )
    }
    if (accountCompare === 'unknown') notes.push('库内无可用资金账号，账号未参与校验')
    if (row.bankCardNo && !order.fundAccount) notes.push('库内无银行卡号，卡号未参与校验')
    if (lowKeyText) notes.push(lowKeyText)
    return {
      status: lowKeyText ? 'suggested' : 'matched',
      orderId: order.id,
      matchedFields,
      reason: [`券商名称 + 客户名称（脱敏）命中，候选中唯一待审核记录为「${order.userName}」`, ...notes].join('；'),
      candidates: [toCandidate(order), ...others.slice(0, MAX_CANDIDATES - 1).map(toCandidate)],
      fallback: lowKeyText.length > 0,
    }
  }

  // 6) 仍有多个待审核候选：按「账号 → 金额 → 开户日期」逐级收窄
  const accountMatched = pending.filter(
    (order) => compareMaskedNumber(row.marginAccount, order.fundAccount) === 'match'
  )
  if (accountMatched.length === 1) {
    const order = accountMatched[0]
    return {
      status: lowKeyText ? 'suggested' : 'matched',
      orderId: order.id,
      matchedFields: ['券商名称', '客户名称', '保证金账号'],
      reason: [
        `券商+客户名称命中 ${pending.length} 条，按保证金账号唯一确定`,
        ...(lowKeyText ? [lowKeyText] : []),
      ].join('；'),
      candidates: [toCandidate(order)],
      fallback: lowKeyText.length > 0,
    }
  }

  const rowAmount = row.amount
  const amountMatched = rowAmount === null
    ? []
    : pending.filter((order) => Math.abs(Number(order.amount) - rowAmount) < 0.005)
  if (amountMatched.length === 1) {
    return {
      status: 'suggested',
      orderId: amountMatched[0].id,
      matchedFields: ['券商名称', '客户名称', '推广费金额'],
      reason: `券商+客户名称命中 ${pending.length} 条，按金额 ${rowAmount} 元收窄为 1 条；金额相同不代表同一人，请人工确认`,
      candidates: [toCandidate(amountMatched[0])],
      fallback: true,
    }
  }

  const dateMatched = openDate ? pending.filter(inWindow) : []
  if (dateMatched.length === 1) {
    return {
      status: 'suggested',
      orderId: dateMatched[0].id,
      matchedFields: ['券商名称', '客户名称', '开户日期'],
      reason: `券商+客户名称命中 ${pending.length} 条，按「开户日期不早于做单日期且相差 ≤ ${dateWindowDays} 天」收窄为 1 条；时间窗只用于收窄，请人工确认`,
      candidates: [toCandidate(dateMatched[0])],
      fallback: true,
    }
  }

  const hasAccountInDb = pending.some((order) => order.fundAccount)
  const outsideWindow = openDate ? pending.filter((order) => !inWindow(order)).length : 0
  const windowNote = openDate && outsideWindow > 0
    ? `；其中 ${outsideWindow} 条与开户日期相差超过 ${dateWindowDays} 天（时间窗只用于收窄，不作为拒绝理由）`
    : ''
  const reason = hasAccountInDb
    ? `券商+客户名称命中 ${pending.length} 条，且账号/金额均无法唯一区分，需人工核对${windowNote}`
    : `券商+客户名称命中 ${pending.length} 条；库内无银行卡号与资金账号，无法区分（信息不足，需人工核对）${windowNote}`
  return {
    status: 'ambiguous',
    orderId: null,
    matchedFields: ['券商名称', '客户名称'],
    reason,
    candidates: pending.slice(0, MAX_CANDIDATES).map(toCandidate),
    fallback: false,
  }
}

/** 批次内按卡号回填客户名称时，要求的最小可见位数（避免过短的可见段把两个人并成一个） */
const MIN_CARD_VISIBLE_FOR_BACKFILL = 6

/**
 * 批次内「同卡号 → 同客户」回填。
 *
 * 真实样本里会出现客户名称整格丢失（`丁`）但卡号完整的情况；同一张银行卡在
 * 同一批截图里出现多次时，这些行必然是同一位客户，用同批已成功识别的姓名回填
 * 是确定性的（且会标注「按本批同卡号回填」），不引入库外猜测。
 */
function backfillCustomerNames(rows: CommissionAuditRow[]): CommissionAuditRow[] {
  const cardToNames = new Map<string, Set<string>>()
  const cardKeyOf = (row: CommissionAuditRow): string => {
    const parts = splitMasked(row.bankCardNo)
    if (parts.visibleDigits < MIN_CARD_VISIBLE_FOR_BACKFILL) return ''
    if (parts.prefix.length < MIN_CARD_VISIBLE_FOR_BACKFILL && parts.suffix.length < MIN_CARD_VISIBLE_FOR_BACKFILL) return ''
    return normalizeMaskedNumber(row.bankCardNo)
  }
  for (const row of rows) {
    const key = cardKeyOf(row)
    if (!key || !isUsableCustomerName(row.customerName)) continue
    const set = cardToNames.get(key) ?? new Set<string>()
    set.add(row.customerName)
    cardToNames.set(key, set)
  }
  return rows.map((row) => {
    const key = cardKeyOf(row)
    const names = key ? cardToNames.get(key) : undefined
    if (!names || names.size === 0) return row
    const usable = isUsableCustomerName(row.customerName)
    // 同一张卡在本批出现多个姓名写法时（`吴*` 与 `吴佳晓`），只取最具体的一版；
    // 若仍不唯一则放弃回填，绝不猜。
    const pool = [...names].filter(
      (name) => !usable || nameMaskCompatible(row.customerName, name)
    )
    if (pool.length === 0) return row
    const maxLength = Math.max(...pool.map((name) => name.length))
    const specific = pool.filter((name) => name.length === maxLength)
    if (specific.length !== 1) return row
    const name = specific[0]
    // 已能用的姓名：只有当同卡号的姓名「更具体」时才细化（`吴*` → `吴佳晓`），
    // 避免把脱敏同名（吴*晓）误换成另一个人的明文姓名。
    if (usable && name.length <= row.customerName.length) return row
    return {
      ...row,
      customerName: name,
      lowConfidenceFields: row.lowConfidenceFields.filter((field) => field !== '客户名称'),
      recoveredFields: [...(row.recoveredFields ?? []), '客户名称'],
      warnings: [...row.warnings, `客户名称按本批同卡号数据回填为「${name}」`],
    }
  })
}

/** 截图内同一「券商+客户+卡号/账号」指纹：出现多条说明截图重复或同一客户多单 */
function signatureOf(row: CommissionAuditRow): string {
  return [row.brokerKey, row.customerName, row.bankCardNo || row.marginAccount].join('|')
}

/**
 * 批量匹配 + 跨行冲突检测。
 *
 * 跨行冲突两处：
 * - 同一佣金记录被本批多条数据命中 → 全部转人工（避免一次审批多条只对应一条基金）；
 * - 截图内出现完全相同的「券商+客户+卡号/账号」→ 提示重复，避免操作者以为有多条待审。
 */
export function matchCommissionRows(
  rows: CommissionAuditRow[],
  orders: MatchableOrder[],
  options: MatchOptions = {}
): CommissionAuditPreviewRow[] {
  const prepared = backfillCustomerNames(rows)
  const preview = prepared.map((row) => {
    const matched = { ...row, ...matchRow(row, orders, options) }
    if (row.recoveredFields && row.recoveredFields.length > 0) {
      matched.reason = `${matched.reason}；${row.recoveredFields.join('、')}由相邻列还原，请核对截图原文`
    }
    return matched
  })

  // 续页列结构不匹配：字段可能整体错位，命中结果一律降级为「待确认」，禁止自动勾选
  for (const row of preview) {
    if (!row.structureIssue) continue
    if (row.status === 'matched') {
      row.status = 'suggested'
      row.fallback = true
    }
    row.reason = `${row.reason}；${row.structureIssue}`
  }

  // 同一订单被多行命中：同一客户在同一券商常有多个账户（截图里两行账号不同但客户相同），
  // 而库内该客户该券商只有一条待审核记录。这条记录只能审核一次，若整组都转人工，
  // 这条待审核记录就永远审不掉（真实反馈：中国银河证券·吴春晓 卡在两行之间）。
  // 处理：保留一条「主命中」正常审核，其余标为重复并说明去向，由人工决定是否需要拆单。
  const orderHits = new Map<string, CommissionAuditPreviewRow[]>()
  for (const row of preview) {
    if (!row.orderId) continue
    const list = orderHits.get(row.orderId) ?? []
    list.push(row)
    orderHits.set(row.orderId, list)
  }
  for (const [orderId, list] of orderHits) {
    if (list.length < 2) continue
    // 主命中优先取「账号已校验通过」的行；否则取「开户日期与该记录做单时间最接近」的行
    // （同名脱敏客户场景下，开户日期最接近的那行才是这条记录本身的截图数据）；
    // 仍然相同则按图序/行序，保证确定性。
    const gapOf = (row: CommissionAuditPreviewRow): number => {
      const candidate = row.candidates.find((item) => item.orderId === orderId)
      if (!candidate || !row.openDate) return Number.POSITIVE_INFINITY
      const gap = dayGap(row.openDate, candidate.createdAt)
      return gap === null ? Number.POSITIVE_INFINITY : Math.abs(gap)
    }
    const verified = list.filter((row) => row.matchedFields.includes('保证金账号'))
    const sorted = [...list].sort(
      (a, b) => gapOf(a) - gapOf(b) || a.imageIndex - b.imageIndex || a.rowIndex - b.rowIndex
    )
    const primary = verified.length === 1 ? verified[0] : sorted[0]
    const others = sorted.filter((row) => row !== primary).map((row) => row.rowKey)
    primary.reason = `${primary.reason}；本批另有 ${others.length} 条同客户同券商的截图数据（${others.join('、')}），该佣金记录只审核一次，已由本行占用`
    for (const row of sorted) {
      if (row === primary) continue
      row.status = 'duplicate'
      row.orderId = null
      row.fallback = false
      row.reason = `与本批 ${primary.rowKey} 行指向同一条佣金记录（订单 ${orderId}），本批该客户只有 1 条待审核记录，已由该行审核；若这两行是不同账户需要拆单，请人工核对`
    }
  }

  // 截图内重复数据（同一券商+客户+卡号出现多次）
  const signatureHits = new Map<string, CommissionAuditPreviewRow[]>()
  for (const row of preview) {
    // duplicate 已由上一轮解释，不再覆盖文案
    if (row.status === 'duplicate') continue
    const key = signatureOf(row)
    const list = signatureHits.get(key) ?? []
    list.push(row)
    signatureHits.set(key, list)
  }
  for (const list of signatureHits.values()) {
    if (list.length < 2) continue
    for (const row of list) {
      if (row.status === 'matched' || row.status === 'suggested') {
        row.status = 'duplicate'
        row.orderId = null
        row.fallback = false
      }
      row.reason = `${row.reason}；截图内出现 ${list.length} 条相同的「券商+客户+卡号」数据，请确认是否重复上传`
    }
  }

  return preview
}

export function summarizeAuditRows(rows: CommissionAuditPreviewRow[]): CommissionAuditSummary {
  const summary: CommissionAuditSummary = {
    total: rows.length,
    matched: 0,
    suggested: 0,
    ambiguous: 0,
    conflict: 0,
    notFound: 0,
    alreadyReviewed: 0,
    duplicate: 0,
  }
  for (const row of rows) {
    if (row.status === 'matched') summary.matched += 1
    else if (row.status === 'suggested') summary.suggested += 1
    else if (row.status === 'ambiguous') summary.ambiguous += 1
    else if (row.status === 'conflict') summary.conflict += 1
    else if (row.status === 'not_found') summary.notFound += 1
    else if (row.status === 'already_reviewed') summary.alreadyReviewed += 1
    else if (row.status === 'duplicate') summary.duplicate += 1
  }
  return summary
}
