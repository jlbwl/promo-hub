/**
 * AI 工作台：按关键词自动匹配产品分类
 *
 * 分类真实来源：product_categories 表（管理后台「分类管理」维护）。
 * 线上实际只有 5 条（排序即下列顺序，均启用），本项目按 name/value 一一对应：
 * - 综合      composite       排序 1（兜底，关键词未命中时使用）
 * - 个养加挂  geyangjiagua    排序 2
 * - 限三      limitedothree   排序 3
 * - 不限三    nolimitthree    排序 4
 * - 三方      threeparty      排序 5
 * 不区分「-数据 / -立返」这类细分变体：表里没有这些分类就不拆。
 *
 * 分组优先级（同等字段可信度下）：个养加挂 > 三方 > 不限三 > 限三。
 * 只有「限三 / 不限三」同等可信度同时命中才算冲突（户数限制互斥），其余按优先级取；
 * 关键词一个都没命中时归「综合」，不转人工。
 */

export interface CategoryOption {
  id: string
  name: string
  value: string
}

/** 参与匹配的文本片段（source 用于在预览里展示命中依据） */
export interface CategoryText {
  source: string
  text: string
  /** 字段可信度：结构列（户类型/卡种）3 > 要求列 2 > 产品名/文件名/正文 1，默认 1 */
  weight?: number
}

export type CategoryGroup = 'personal' | 'third' | 'unlimit3' | 'limit3' | 'comprehensive'

interface CategoryRule {
  group: CategoryGroup
  label: string
  keywords: string[]
  /** 库内 value（分类标识），与后台分类管理一一对应 */
  slugs: string[]
  /** value 被改过时按名称兜底 */
  nameIncludes: string[]
}

const RULES: CategoryRule[] = [
  {
    group: 'personal',
    label: '个养加挂',
    keywords: ['养老金', '加挂', '个养'],
    slugs: ['geyangjiagua'],
    nameIncludes: ['个养', '加挂']
  },
  {
    group: 'third',
    label: '三方',
    keywords: ['三方', '一拖'],
    slugs: ['threeparty'],
    nameIncludes: ['三方']
  },
  {
    group: 'unlimit3',
    label: '不限三',
    keywords: ['基金户', '不限三', '不限3', '不限制3户'],
    slugs: ['nolimitthree'],
    nameIncludes: ['不限三']
  },
  {
    group: 'limit3',
    label: '限三',
    keywords: ['限三', '双开', '限3', '限制3户'],
    slugs: ['limitedothree'],
    nameIncludes: ['限三']
  }
]

const FALLBACK_RULE: CategoryRule = {
  group: 'comprehensive',
  label: '综合',
  keywords: [],
  slugs: ['composite'],
  nameIncludes: ['综合']
}

export interface CategoryMatch {
  categoryId: string
  categoryName: string
  categoryValue: string
  group: CategoryGroup
  /** 分组中文名（限三/不限三/三方/个养加挂/综合） */
  label: string
  /** 命中的关键词 */
  hits: string[]
  /** 命中来源字段（户类型/卡种/要求列/文件名…） */
  sources: string[]
  /** 限三与不限三同时命中，需要人工确认 */
  ambiguous: boolean
  /** 是否走了「综合」兜底（关键词没命中或综合分类不存在） */
  fallback: boolean
  /** 预览展示用的可读依据 */
  reason: string
}

/** 去掉空白与常见分隔符，避免「限 三」「不 限三」这类 OCR 断字漏匹配 */
function squeeze(input: string): string {
  return String(input ?? '')
    .replace(/[\s\-_—~·，,。;；:：、/|]/g, '')
    .toLowerCase()
}

/** 「不限三」「不限制3户」里包含「限三」「限3」，匹配限三前先摘掉否定写法 */
const NEGATED_LIMIT3 = /不限[制]?[三3]户?/g

function resolveRuleCategory(
  rule: CategoryRule,
  categories: CategoryOption[]
): CategoryOption | null {
  for (const slug of rule.slugs) {
    const hit = categories.find((category) => category.value === slug)
    if (hit) return hit
  }
  for (const needle of rule.nameIncludes) {
    const hit = categories.find((category) => {
      const name = squeeze(category.name)
      if (!name.includes(needle)) return false
      // 「不限三」也包含「限三」，匹配限三分组时必须排除
      return rule.group === 'limit3' ? !name.includes('不限三') : true
    })
    if (hit) return hit
  }
  return null
}

/**
 * 解析产品分类。
 * texts 建议按「可判断程度」从高到低传：户类型/卡种 → 要求列 → 产品名/文件名 → 正文。
 */
export function resolveCategory(
  texts: CategoryText[],
  categories: CategoryOption[]
): CategoryMatch | null {
  const fields = texts
    .map((item) => ({
      source: item.source,
      text: squeeze(item.text),
      weight: item.weight ?? 1
    }))
    .filter((item) => item.text.length > 0)
  if (fields.length === 0) return null

  const hits = new Map<CategoryGroup, { keywords: Set<string>; sources: Set<string>; score: number }>()
  for (const rule of RULES) {
    for (const field of fields) {
      const scan = rule.group === 'limit3' ? field.text.replace(NEGATED_LIMIT3, '') : field.text
      for (const keyword of rule.keywords) {
        if (!scan.includes(squeeze(keyword))) continue
        const record = hits.get(rule.group) ?? { keywords: new Set<string>(), sources: new Set<string>(), score: 0 }
        record.keywords.add(keyword)
        record.sources.add(field.source)
        record.score = Math.max(record.score, field.weight)
        hits.set(rule.group, record)
      }
    }
  }

  // 只把「同样可信」的命中放在一起比：户类型命中优先于要求列/文件名里的顺带提及
  const topScore = Math.max(0, ...[...hits.values()].map((record) => record.score))
  const topGroups = RULES.filter((rule) => hits.get(rule.group)?.score === topScore).map((rule) => rule.group)

  // 「限三 / 不限三」在同等可信度下同时命中才算冲突（户数限制互斥）
  if (topGroups.includes('limit3') && topGroups.includes('unlimit3')) {
    const limitHits = [...(hits.get('limit3')?.keywords ?? [])]
    const unlimitHits = [...(hits.get('unlimit3')?.keywords ?? [])]
    return {
      categoryId: '',
      categoryName: '',
      categoryValue: '',
      group: 'limit3',
      label: '限三',
      hits: [...limitHits, ...unlimitHits],
      sources: [...new Set([...(hits.get('limit3')?.sources ?? []), ...(hits.get('unlimit3')?.sources ?? [])])],
      ambiguous: true,
      fallback: false,
      reason: `同时命中限三（${limitHits.join('、')}）与不限三（${unlimitHits.join('、')}），归类冲突，请人工确认`
    }
  }

  const chosen = RULES.find((rule) => topGroups.includes(rule.group))
  if (chosen) {
    const record = hits.get(chosen.group)
    const category = resolveRuleCategory(chosen, categories)
    if (category) {
      const others = RULES.filter((rule) => hits.has(rule.group) && rule.group !== chosen.group).map((rule) =>
        rule.label
      )
      const suffix = others.length > 0 ? `（同时提及${others.join('、')}，按字段可信度取${chosen.label}）` : ''
      return {
        categoryId: category.id,
        categoryName: category.name,
        categoryValue: category.value,
        group: chosen.group,
        label: chosen.label,
        hits: [...(record?.keywords ?? [])],
        sources: [...(record?.sources ?? [])],
        ambiguous: false,
        fallback: false,
        reason: `命中「${[...(record?.keywords ?? [])].join('、')}」（${[...(record?.sources ?? [])].join('、')}）→ ${category.name}${suffix}`
      }
    }
  }

  // 没命中关键词（或命中但库里没有对应分类）→ 归「综合」
  const fallback = resolveRuleCategory(FALLBACK_RULE, categories)
  if (!fallback) return null
  const fallbackLabel = chosen ? `命中「${chosen.label}」但库内无对应分类` : '未命中任何关键词'
  return {
    categoryId: fallback.id,
    categoryName: fallback.name,
    categoryValue: fallback.value,
    group: 'comprehensive',
    label: FALLBACK_RULE.label,
    hits: [],
    sources: [],
    ambiguous: false,
    fallback: true,
    reason: `${fallbackLabel}，归入 ${fallback.name}`
  }
}
