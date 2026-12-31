/**
 * 佣金审单：券商名称归一化与比对（纯函数）
 *
 * 报表里的券商名列是工商全称（`国投证券股份有限公司`、`中国银河证券股份有限公司`），
 * 佣金记录的选项是短名（`国投证券`、`银河证券`）。这里只做「等值 + 前缀/后缀包含」
 * 这类可解释的比对，不做模糊相似度打分，避免把两家不同券商错并成一家。
 */

/** 工商主体后缀：从长到短匹配，先命中先截断（不含「证券」二字，避免把券商主体名截掉） */
const COMPANY_SUFFIXES = [
  '股份有限公司',
  '有限责任公司',
  '有限公司',
  '集团有限公司',
] as const

/** 券商名比对的最短有效长度：低于 4 个字（如「证券」）不参与包含判定，防止全表互撞 */
const MIN_BROKER_LENGTH = 4

/** 去掉工商主体后缀（`国投证券股份有限公司` → `国投证券`） */
export function normalizeBrokerName(input: string): string {
  let name = String(input ?? '').replace(/[\s\u3000]/g, '')
  for (const suffix of COMPANY_SUFFIXES) {
    if (name.endsWith(suffix) && name.length > suffix.length) {
      name = name.slice(0, -suffix.length)
      break
    }
  }
  return name
}

/** 去掉地域前缀「中国」（`中国银河证券` → `银河证券`），用于与库内短名对齐 */
export function stripChinaPrefix(input: string): string {
  return input.startsWith('中国') && input.length > MIN_BROKER_LENGTH ? input.slice(2) : input
}

/**
 * 券商名是否指同一家：
 * - 归一化后等值；
 * - 或一方是另一方的前缀/后缀（≥4 字），覆盖「银河证券 / 中国银河证券」
 *   与「国泰海通证券 / 国泰海通证券湖南长沙…营业部」这类报表写法差异。
 */
export function brokerNamesCompatible(rawA: string, rawB: string): boolean {
  // 先按简称/网点前缀展开，让渠道清单的「中泰」「3251国投」能与「中泰证券」对齐
  const left = expandBrokerAlias(rawA)
  const right = expandBrokerAlias(rawB)
  if (!left || !right) return false
  const variants = (value: string): string[] => {
    const stripped = stripChinaPrefix(value)
    return stripped === value ? [value] : [value, stripped]
  }
  for (const a of variants(left)) {
    for (const b of variants(right)) {
      if (a === b) return true
      if (a.length < MIN_BROKER_LENGTH || b.length < MIN_BROKER_LENGTH) continue
      if (a.startsWith(b) || b.startsWith(a) || a.endsWith(b) || b.endsWith(a)) return true
    }
  }
  return false
}

/**
 * 券商简称 → 规范短名。渠道清单里「证券名称」列常常只写两个字（`中泰`/`中金`/`国投`/`长江`），
 * 或带网点数字前缀（`3251国投`/`3251上海`）。这里只补齐**同一家券商的简称**，
 * 不做跨券商模糊匹配；未收录的简称保持原样（等值与包含判定仍会尝试）。
 */
const BROKER_SHORT_ALIASES: Record<string, string> = {
  中泰: '中泰证券',
  中金: '中金公司',
  国投: '国投证券',
  长江: '长江证券',
  上海: '上海证券',
  华福: '华福证券',
  东吴: '东吴证券',
  西部: '西部证券',
  国海: '国海证券',
  国都: '国都证券',
  诚通: '诚通证券',
  国信: '国信证券',
  东方: '东方证券',
  光大: '光大证券',
  中银: '中银证券',
  申万: '申万宏源',
  申万宏源: '申万宏源',
  平安: '平安证券',
  方正: '方正证券',
  华创: '华创证券',
  华鑫: '华鑫证券',
  江海: '江海证券',
}

/**
 * 去掉写法里的网点/渠道编号前缀：`3251国投` → `国投`、`3Z51国投` → `国投`、`G204平安` → `平安`。
 * 编号是字母数字混排的短串，券商名是中文，因此「开头连续的字母数字」一定是编号，不会误伤券商名。
 */
export function stripBranchPrefix(input: string): string {
  const name = String(input ?? '').replace(/[\s\u3000]/g, '')
  return name.replace(/^[0-9A-Za-z]{2,6}/, '')
}

/** 渠道清单券商简称 → 规范短名（`中泰` → `中泰证券`，`3251上海` → `上海证券`） */
export function expandBrokerAlias(input: string): string {
  const name = stripBranchPrefix(normalizeBrokerName(input))
  const alias = BROKER_SHORT_ALIASES[name]
  return alias ?? BROKER_SHORT_ALIASES[stripChinaPrefix(name)] ?? stripChinaPrefix(name)
}

/** 报表券商名 → 用于展示与库内选项比对的短名 */
export function brokerKeyOf(raw: string): string {
  const normalized = normalizeBrokerName(raw)
  return expandBrokerAlias(stripChinaPrefix(normalized))
}

/**
 * 这个值看起来是不是券商名（渠道清单的「证券名称」列只写简称，需要靠形状把它和姓名区分开）：
 * 含「证券/期货」的全称，或已收录的券商简称（含 `3251国投` 这类网点前缀写法）。
 * 未收录的简称返回 false —— 宁可判成「不是券商」，也不要为了让行解析通过而乱猜。
 */
export function isBrokerLike(raw: string): boolean {
  const name = String(raw ?? '').replace(/[\s\u3000]/g, '')
  if (!name) return false
  if (/证券|期货/.test(name)) return true
  const stripped = stripBranchPrefix(normalizeBrokerName(name))
  return Boolean(BROKER_SHORT_ALIASES[stripped])
}

/** 备注里的卡号写法：`[卡295594]`、`(卡 295594)`、`卡:295594` */
const REMARK_CARD_PATTERN = /[[【(（]?\s*卡\s*[:：]?\s*([0-9*＊xX]{4,})/

export interface RemarkInfo {
  /** 备注里解析出的券商简称（未收录的写法保持原样，解析不到为空串） */
  brokerName: string
  /** 备注里的卡号/营业部代码（解析不到为空串） */
  cardNo: string
}

/**
 * 从订单备注解析券商与卡号。
 *
 * 真实备注形如 `中泰[卡277576]`、`3Z51国投[卡295594]`、`G204平安`：
 * - 券商段 = 「卡」之前的部分，去掉 `3Z51`/`G204`/`3251` 这类编号前缀后剩下的中文；
 * - 卡号 = 「卡」后面的数字（渠道清单的「卡号/营业部」列与它是同一个值）。
 *
 * 券商段必须像券商（已收录简称或含「证券/期货」）才认，否则视为「备注里没有券商信息」，
 * 保持原有匹配行为 —— 不能把「加急」「已核对」这类备注当成券商去排除候选。
 */
export function parseOrderRemark(remark: string): RemarkInfo {
  const text = String(remark ?? '')
  const cardMatch = text.match(REMARK_CARD_PATTERN)
  const cardNo = cardMatch?.[1] ?? ''
  const brokerSegment = (cardMatch ? text.slice(0, cardMatch.index) : text).replace(/[[\]【】()（）\s\u3000]/g, '')
  const candidate = stripBranchPrefix(brokerSegment)
  return { brokerName: isBrokerLike(candidate) ? candidate : '', cardNo }
}
