/**
 * 无编号渠道：价格单行 ↔ 资料文件匹配（纯函数，无 IO）
 *
 * 真实样本特征（见 12.26-12.27 排单计划截图与两份资料）：
 * - 价格单没有订单编号，只有「券商 / 户类型 / 卡种 / 单价 / 要求」；
 * - 文件名里也没有编号，只有「日期 + 券商 + 户类型 + 卡种 + 人工注释」，
 *   例如「11.26中泰限三任意卡-手填可搭配三方.docx---签约投顾(19).docx」；
 * - 文件名里的注释（手填/可搭配三方/签约投顾）是价格单「要求」列的子集，会随批次变化。
 *
 * 因此匹配键只能由「券商 + 卡种」这类稳定字段构成：
 * 1) 券商硬门禁：正文/文件名识别不出券商直接不匹配；
 * 2) 卡种硬过滤：文件提到的是别的卡种、又没提本行卡种，直接排除该行；
 * 3) 户类型（限制3户/不限三/基金户/面签）是软信号——价格单里同一列既可能写户数
 *    限制也可能写户类型（中信建投样本：文件名写「基金户」、价格单该列写「不限制3户」，
 *    「基金户」实际出现在要求列），硬绑三字段会把真样本误杀；
 * 4) 要求列的分词命中做加分，兜住「文件名比价格单多写了注释」的情况。
 */
import { normalizeCellText } from './text.js'
import type { SheetRow } from './types.js'

/** 券商后缀（比较时剥掉，让「中泰」与「中泰证券」等价） */
const BROKER_SUFFIX = /(证券|期货|股份|有限公司|有限责任)/g

/**
 * 内置券商/银行前缀词典：第三种版式（项目名称/单价/交单格式/备注）没有独立券商列，
 * 券商只能从「项目名称」前缀切出来。按长度倒序匹配，保证「中信建投」不被「中信」抢走。
 */
const BROKER_DICTIONARY = [
  '中信建投', '中信建设', '国泰君安', '申万宏源', '东方财富', '中信', '中泰', '中金', '中银', '中邮', '中航',
  '华泰', '华兴', '华福', '华林', '华源', '华西', '华安', '华宝', '华鑫', '华创',
  '国信', '国金', '国联', '国海', '国投', '国泰', '招商', '银河', '广发', '海通',
  '万联', '西南', '兴业', '建投', '财通', '东吴', '浙商', '天风', '长城', '东北',
  '平安', '东方', '光大', '民生', '方正', '长江', '山西', '太平洋', '首创', '信达',
  '英大', '渤海', '恒泰', '红塔', '西部', '财达', '大同', '世纪', '万和', '中山',
  '开源', '湘财', '江海', '东海', '工行', '建行', '农行', '中行', '交行', '邮储', '招行'
].sort((left, right) => right.length - left.length)

/** 名称前缀 → 券商（识别不出返回空串，不臆造） */
export function splitBrokerPrefix(input: string): { broker: string; rest: string } {
  const text = normalizeCellText(input)
  if (!text) return { broker: '', rest: '' }
  const broker = BROKER_DICTIONARY.find((name) => text.startsWith(name)) ?? ''
  return { broker, rest: broker ? text.slice(broker.length) : text }
}

/**
 * 高危限定尾缀：不在括号里、但足以区分同名产品的写法。
 * 「传图/传截图」这类动作词不算（同一产品不同批次叫法会变，纳入会让匹配全崩）。
 * 已被券商/户类型/卡种解释掉的尾缀会被跳过（见 extractQualifier 的 skipText）。
 */
const QUALIFIER_SUFFIXES = [
  '订阅版', '开通otc', '企业微信', '企微', '手填', '基金户', '二类户', '一类户', '一拖n',
  '养老金', '农行', '工行', '建行', '中行', '交行', '邮储', '招行'
]
const QUALIFIER_PAREN = /[（(]([^（）()]{1,24})[）)]/g

/**
 * 交单方式/结算方式词：属于「要求/备注」维度，写进括号也不是产品身份限定语。
 * 真实样本「工行三方一拖N-立返（下号短信）」的括号就是交单方式，
 * 若当成限定语会与价格单行的「一拖N」判互斥，导致整行被踢掉。
 */
const DELIVERY_WORDS = /(按文件交单|按文件|文件交单|下号短信|短信|传截图|传图|截图|立返|数据结算|出数据结果|出数据|秒下|包下号)/g

/** 括号里是纯数值说明（「入金0.01」「扣2元」）的，属于同义说明，不参与匹配 */
const NUMERIC_PAREN = /[\d.]+[\s%元]*$/

/** 限定语比较键：去空白/连字符/括号，限制↔限、新开↔开通、企业微信↔企微 归一，ASCII 小写 */
export function normalizeQualifier(input: string): string {
  return normalizeCellText(input)
    .replace(/[（）()]/g, '')
    .replace(/[\s\-_—]/g, '')
    .replace(/限制/g, '限')
    .replace(/新开/g, '开通')
    .replace(/企业微信/g, '企微')
    .toLowerCase()
}

/** 限定语里的动词前缀：「添加企微」与「企微」是同一个限定语 */
const QUALIFIER_VERB_PREFIX = /^(?:添加|加|开通|办理|支持|需要)+/

/**
 * 匹配用的限定语比较键：在 normalizeQualifier 之上再剥掉动词前缀。
 * 单独一个函数是为了不动 normalizeQualifier——它同时用于业务键与标题，
 * 改动会让老两种版式的键与历史数据对不上。
 */
export function qualifierMatchKey(input: string): string {
  const base = normalizeQualifier(input)
  if (!base) return ''
  const stripped = base.replace(QUALIFIER_VERB_PREFIX, '')
  return stripped.length >= 2 ? stripped : base
}

/**
 * 两个限定语的关系：
 * - equal：完全一致（加分）
 * - contains：一方包含另一方（「二类户」vs「二类户入金」），视为同义说明，不加分也不判冲突
 * - conflict：互不相容（「订阅版」vs「开通otc」），直接排除该行
 * - none：任一为空，不参与判定
 */
export function qualifierRelation(
  left: string,
  right: string
): 'equal' | 'contains' | 'conflict' | 'none' {
  const a = qualifierMatchKey(left)
  const b = qualifierMatchKey(right)
  if (!a || !b) return 'none'
  if (a === b) return 'equal'
  if (a.includes(b) || b.includes(a)) return 'contains'
  return 'conflict'
}

/**
 * 从产品名称/文件名里提取限定语：先取括号内容，再补高危尾缀。
 *
 * skipText 传入「券商+户类型+卡种」已解释过的文本，避免把卡种里的「建行」重复算成限定语
 * （否则第二种版式的业务键/标题都会被改写）。
 */
export function extractQualifier(input: string, skipText = ''): string {
  return qualifierParts(input, skipText).join('')
}

/** 限定语的各个组成部分（名称校验需要逐段剥离，不能只拿拼接后的整串） */
export function qualifierParts(input: string, skipText = ''): string[] {
  const text = normalizeCellText(input)
  if (!text) return []
  const lower = text.toLowerCase()
  // 券商前缀本身不是限定语（否则「工行养老金」会被拼成「工行养老金」而不是「养老金」）
  const { broker } = splitBrokerPrefix(text)
  const skipKey = normalizeQualifier(`${skipText}${broker}`)
  const found: Array<{ value: string; index: number }> = []
  const push = (value: string, index: number): void => {
    const cleaned = normalizeCellText(value).replace(/\s+/g, '')
    if (!cleaned) return
    const key = normalizeQualifier(cleaned)
    if (!key) return
    if (found.some((item) => normalizeQualifier(item.value).includes(key))) return
    found.push({ value: cleaned, index })
  }
  for (const match of text.matchAll(QUALIFIER_PAREN)) {
    const inner = match[1]
    // 括号里是纯数字/日期（如「（23）」「（10.20）」）的不算限定语
    if (/^[\d.\-/()\s]+$/.test(inner)) continue
    // 括号里是数值说明（「入金0.01」「扣2元」）：同义说明，不参与匹配
    if (NUMERIC_PAREN.test(inner.trim())) continue
    // 括号里是交单/结算方式（「下号短信」「传图」）：属于要求列，不是身份限定语
    const withoutDelivery = normalizeCellText(inner.replace(DELIVERY_WORDS, ''))
    if (normalizeQualifier(withoutDelivery).length < 2) continue
    push(withoutDelivery, match.index ?? 0)
  }
  for (const suffix of QUALIFIER_SUFFIXES) {
    const index = lower.indexOf(suffix)
    if (index < 0) continue
    if (skipKey && skipKey.includes(normalizeQualifier(suffix))) continue
    // 取原文切片而不是词典里的写法，标题保留原始大小写（一拖N / 开通OTC）
    push(text.slice(index, index + suffix.length), index)
  }
  // 按在名称里出现的先后拼，保证标题可读（建行基金户 而不是 基金户建行）
  return found.sort((left, right) => left.index - right.index).map((item) => item.value)
}

/** 户类型同义写法：价格单写「限制3户」，文件名常写「限三」 */
const LIMIT_RULES: Array<{ pattern: RegExp; value: string }> = [
  { pattern: /不限(?:制)?\s*[3三]\s*户?/, value: '不限制3户' },
  { pattern: /限(?:制)?\s*[3三]\s*户?/, value: '限制3户' },
  { pattern: /基金户|基金账户|基金/, value: '基金户' },
  { pattern: /面签/, value: '面签' },
  { pattern: /双开/, value: '双开' }
]

/** 卡种：先认「双开任意卡」「任意卡」，其余取「两字 + 卡」 */
export function normalizeCardType(input: string): string {
  const text = normalizeCellText(input)
  if (!text) return ''
  if (/双开任意卡/.test(text)) return '双开任意卡'
  if (/任意卡|任意/.test(text)) return '任意卡'
  const matched = text.match(/([\u4e00-\u9fa5]{2})卡/)
  return matched ? `${matched[1]}卡` : ''
}

/** 券商归一化：去公司后缀与空白，「中泰证券」→「中泰」 */
export function normalizeBrokerName(input: string): string {
  return normalizeCellText(input).replace(BROKER_SUFFIX, '').replace(/[\s\-_—]/g, '')
}

/** 户类型归一化；无法识别返回空串（未知写法不臆造，避免不同行被错误合并） */
export function normalizeLimitType(input: string): string {
  const text = normalizeCellText(input)
  if (!text) return ''
  for (const rule of LIMIT_RULES) {
    if (rule.pattern.test(text)) return rule.value
  }
  return ''
}

/** 无编号渠道数据单的产品后缀（与原有渠道「xxx-数据」的叫法保持一致） */
export const POSITIONAL_TITLE_SUFFIX = '-数据'
/** 立返单的产品后缀：价格单或资料文件名含「立返」时用「xxx-立返」 */
export const POSITIONAL_REBATE_TITLE_SUFFIX = '-立返'
/** 立返单标识：价格单行或资料文件名含「立返」字样 */
const REBATE_MARKER = /立返/
/** 与其它渠道经理重名时依次替换的标识符（替换掉 -数据 / -立返 前的连字符） */
export const TITLE_SEPARATORS = ['~', '!', '#'] as const

/**
 * 是否立返单：价格单行文本（名称/要求/结算方式）或资料文件名任一含「立返」。
 * 立返单标题后缀用「-立返」，其余仍按数据单「-数据」兜底。
 */
export function isRebateOrder(...texts: Array<string | null | undefined>): boolean {
  return texts.some((text) => REBATE_MARKER.test(String(text ?? '')))
}

/**
 * 无编号渠道的产品标题：券商 + 户类型 + 卡种 + 后缀，中间不加连字符。
 * 例：中泰 + 限制3户 + 任意卡 → 「中泰限制3户任意卡-数据」
 * 有限定语时并入括号，避免同组内两行撞名后被误改名成「~数据」：
 * 中泰 + 限制3户 + 订阅版农行 → 「中泰限制3户（订阅版农行）-数据」
 *
 * 后缀按单型区分：价格单行或资料文件名含「立返」→「-立返」，其余按数据单「-数据」兜底。
 * extraText 传入资料文件名等价格单以外的线索（服务层按分组传入）。
 */
export function positionalTitle(
  row: Pick<SheetRow, 'broker' | 'limitType' | 'cardType' | 'qualifier'> &
    Partial<Pick<SheetRow, 'rawName' | 'productName' | 'requirement' | 'settlement'>>,
  extraText = ''
): string {
  const parts = [
    normalizeBrokerName(row.broker ?? ''),
    normalizeLimitType(row.limitType ?? ''),
    normalizeCardType(row.cardType ?? '')
  ].filter(Boolean)
  const qualifier = normalizeCellText(row.qualifier ?? '')
  const stem = qualifier ? `${parts.join('')}（${qualifier}）` : parts.join('')
  const rebate = isRebateOrder(
    row.rawName,
    row.productName,
    row.requirement,
    row.settlement,
    row.qualifier,
    extraText
  )
  return `${stem}${rebate ? POSITIONAL_REBATE_TITLE_SUFFIX : POSITIONAL_TITLE_SUFFIX}`
}

/**
 * 全局重名规避（提交前算好，不靠撞 409 重试）。
 *
 * 本渠道经理自己的同名产品由调用方先认领（归为同一产品，改名无意义），
 * 这里只处理「标题被其它渠道经理占用」：按 ~ ! # 依次替换后缀前的连字符，
 * 后缀跟随原标题（数据单换「~数据」、立返单换「~立返」），
 * 三个都用完仍冲突时再追加序号，仍冲突返回 null 由调用方转人工。
 */
export function allocatePositionalTitle(
  base: string,
  isTaken: (candidate: string) => boolean
): string | null {
  if (!isTaken(base)) return base
  const suffix = base.endsWith(POSITIONAL_REBATE_TITLE_SUFFIX) ? '立返' : '数据'
  const tail = `-${suffix}`
  const stem = base.endsWith(tail) ? base.slice(0, -tail.length) : base
  for (const separator of TITLE_SEPARATORS) {
    const candidate = `${stem}${separator}${suffix}`
    if (!isTaken(candidate)) return candidate
  }
  for (let index = 2; index <= 9; index += 1) {
    for (const separator of TITLE_SEPARATORS) {
      const candidate = `${stem}${separator}${index}${suffix}`
      if (!isTaken(candidate)) return candidate
    }
  }
  return null
}

/**
 * 无编号渠道的业务键：券商|户类型|卡种（同一产品跨批次稳定）。
 * 限定语非空时追加第四段：「券商|户类型|卡种|限定语」——同一券商同一户型同一卡种下
 * 常有多行不同产品（中泰不限三任意卡（订阅版）vs（开通otc）），三段键会把它们合并。
 * 限定语为空时仍返回三段，保证第二种版式的键与历史数据一字不差。
 */
export function positionalBusinessKey(
  row: Pick<SheetRow, 'broker' | 'limitType' | 'cardType' | 'qualifier'>
): string {
  const base = [
    normalizeBrokerName(row.broker ?? ''),
    normalizeLimitType(row.limitType ?? ''),
    normalizeCardType(row.cardType ?? '')
  ].join('|')
  const qualifier = normalizeQualifier(row.qualifier ?? '')
  return qualifier ? `${base}|${qualifier}` : base
}

export interface MatchDicts {
  brokers: string[]
  limits: string[]
  cards: string[]
}

/** 用本轮价格表推导词典：券商/卡种/户类型都只在「本张表出现过的写法」里认 */
export function buildMatchDicts(rows: SheetRow[]): MatchDicts {
  const unique = (values: string[]): string[] =>
    Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)))
  return {
    brokers: unique(rows.map((row) => normalizeBrokerName(row.broker ?? ''))),
    limits: unique(rows.map((row) => normalizeLimitType(row.limitType ?? ''))),
    cards: unique(rows.map((row) => normalizeCardType(row.cardType ?? '')))
  }
}

/** 文本 → 业务键；识别不出券商时返回空串（老渠道产品因此不会被新键命中） */
export function businessKeyOfText(input: string, dicts: MatchDicts): string {
  const text = normalizeCellText(input).replace(/[\s\-_—]/g, '')
  if (!text) return ''
  const broker = dicts.brokers.find((item) => item && text.includes(item)) ?? ''
  if (!broker) return ''
  const limit = normalizeLimitType(text)
  const card = dicts.cards.find((item) => item && text.includes(item)) ?? ''
  const base = [broker, limit, card].join('|')
  const qualifier = normalizeQualifier(extractQualifier(text, `${broker}${limit}${card}`))
  return qualifier ? `${base}|${qualifier}` : base
}

/** 要求列分词：按标点/空白切块 */
const REQUIREMENT_SPLIT = /[，,、;；。:：\s+]+/
/** 长句用 4 字窗口兜底（「基金户任意卡可搭配三方需要登录」这类整句不会有标点） */
const WINDOW_SIZE = 4
/** 自动匹配所需的最低分与最小领先幅度 */
export const AUTO_MATCH_MIN_SCORE = 6
export const AUTO_MATCH_MIN_MARGIN = 2

export interface RowMatchCandidate {
  rowIndex: number
  score: number
  /** 该候选行的可读名称，用于提示 */
  label: string
}

export interface RowMatch {
  rowIndex: number | null
  ambiguous: boolean
  score: number
  candidates: RowMatchCandidate[]
  /** 失败时最接近的 1-3 行（忽略硬过滤后的分数排序），用于「指定为…」兜底 */
  nearMisses?: RowMatchCandidate[]
  reason: string
}

function squeeze(input: string): string {
  return normalizeCellText(input).replace(/[\s\-_—]/g, '')
}

/** 要求列被文件名/正文覆盖的块数（整块命中，或任一 4 字窗口命中），最多计 3 块 */
function requirementHits(text: string, requirement: string): number {
  const chunks = normalizeCellText(requirement)
    .split(REQUIREMENT_SPLIT)
    .map((chunk) => squeeze(chunk))
    .filter((chunk) => chunk.length >= 2)
  let hits = 0
  for (const chunk of chunks) {
    if (hits >= 3) break
    if (text.includes(chunk)) {
      hits += 1
      continue
    }
    if (chunk.length < WINDOW_SIZE) continue
    for (let start = 0; start + WINDOW_SIZE <= chunk.length; start += 1) {
      if (text.includes(chunk.slice(start, start + WINDOW_SIZE))) {
        hits += 1
        break
      }
    }
  }
  return hits
}

/**
 * 名称核心词：价格单行名称去掉券商后的部分（「华兴二类户入金」→「二类户入金」）。
 *
 * 存在的意义：像「华兴二类户入金」「工行一拖N」这类行，卡种与户类型列都是空的，
 * 只有「券商」一个维度可加分，封顶 4-5 分永远够不到阈值，但它们的名称本身
 * 就是最可靠的身份信息，必须让它参与打分。
 */
function nameCore(row: SheetRow): string {
  const broker = normalizeBrokerName(row.broker ?? '')
  const name = squeeze(row.rawName || row.productName || '')
  const core = broker && name.startsWith(broker) ? name.slice(broker.length) : name
  return core.length >= 2 ? core : ''
}

/**
 * 文档（文件名主体 + 正文首段）匹配到价格单行。
 * 返回 rowIndex=null 时由调用方转人工，reason 直接展示给经理。
 *
 * options.qualifier 是「文件名」里的限定语（括号内容+高危尾缀）。正文是通用模板
 * （真实样本正文里就写了「尤其是兴业」），因此限定语只能由调用方从文件名传入。
 */
export function matchDocToRow(
  input: string,
  rows: SheetRow[],
  options: { qualifier?: string } = {}
): RowMatch {
  const text = squeeze(input)
  const empty: RowMatch = { rowIndex: null, ambiguous: false, score: 0, candidates: [], reason: '' }
  if (!text) return { ...empty, reason: '文件名为空，无法匹配价格单' }
  if (rows.length === 0) return { ...empty, reason: '价格表未解析出任何数据行' }

  const brokers = rows.map((row) => normalizeBrokerName(row.broker ?? ''))
  const brokerHit = brokers.map((broker) => Boolean(broker) && text.includes(broker))
  if (!brokerHit.some(Boolean)) {
    return { ...empty, reason: '未能从文件名/正文识别出券商，无法匹配价格单' }
  }

  const cards = rows.map((row) => normalizeCardType(row.cardType ?? ''))
  const qualifiers = rows.map((row) => normalizeQualifier(row.qualifier ?? ''))
  const textLimit = normalizeLimitType(text)
  const docQualifier = normalizeQualifier(options.qualifier ?? '')
  const candidates: RowMatchCandidate[] = []
  /** 被硬过滤掉的行：分数照算，供「最接近」展示与失败归因 */
  const blocked: Array<{ rowIndex: number; label: string; score: number; by: 'qualifier' | 'card'; detail: string }> = []

  rows.forEach((row, index) => {
    if (!brokerHit[index]) return
    const card = cards[index]
    const limit = normalizeLimitType(row.limitType ?? '')
    const qualifier = qualifiers[index]
    const relation = qualifierRelation(docQualifier, qualifier)
    const core = nameCore(row)

    let score = 4
    if (card && text.includes(card)) score += 3
    if (limit && textLimit === limit) score += 2
    if (relation === 'equal') score += 2
    if (core && text.includes(core)) score += 2
    score += requirementHits(text, row.requirement ?? '')
    const label = positionalTitle(row)

    // 卡种冲突：正文提到的是别的卡种，却没提本行卡种 → 该行必然不是它
    if (card) {
      const conflicted = cards.some(
        (other, otherIndex) =>
          otherIndex !== index && Boolean(other) && other !== card && text.includes(other) && !text.includes(card)
      )
      if (conflicted) {
        blocked.push({ rowIndex: index, label, score, by: 'card', detail: `资料未提「${card}」` })
        return
      }
    }
    // 限定语互斥才排除：资料写「（开通otc）」、本行是「（订阅版）」→ 不参与打分；
    // 一方包含另一方（「二类户」vs「二类户入金」）按同义说明处理，不再硬踢。
    if (relation === 'conflict') {
      blocked.push({
        rowIndex: index,
        label,
        score,
        by: 'qualifier',
        detail: `资料「${normalizeCellText(options.qualifier ?? '') || '-'}」/ 表内「${row.qualifier || '-'}」`
      })
      return
    }

    candidates.push({ rowIndex: index, score, label })
  })

  /** 被硬过滤的行也参与「最接近」展示：分数照算，只是不参与自动匹配 */
  const nearMisses: RowMatchCandidate[] = [
    ...candidates,
    ...blocked.map(({ rowIndex, label, score }) => ({ rowIndex, label, score }))
  ]
    .sort((left, right) => right.score - left.score)
    .slice(0, 3)

  if (candidates.length === 0) {
    const qualifierBlocked = blocked.filter((item) => item.by === 'qualifier')
    const reason =
      qualifierBlocked.length > 0
        ? `限定语与价格单同券商行互斥（${qualifierBlocked[0].detail}），未自动归属`
        : blocked.length > 0
          ? `卡种与价格单同券商行不一致（${blocked[0].detail}），未自动归属`
          : '价格表中没有与该资料对应的产品行'
    return { ...empty, nearMisses, reason }
  }

  candidates.sort((left, right) => right.score - left.score)
  const top = candidates[0]
  if (top.score < AUTO_MATCH_MIN_SCORE) {
    return {
      rowIndex: null,
      ambiguous: false,
      score: top.score,
      candidates,
      nearMisses,
      reason: `匹配度不足（最高 ${top.score} 分，要求 ${AUTO_MATCH_MIN_SCORE} 分）`
    }
  }
  const second = candidates[1]
  if (second && top.score - second.score < AUTO_MATCH_MIN_MARGIN) {
    const labels = candidates
      .filter((item) => item.score === top.score)
      .map((item) => item.label)
      .join(' / ')
    return {
      rowIndex: null,
      ambiguous: true,
      score: top.score,
      candidates,
      nearMisses,
      reason: `同时匹配多行（${labels}），请人工确认归属`
    }
  }
  return { rowIndex: top.rowIndex, ambiguous: false, score: top.score, candidates, reason: '' }
}
