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
import { compareMaskedNumber, isMaskedText, nameMaskCompatible } from './mask.js'

/** 可参与匹配的佣金记录（来自 orders，已按渠道经理与删除标记过滤） */
export interface MatchableOrder {
  id: string
  productName: string
  optionLabel: string
  userName: string
  fundAccount: string
  amount: number
  status: string
  createdAt: string
}

/** 候选订单摘要最多展示条数 */
const MAX_CANDIDATES = 5
/** 关键字段：这些字段低置信时不自动勾选，必须人工核对 */
const KEY_FIELDS = ['券商名称', '客户名称']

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
export function matchRow(row: CommissionAuditRow, orders: MatchableOrder[]): CommissionAuditMatch {
  const nameMasked = isMaskedText(row.customerName)

  // 1) 券商 + 客户名称圈定候选
  const sameCustomer = orders.filter((order) => {
    if (!brokerNamesCompatible(row.brokerName, order.optionLabel)) return false
    return nameMaskCompatible(row.customerName, order.userName)
  })

  if (sameCustomer.length === 0) {
    // 券商命中但姓名不匹配：给出可解释原因，便于操作者判断是脱敏规则不同还是数据未同步
    const sameBroker = orders.filter((order) => brokerNamesCompatible(row.brokerName, order.optionLabel))
    const reason = sameBroker.length > 0
      ? `「${row.brokerKey || row.brokerName}」下有 ${sameBroker.length} 条记录，但没有客户名称匹配「${row.customerName}」的记录`
      : `本渠道佣金记录中没有券商「${row.brokerKey || row.brokerName}」`
    return {
      status: 'not_found',
      orderId: null,
      matchedFields: [],
      reason,
      candidates: sameBroker.slice(0, MAX_CANDIDATES).map(toCandidate),
      fallback: false,
    }
  }

  // 2) 已审核记录不参与自动勾选：重复上传同一张截图时这里会命中
  const pending = sameCustomer.filter((order) => order.status === 'pending')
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

  const lowKeyFields = lowConfidenceKeyFields(row)
  const lowKeyText = lowKeyFields.length > 0 ? `${lowKeyFields.join('、')}识别置信度偏低，需人工核对` : ''

  // 3) 候选唯一：账号能比对就比对，冲突即判冲突
  if (pending.length === 1) {
    const order = pending[0]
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

  // 4) 候选多条：按「账号 → 金额 → 开户日期」逐级收窄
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

  const openDate = row.openDate
  const dateMatched = openDate
    ? pending.filter((order) => order.createdAt.slice(0, 10).replace(/-/g, '') >= openDate)
    : []
  if (dateMatched.length === 1) {
    return {
      status: 'suggested',
      orderId: dateMatched[0].id,
      matchedFields: ['券商名称', '客户名称', '开户日期'],
      reason: `券商+客户名称命中 ${pending.length} 条，按「开户日期不晚于做单时间」收窄为 1 条；开户与做单未必同天，请人工确认`,
      candidates: [toCandidate(dateMatched[0])],
      fallback: true,
    }
  }

  const hasAccountInDb = pending.some((order) => order.fundAccount)
  const reason = hasAccountInDb
    ? `券商+客户名称命中 ${pending.length} 条，且账号/金额均无法唯一区分，需人工核对`
    : `券商+客户名称命中 ${pending.length} 条；库内无银行卡号与资金账号，无法区分（信息不足，需人工核对）`
  return {
    status: 'ambiguous',
    orderId: null,
    matchedFields: ['券商名称', '客户名称'],
    reason,
    candidates: pending.slice(0, MAX_CANDIDATES).map(toCandidate),
    fallback: false,
  }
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
  orders: MatchableOrder[]
): CommissionAuditPreviewRow[] {
  const preview = rows.map((row) => ({ ...row, ...matchRow(row, orders) }))

  // 续页列结构不匹配：字段可能整体错位，命中结果一律降级为「待确认」，禁止自动勾选
  for (const row of preview) {
    if (!row.structureIssue) continue
    if (row.status === 'matched') {
      row.status = 'suggested'
      row.fallback = true
    }
    row.reason = `${row.reason}；${row.structureIssue}`
  }

  // 同一订单被多行命中
  const orderHits = new Map<string, CommissionAuditPreviewRow[]>()
  for (const row of preview) {
    if (!row.orderId) continue
    const list = orderHits.get(row.orderId) ?? []
    list.push(row)
    orderHits.set(row.orderId, list)
  }
  for (const [orderId, list] of orderHits) {
    if (list.length < 2) continue
    for (const row of list) {
      row.status = 'duplicate'
      row.orderId = null
      row.reason = `同一佣金记录被本批 ${list.length} 条截图数据命中，已全部转人工（订单 ${orderId}）`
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
