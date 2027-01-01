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
import { brokerNamesCompatible, parseOrderRemark } from './broker.js'
import { isQualifiedFeedback } from './channelList.js'
import { compareMaskedNumber, comparePhone, isMaskedText, nameMaskCompatible, normalizeMaskedNumber, splitMasked } from './mask.js'
import { isUsableCustomerName } from './table.js'

/** 可参与匹配的佣金记录（来自 orders，已按渠道经理过滤） */
export interface MatchableOrder {
  id: string
  productName: string
  optionLabel: string
  userName: string
  /** 客户手机号（明文）：渠道清单只给可见段时按可见段比对 */
  userPhone?: string
  /**
   * 订单备注：里面常带券商（`中泰[卡277576]`、`3Z51国投[卡295594]`）。
   * 库内选项（optionLabel）只有产品名时，备注券商是唯一能区分同客户多条记录的字段。
   */
  remark?: string
  fundAccount: string
  amount: number
  status: string
  createdAt: string
  /** 已删除：不参与命中，只用于把「未命中」解释成「记录已被删除」 */
  deleted?: boolean
}

/** 备注里解析出的券商简称（没有券商信息时为空串） */
function orderRemarkBroker(order: MatchableOrder): string {
  return parseOrderRemark(order.remark ?? '').brokerName
}

/** 备注里解析出的卡号/营业部代码（没有时为空串） */
function orderRemarkCard(order: MatchableOrder): string {
  return parseOrderRemark(order.remark ?? '').cardNo
}

/**
 * 库内券商是否与截图券商一致：先看选项本身（券商报表场景选项就是券商名），
 * 再看备注里的券商（渠道清单场景选项是产品名，券商只写在备注里）。
 */
function orderBrokerMatches(rowBroker: string, order: MatchableOrder): boolean {
  if (!rowBroker) return false
  if (brokerNamesCompatible(rowBroker, order.optionLabel)) return true
  const remarkBroker = orderRemarkBroker(order)
  return remarkBroker !== '' && brokerNamesCompatible(rowBroker, remarkBroker)
}

/** 是否靠「备注券商」命中的（用于在结果里写明依据） */
function matchedViaRemark(rowBroker: string, order: MatchableOrder): boolean {
  if (!rowBroker || brokerNamesCompatible(rowBroker, order.optionLabel)) return false
  const remarkBroker = orderRemarkBroker(order)
  return remarkBroker !== '' && brokerNamesCompatible(rowBroker, remarkBroker)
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
  /**
   * 匹配池被上限截断时的说明（如「仅最近 2000 单」）。
   * 只用于给「未命中」补一句范围说明，绝不改变任何命中判定。
   */
  poolLimitedNote?: string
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

/**
 * 产品里的银行维度（`中行三方一拖三数据单` → `中行`，`工行三方数据单码2` → `工行`）。
 *
 * 业务事实：同一家渠道可能同时卖「中行三方」「工行三方」等多个产品，产品选项是渠道自己起的名字，
 * 只有银行是稳定可比的维度。比对时只用来排除「明显是另一家银行」的记录，取不到银行时不做任何限制。
 */
const BANK_KEYWORDS: Array<[RegExp, string]> = [
  [/中国银行|中行/, '中行'],
  [/工商银行|工行/, '工行'],
  [/建设银行|建行/, '建行'],
  [/农业银行|农行/, '农行'],
  [/邮政储蓄|邮储/, '邮储'],
  [/交通银行|交行/, '交行'],
  [/招商银行|招行/, '招行'],
  [/中信银行|中信/, '中信'],
  [/民生银行|民生/, '民生'],
  [/光大银行|光大/, '光大'],
  [/浦发银行|浦发/, '浦发'],
  [/兴业银行|兴业/, '兴业'],
  [/华夏银行|华夏/, '华夏'],
  [/广发银行|广发/, '广发'],
  [/平安银行|平安/, '平安'],
]

function bankKeyOf(text: string): string {
  const value = String(text ?? '')
  for (const [pattern, key] of BANK_KEYWORDS) {
    if (pattern.test(value)) return key
  }
  return ''
}

/**
 * 截图「卡号/营业部」与备注「[卡…]」是否一致。
 *
 * 只在两侧都是纯数字且**位数相同**时判定：渠道清单这一列可能是 6 位营业部代码，
 * 也可能被写成完整银行卡号，位数不同就无法确定是不是同一个概念，此时返回 unknown 不参与判定。
 */
function compareRemarkCard(rowCard: string, remarkCard: string): 'match' | 'mismatch' | 'unknown' {
  const left = normalizeMaskedNumber(rowCard)
  const right = normalizeMaskedNumber(remarkCard)
  if (!left || !right || left.length !== right.length) return 'unknown'
  return left === right ? 'match' : 'mismatch'
}

/** 「无数据」反馈：匹配到唯一订单后预置为驳回，而不是跳过 */
const NO_DATA_FEEDBACK = /无数据/

/** 该行的数据反馈是否为「无数据」 */
export function isNoDataFeedback(feedback: string): boolean {
  return NO_DATA_FEEDBACK.test(String(feedback ?? ''))
}

/** 行级动作优先级：同一订单被多行命中时优先由「审核通过」的行占用 */
function actionRank(row: CommissionAuditPreviewRow): number {
  if (row.status === 'matched' || row.status === 'suggested') return 0
  if (row.status === 'reject') return 1
  return 2
}

/**
 * 预览行 → 确认执行时的动作：待驳回的行执行驳回（原因来自截图「数据反馈」），其余执行通过。
 * 抽成纯函数，保证「预览里看到什么」与「确认后执行什么」用同一套判定。
 */
export function reviewActionOf(row: Pick<CommissionAuditPreviewRow, 'status' | 'rejectReason'>): {
  action: 'approve' | 'reject'
  reason?: string
} {
  if (row.status === 'reject') return { action: 'reject', reason: row.rejectReason || '无数据' }
  return { action: 'approve' }
}

/** 「未命中」统一出口：保证各处字段集合、候选上限与 fallback 口径完全一致 */
function makeNotFound(
  reason: string,
  candidates: MatchableOrder[] = [],
  matchedFields: string[] = []
): CommissionAuditMatch {
  return {
    status: 'not_found',
    orderId: null,
    matchedFields,
    reason,
    candidates: candidates.slice(0, MAX_CANDIDATES).map(toCandidate),
    fallback: false,
  }
}

/** 「冲突」统一出口：唯一候选里字段对不上时都走这里 */
function makeConflict(reason: string, candidates: MatchableOrder[]): CommissionAuditMatch {
  return {
    status: 'conflict',
    orderId: null,
    matchedFields: ['券商名称', '客户名称'],
    reason,
    candidates: candidates.map(toCandidate),
    fallback: false,
  }
}

/** 关键字段识别低置信时的提示文案（空串表示无需提示） */
function lowConfidenceText(row: CommissionAuditRow): string {
  const fields = lowConfidenceKeyFields(row)
  return fields.length > 0 ? `${fields.join('、')}识别置信度偏低，需人工核对` : ''
}

/** 开户日期时间窗：开户日期 ≥ 做单日期，且相差不超过 dateWindowDays 天 */
function withinOpenDateWindow(order: MatchableOrder, openDate: string, dateWindowDays: number): boolean {
  const gap = openDate ? dayGap(openDate, order.createdAt) : null
  return gap !== null && gap <= 0 && gap >= -dateWindowDays
}

/**
 * 步骤 0：「数据反馈」非合格 / 姓名没还原出来时不进入匹配。
 * - 「无数据」不跳过，继续匹配，匹配到唯一订单后预置为「待驳回」（驳回原因=无数据）；
 * - 「未合格 / 不合格」等其他非合格值仍然不进入审核（保持原口径，不在此擅改）。
 * - 姓名没还原出来（低分辨率截图把多行并成一行）：连「是谁」都不知道，
 *   不能按券商/产品蒙一条订单出来，必须让操作者重传清晰原图。
 */
function precheckRow(row: CommissionAuditRow): CommissionAuditMatch | null {
  const feedback = (row.feedback ?? '').trim()
  const isNoData = NO_DATA_FEEDBACK.test(feedback)
  if (feedback && !isNoData && !isQualifiedFeedback(feedback)) {
    return makeNotFound(`截图里的数据反馈为「${feedback}」，不是「合格」，不进入审核`)
  }
  if (!String(row.customerName ?? '').trim()) {
    return makeNotFound(
      '截图这一行没有还原出客户姓名（分辨率过低导致多行合并），无法匹配；请上传未压缩的原始截图后重试'
    )
  }
  return null
}

/** 券商 + 客户名称圈定的候选（已删除记录单独留作解释，绝不参与命中） */
interface BrokerScope {
  /** 券商 + 客户名称匹配到的全部记录（含已删除） */
  sameCustomerAll: MatchableOrder[]
  /** 去掉已删除记录后的候选 */
  sameCustomer: MatchableOrder[]
}

function collectBrokerScope(row: CommissionAuditRow, orders: MatchableOrder[]): BrokerScope {
  const sameCustomerAll = orders.filter(
    (order) => orderBrokerMatches(row.brokerName, order) && nameMaskCompatible(row.customerName, order.userName)
  )
  return { sameCustomerAll, sameCustomer: sameCustomerAll.filter((order) => !order.deleted) }
}

/** 渠道清单场景：按「姓名 + 手机号」比对后的命中分布 */
interface PhoneFallbackHits {
  /** 同姓名同手机号且待审核 */
  phoneHits: MatchableOrder[]
  /** 同姓名同手机号但已不是待审核：用于把「未命中」解释成「已审核过」 */
  reviewedHits: MatchableOrder[]
  /** 同姓名同手机号但属于其他银行产品 */
  bankMismatched: number
  /** 同姓名同手机号但备注券商与截图不一致 */
  brokerMismatched: number
}

function collectPhoneHits(row: CommissionAuditRow, orders: MatchableOrder[], projectBank: string): PhoneFallbackHits {
  const hits: PhoneFallbackHits = { phoneHits: [], reviewedHits: [], bankMismatched: 0, brokerMismatched: 0 }
  if (!row.phone) return hits
  for (const order of orders) {
    if (order.deleted) continue
    if (!nameMaskCompatible(row.customerName, order.userName)) continue
    if (comparePhone(row.phone, order.userPhone ?? '') !== 'match') continue
    const orderBank = bankKeyOf(`${order.optionLabel} ${order.productName}`)
    if (projectBank && orderBank && orderBank !== projectBank) {
      hits.bankMismatched += 1
      continue
    }
    // 备注里写了券商但与截图券商不是一家：不能当候选（否则会把 A 券商的单审成 B 券商）
    if (orderRemarkBroker(order) && !orderBrokerMatches(row.brokerName, order)) {
      hits.brokerMismatched += 1
      continue
    }
    if (order.status === 'pending') hits.phoneHits.push(order)
    else hits.reviewedHits.push(order)
  }
  return hits
}

/** 渠道清单场景「未命中」的原因：按「已删除 → 其他银行 → 其他券商 → 券商/姓名」逐级解释 */
function explainPhoneFallbackMiss(
  row: CommissionAuditRow,
  deletedHits: MatchableOrder[],
  sameBroker: MatchableOrder[],
  bankMismatched: number,
  brokerMismatched: number
): string {
  const brokerLabel = row.brokerKey || row.brokerName
  if (deletedHits.length > 0) {
    // 截图里有这条数据，但库内对应记录已被删除：必须说清是数据被删，而不是识别错了
    const names = deletedHits
      .slice(0, MAX_CANDIDATES)
      .map((order) => `${order.optionLabel}·${order.userName}`)
      .join('、')
    return `匹配到的记录已被删除（${names}），本渠道没有其他可审核记录；请核实是否被合并或误删`
  }
  if (bankMismatched > 0) {
    return `库内只有 ${bankMismatched} 条同名同手机号的「其他银行产品」记录，与截图项目「${row.projectName ?? ''}」不一致；请核实是否下错产品`
  }
  if (brokerMismatched > 0) {
    return `库内 ${brokerMismatched} 条同名同手机号记录的备注券商与截图券商「${brokerLabel}」不一致，已排除；请核实是否审错券商`
  }
  if (sameBroker.length === 0 && row.phone) {
    return `本渠道佣金记录中没有与「${brokerLabel}」对应的券商（选项与备注都未匹配），也没有手机号「${row.phone}」匹配的记录`
  }
  if (sameBroker.length > 0) {
    return `「${brokerLabel}」下有 ${sameBroker.length} 条记录，但没有客户名称匹配「${row.customerName}」的记录`
  }
  return `本渠道佣金记录中没有券商「${brokerLabel}」`
}

/**
 * 渠道清单场景（库内选项是产品名，没有券商维度）：
 * 不能因为「券商对不上」就判未命中，改用「姓名 + 手机号」唯一命中，
 * 姓名仍然严格按脱敏规则比对，手机号按可见段比对，不做任何放宽。
 *
 * 但库内选项里带银行（中行/工行…）时，银行是产品维度，必须一致：
 * 同一个人既有「中行三方一拖三」又有「工行三方」订单时，只按姓名 + 手机号会命中错误产品。
 */
function matchByPhoneFallback(
  row: CommissionAuditRow,
  orders: MatchableOrder[],
  sameCustomerAll: MatchableOrder[],
  options: MatchOptions
): CommissionAuditMatch {
  const projectBank = bankKeyOf(row.projectName ?? '')
  const { phoneHits, reviewedHits, bankMismatched, brokerMismatched } = collectPhoneHits(row, orders, projectBank)
  const bankNote = projectBank ? `（已限定项目为「${projectBank}」类产品）` : ''
  const bankSkipNote = bankMismatched > 0 ? `；另有 ${bankMismatched} 条同手机号记录属于其他银行产品，已排除` : ''
  const brokerSkipNote = brokerMismatched > 0 ? `；另有 ${brokerMismatched} 条同手机号记录的备注券商与截图不一致，已排除` : ''

  if (phoneHits.length === 1) {
    const order = phoneHits[0]
    return {
      status: 'matched',
      orderId: order.id,
      matchedFields: ['客户名称', '手机号'],
      reason: `库内该产品不区分券商（记录选项「${order.optionLabel}」），按客户名称 + 手机号唯一命中${bankNote}`,
      candidates: [toCandidate(order)],
      fallback: false,
    }
  }
  if (phoneHits.length > 1) {
    return {
      status: 'ambiguous',
      orderId: null,
      matchedFields: ['客户名称', '手机号'],
      reason: `库内该产品不区分券商，按客户名称 + 手机号命中 ${phoneHits.length} 条待审核记录${bankNote}；截图里的券商（${row.brokerKey || row.brokerName}）在这些记录的备注里也没有对应券商，需人工指定是哪一条${bankSkipNote}${brokerSkipNote}`,
      candidates: phoneHits.slice(0, MAX_CANDIDATES).map(toCandidate),
      fallback: false,
    }
  }
  if (reviewedHits.length > 0) {
    return {
      status: 'already_reviewed',
      orderId: null,
      matchedFields: ['客户名称', '手机号'],
      reason: `按客户名称 + 手机号命中的 ${reviewedHits.length} 条记录当前状态为「${reviewedHits[0].status}」，不是待审核；若为重复上传可忽略${bankSkipNote}${brokerSkipNote}`,
      candidates: reviewedHits.slice(0, MAX_CANDIDATES).map(toCandidate),
      fallback: false,
    }
  }

  const sameBroker = orders.filter((order) => !order.deleted && orderBrokerMatches(row.brokerName, order))
  const reason = explainPhoneFallbackMiss(row, sameCustomerAll, sameBroker, bankMismatched, brokerMismatched)
  const poolNote = options.poolLimitedNote ? `；${options.poolLimitedNote}` : ''
  return makeNotFound(`${reason}${poolNote}`, sameBroker)
}

/**
 * 同名脱敏候选多条（真实样本：吴春晓 / 吴佳晓 / 吴君 脱敏后都是「吴*晓」「吴*」）：
 * 先用开户日期在「全部候选（含已删除）」上定位——必须早于「只看待审核」判断，
 * 否则截图里属于吴佳晓（已审核）的那行会被错误地算到吴春晓（待审核）头上；
 * 全部候选都已审核时，也要说清定位到的是哪一位、哪条订单。
 * 取「开户日期与做单时间最接近」的那条，唯一命中时才据此定性；并列则返回 null 继续往下走。
 */
function locateByOpenDate(
  row: CommissionAuditRow,
  sameCustomerAll: MatchableOrder[],
  sameCustomer: MatchableOrder[],
  dateWindowDays: number
): CommissionAuditMatch | null {
  const openDate = row.openDate
  if (sameCustomerAll.length <= 1 || !openDate) return null
  const dated = sameCustomerAll
    .map((order) => ({ order, gap: dayGap(openDate, order.createdAt) }))
    .filter((item): item is { order: MatchableOrder; gap: number } =>
      item.gap !== null && item.gap <= 0 && item.gap >= -dateWindowDays
    )
  const nearest = dated.length > 0 ? Math.min(...dated.map((item) => Math.abs(item.gap))) : null
  const best = nearest === null ? [] : dated.filter((item) => Math.abs(item.gap) === nearest)
  if (best.length !== 1) return null
  const hit = best[0].order
  if (hit.deleted) {
    return makeNotFound(
      `同名脱敏客户有 ${sameCustomerAll.length} 位，按开户日期 ${openDate} 定位到「${hit.userName}」的记录（订单 ${hit.id}），该记录已被删除；请核实是否被合并或误删`,
      sameCustomer.filter((order) => order.status !== 'pending'),
      ['券商名称', '客户名称', '开户日期']
    )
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
  return null
}

/** 已审核记录不参与自动勾选：重复上传同一张截图时这里会命中 */
function classifyReviewed(sameCustomer: MatchableOrder[]): CommissionAuditMatch {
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

/** 候选唯一：账号/手机号/备注卡号能比对就比对，冲突即判冲突 */
function matchUniqueCandidate(
  row: CommissionAuditRow,
  order: MatchableOrder,
  lowKeyText: string,
  nameMasked: boolean
): CommissionAuditMatch {
  const accountCompare = compareMaskedNumber(row.marginAccount, order.fundAccount)
  if (accountCompare === 'mismatch') {
    return makeConflict(
      `保证金账号与佣金记录不一致（截图「${row.marginAccount}」/ 记录「${order.fundAccount}」），请人工核对`,
      [order]
    )
  }
  // 渠道清单带手机号/卡号时同样要校验：手机号对不上说明这条记录不是这个人的
  const phoneCompare = row.phone ? comparePhone(row.phone, order.userPhone ?? '') : 'unknown'
  if (phoneCompare === 'mismatch') {
    return makeConflict(
      `手机号与佣金记录不一致（截图「${row.phone}」/ 记录「${order.userPhone ?? ''}」），请人工核对`,
      [order]
    )
  }
  const cardCompare = compareRemarkCard(row.branchCode, orderRemarkCard(order))
  if (cardCompare === 'mismatch') {
    return makeConflict(
      `卡号/营业部与备注不一致（截图「${row.branchCode}」/ 备注「${orderRemarkCard(order)}」），请人工核对`,
      [order]
    )
  }

  const viaRemark = matchedViaRemark(row.brokerName, order)
  const matchedFields = ['券商名称', '客户名称']
  const fieldFlags: Array<[boolean, string]> = [
    [viaRemark, '备注券商'],
    [accountCompare === 'match', '保证金账号'],
    [phoneCompare === 'match', '手机号'],
    [cardCompare === 'match', '卡号'],
  ]
  for (const [hit, field] of fieldFlags) {
    if (hit) matchedFields.push(field)
  }
  const notes = [
    viaRemark ? `券商取自订单备注「${orderRemarkBroker(order)}」` : '',
    accountCompare === 'unknown' ? '库内无可用资金账号，账号未参与校验' : '',
    row.bankCardNo && !order.fundAccount ? '库内无银行卡号，卡号未参与校验' : '',
    lowKeyText,
  ].filter((note) => note !== '')
  return {
    status: lowKeyText ? 'suggested' : 'matched',
    orderId: order.id,
    matchedFields,
    reason: [`券商名称 + ${nameMasked ? '客户名称（脱敏）' : '客户名称'}唯一命中`, ...notes].join('；'),
    candidates: [toCandidate(order)],
    fallback: lowKeyText.length > 0,
  }
}

/** 同名多条且只有一个待审核：状态本身是最强区分（其余同名记录都已审核过） */
function matchSinglePending(
  row: CommissionAuditRow,
  pending: MatchableOrder[],
  sameCustomer: MatchableOrder[],
  lowKeyText: string
): CommissionAuditMatch {
  const order = pending[0]
  const accountCompare = compareMaskedNumber(row.marginAccount, order.fundAccount)
  if (accountCompare === 'mismatch') {
    return makeConflict(
      `同名脱敏客户中唯一的待审核记录是「${order.userName}」，但保证金账号不一致（截图「${row.marginAccount}」/ 记录「${order.fundAccount}」），请人工核对`,
      pending
    )
  }
  const others = sameCustomer.filter((item) => item.id !== order.id)
  const matchedFields = ['券商名称', '客户名称']
  if (accountCompare === 'match') matchedFields.push('保证金账号')
  const notes = [
    others.length > 0
      ? `另有 ${others.length} 条同名脱敏记录已审核（${others.map((item) => `${item.userName}·${item.status}`).join('、')}）；库内无银行卡号，无法按卡号区分同名客户，如定位不准请人工核对`
      : '',
    accountCompare === 'unknown' ? '库内无可用资金账号，账号未参与校验' : '',
    row.bankCardNo && !order.fundAccount ? '库内无银行卡号，卡号未参与校验' : '',
    lowKeyText,
  ].filter((note) => note !== '')
  return {
    status: lowKeyText ? 'suggested' : 'matched',
    orderId: order.id,
    matchedFields,
    reason: [`券商名称 + 客户名称（脱敏）命中，候选中唯一待审核记录为「${order.userName}」`, ...notes].join('；'),
    candidates: [toCandidate(order), ...others.slice(0, MAX_CANDIDATES - 1).map(toCandidate)],
    fallback: lowKeyText.length > 0,
  }
}

/** 仍有多个待审核候选且账号/金额/开户日期都无法区分 */
function ambiguousAcrossPending(
  row: CommissionAuditRow,
  pending: MatchableOrder[],
  dateWindowDays: number
): CommissionAuditMatch {
  const openDate = row.openDate
  const hasAccountInDb = pending.some((order) => order.fundAccount)
  const outsideWindow = openDate
    ? pending.filter((order) => !withinOpenDateWindow(order, openDate, dateWindowDays)).length
    : 0
  const windowNote =
    openDate && outsideWindow > 0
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

/** 仍有多个待审核候选：按「账号 → 金额 → 开户日期」逐级收窄 */
function narrowDownPending(
  row: CommissionAuditRow,
  pending: MatchableOrder[],
  lowKeyText: string,
  dateWindowDays: number
): CommissionAuditMatch {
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
  const amountMatched =
    rowAmount === null ? [] : pending.filter((order) => Math.abs(Number(order.amount) - rowAmount) < 0.005)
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
    ? pending.filter((order) => withinOpenDateWindow(order, openDate, dateWindowDays))
    : []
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

  return ambiguousAcrossPending(row, pending, dateWindowDays)
}

/** 步骤 1 圈定候选后的判定链：开户日期定位 → 已审核 → 唯一候选 → 唯一待审核 → 逐级收窄 */
function matchByBrokerAndName(
  row: CommissionAuditRow,
  scope: BrokerScope,
  options: MatchOptions
): CommissionAuditMatch {
  const { sameCustomerAll, sameCustomer } = scope
  const dateWindowDays = options.dateWindowDays ?? DEFAULT_OPEN_DATE_WINDOW_DAYS
  const nameMasked = isMaskedText(row.customerName)
  const lowKeyText = lowConfidenceText(row)
  const pending = sameCustomer.filter((order) => order.status === 'pending')

  const located = locateByOpenDate(row, sameCustomerAll, sameCustomer, dateWindowDays)
  if (located) return located
  if (pending.length === 0) return classifyReviewed(sameCustomer)
  if (sameCustomer.length === 1) return matchUniqueCandidate(row, sameCustomer[0], lowKeyText, nameMasked)
  if (pending.length === 1) return matchSinglePending(row, pending, sameCustomer, lowKeyText)
  return narrowDownPending(row, pending, lowKeyText, dateWindowDays)
}

/**
 * 单行匹配（不含跨行重复判定） */
export function matchRow(
  row: CommissionAuditRow,
  orders: MatchableOrder[],
  options: MatchOptions = {}
): CommissionAuditMatch {
  const prechecked = precheckRow(row)
  if (prechecked) return prechecked
  const scope = collectBrokerScope(row, orders)
  if (scope.sameCustomer.length === 0) {
    return matchByPhoneFallback(row, orders, scope.sameCustomerAll, options)
  }
  return matchByBrokerAndName(row, scope, options)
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

/**
 * 截图内同一「券商+客户+卡号/账号/手机号」指纹：出现多条说明截图重复或同一客户多单。
 * 三个身份字段都取不到时返回空串——看不清的身份不能用来判「重复」。
 */
function signatureOf(row: CommissionAuditRow): string {
  const identity = row.bankCardNo || row.marginAccount || row.phone || ''
  if (!identity) return ''
  return [row.brokerKey || row.brokerName, row.customerName, identity].join('|')
}

/** 逐行匹配成预览行（相邻列还原过的字段补一句来源说明） */
function buildPreview(
  rows: CommissionAuditRow[],
  orders: MatchableOrder[],
  options: MatchOptions
): CommissionAuditPreviewRow[] {
  return backfillCustomerNames(rows).map((row) => {
    const matched = { ...row, ...matchRow(row, orders, options) }
    if (row.recoveredFields && row.recoveredFields.length > 0) {
      matched.reason = `${matched.reason}；${row.recoveredFields.join('、')}由相邻列还原，请核对截图原文`
    }
    return matched
  })
}

/** 「无数据」→ 待驳回：只有匹配到唯一订单时才预置驳回；匹配不到就保持原状态，绝不凭空驳回 */
function applyNoDataRejections(preview: CommissionAuditPreviewRow[]): void {
  for (const row of preview) {
    if (!isNoDataFeedback(row.feedback ?? '')) continue
    if (row.status === 'matched' || row.status === 'suggested') {
      row.status = 'reject'
      row.rejectReason = '无数据'
      row.fallback = false
      row.reason = `数据反馈为「无数据」，确认后将驳回该佣金记录（订单 ${row.orderId}）；驳回原因：无数据`
    } else if (row.status !== 'already_reviewed' && row.status !== 'duplicate') {
      row.reason = `${row.reason}；该行数据反馈为「无数据」，但没有匹配到唯一订单，未预置驳回`
    }
  }
}

/** 续页列结构不匹配：字段可能整体错位，命中结果一律降级为「待确认」，禁止自动勾选 */
function applyStructureIssueDowngrade(preview: CommissionAuditPreviewRow[]): void {
  for (const row of preview) {
    if (!row.structureIssue) continue
    if (row.status === 'matched') {
      row.status = 'suggested'
      row.fallback = true
    }
    row.reason = `${row.reason}；${row.structureIssue}`
  }
}

/**
 * 同一订单被多行命中：同一客户在同一券商常有多个账户（截图里两行账号不同但客户相同），
 * 而库内该客户该券商只有一条待审核记录。这条记录只能审核一次，若整组都转人工，
 * 这条待审核记录就永远审不掉（真实反馈：中国银河证券·吴春晓 卡在两行之间）。
 * 处理：保留一条「主命中」正常审核，其余标为重复并说明去向，由人工决定是否需要拆单。
 */
function markCrossRowDuplicates(preview: CommissionAuditPreviewRow[]): void {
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
      (a, b) => actionRank(a) - actionRank(b) || gapOf(a) - gapOf(b) || a.imageIndex - b.imageIndex || a.rowIndex - b.rowIndex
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
}

/** 截图内重复数据（同一券商+客户+卡号出现多次） */
function markSignatureDuplicates(preview: CommissionAuditPreviewRow[]): void {
  const signatureHits = new Map<string, CommissionAuditPreviewRow[]>()
  for (const row of preview) {
    // duplicate 已由上一轮解释，不再覆盖文案
    if (row.status === 'duplicate') continue
    const key = signatureOf(row)
    if (!key) continue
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
  const preview = buildPreview(rows, orders, options)
  applyNoDataRejections(preview)
  applyStructureIssueDowngrade(preview)
  markCrossRowDuplicates(preview)
  markSignatureDuplicates(preview)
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
    reject: 0,
  }
  for (const row of rows) {
    if (row.status === 'matched') summary.matched += 1
    else if (row.status === 'suggested') summary.suggested += 1
    else if (row.status === 'ambiguous') summary.ambiguous += 1
    else if (row.status === 'conflict') summary.conflict += 1
    else if (row.status === 'not_found') summary.notFound += 1
    else if (row.status === 'already_reviewed') summary.alreadyReviewed += 1
    else if (row.status === 'duplicate') summary.duplicate += 1
    else if (row.status === 'reject') summary.reject += 1
  }
  return summary
}
