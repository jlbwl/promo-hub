import { describe, expect, it } from 'vitest'
import { resolveCategory, type CategoryOption } from '../aiWorkbench/category.js'

/**
 * 与管理后台「分类管理」实际数据一致（共 5 条，按排序）：
 * 综合 composite / 个养加挂 geyangjiagua / 限三 limitedothree / 不限三 nolimitthree / 三方 threeparty
 */
const categories: CategoryOption[] = [
  { id: 'c_composite', name: '综合', value: 'composite' },
  { id: 'c_geyang', name: '个养加挂', value: 'geyangjiagua' },
  { id: 'c_limit3', name: '限三', value: 'limitedothree' },
  { id: 'c_nolimit3', name: '不限三', value: 'nolimitthree' },
  { id: 'c_third', name: '三方', value: 'threeparty' }
]

function texts(...items: Array<[string, string]>) {
  return items.map(([source, text]) => ({ source, text }))
}

describe('resolveCategory 关键词分类', () => {
  it('限三关键词 → 限三，并记录命中词与来源字段', () => {
    const match = resolveCategory(texts(['户类型', '限制3户'], ['卡种', '任意卡']), categories)
    expect(match?.categoryId).toBe('c_limit3')
    expect(match?.categoryName).toBe('限三')
    expect(match?.label).toBe('限三')
    expect(match?.hits).toContain('限制3户')
    expect(match?.sources).toEqual(['户类型'])
    expect(match?.ambiguous).toBe(false)
    expect(match?.fallback).toBe(false)
  })

  it('限三 / 双开 / 限3 都归限三', () => {
    expect(resolveCategory(texts(['产品名', '财通限三任意卡']), categories)?.categoryId).toBe('c_limit3')
    expect(resolveCategory(texts(['要求列', '双开可做']), categories)?.categoryId).toBe('c_limit3')
    expect(resolveCategory(texts(['产品名', '限3任意卡']), categories)?.categoryId).toBe('c_limit3')
  })

  it('不限三 / 限3 的否定写法不会被误判成限三', () => {
    const match = resolveCategory(texts(['户类型', '不限3'], ['卡种', '任意卡']), categories)
    expect(match?.label).toBe('不限三')
    expect(match?.categoryId).toBe('c_nolimit3')
  })

  it('不限制3户 归不限三，且不会被当成限三', () => {
    const match = resolveCategory(texts(['户类型', '不限制3户']), categories)
    expect(match?.label).toBe('不限三')
    expect(match?.ambiguous).toBe(false)
  })

  it('基金户 → 不限三；三方 / 一拖 → 三方；养老金 / 加挂 / 个养 → 个养加挂', () => {
    expect(resolveCategory(texts(['户类型', '基金户']), categories)?.categoryId).toBe('c_nolimit3')
    expect(resolveCategory(texts(['要求列', '可搭配三方']), categories)?.categoryId).toBe('c_third')
    expect(resolveCategory(texts(['产品名', '一拖三渠道']), categories)?.categoryId).toBe('c_third')
    expect(resolveCategory(texts(['产品名', '养老金专属']), categories)?.categoryId).toBe('c_geyang')
    expect(resolveCategory(texts(['要求列', '支持加挂']), categories)?.categoryId).toBe('c_geyang')
    expect(resolveCategory(texts(['产品名', '个养账户']), categories)?.categoryId).toBe('c_geyang')
  })

  it('与后台五个分类一一对应，不区分数据/立返变体', () => {
    expect(resolveCategory(texts(['产品名', '财通限三立返单']), categories)?.categoryName).toBe('限三')
    expect(resolveCategory(texts(['户类型', '限制3户']), categories)?.categoryName).toBe('限三')
    expect(resolveCategory(texts(['户类型', '不限三']), categories)?.categoryName).toBe('不限三')
    expect(resolveCategory(texts(['要求列', '可搭配三方']), categories)?.categoryName).toBe('三方')
    expect(resolveCategory(texts(['要求列', '支持加挂']), categories)?.categoryName).toBe('个养加挂')
    expect(resolveCategory(texts(['户类型', '面签']), categories)?.categoryName).toBe('综合')
  })

  it('关键词一个都没命中 → 归综合，不转人工', () => {
    const match = resolveCategory(texts(['户类型', '面签版本'], ['卡种', '']), categories)
    expect(match?.categoryId).toBe('c_composite')
    expect(match?.label).toBe('综合')
    expect(match?.fallback).toBe(true)
    expect(match?.ambiguous).toBe(false)
    expect(match?.reason).toContain('未命中任何关键词')
  })

  it('库里没有综合分类 → 不猜，返回 null', () => {
    const noComprehensive = categories.filter((item) => item.value !== 'composite')
    expect(resolveCategory(texts(['户类型', '面签版本']), noComprehensive)).toBeNull()
  })

  it('多个分组命中时按优先级取：个养加挂 > 三方 > 不限三 > 限三', () => {
    expect(resolveCategory(texts(['要求列', '限三可做，且可搭配三方']), categories)?.label).toBe('三方')
    expect(resolveCategory(texts(['要求列', '三方单，养老金可加挂']), categories)?.label).toBe('个养加挂')
    expect(
      resolveCategory(texts(['户类型', '基金户'], ['要求列', '可搭配三方']), categories)?.label
    ).toBe('三方')
  })

  it('限三与不限三同等可信度同时命中 → 冲突，需要人工确认', () => {
    const match = resolveCategory(texts(['户类型', '限制3户'], ['要求列', '不限三客户也能做']), categories)
    expect(match?.ambiguous).toBe(true)
    expect(match?.categoryId).toBe('')
    expect(match?.reason).toContain('请人工确认')
  })

  it('value 被改过时按分类名兜底，「不限三」不会被认成限三', () => {
    const renamed = categories.map((item) => ({ ...item, value: `x-${item.id}` }))
    expect(resolveCategory(texts(['户类型', '限制3户']), renamed)?.categoryId).toBe('c_limit3')
    expect(resolveCategory(texts(['户类型', '基金户']), renamed)?.categoryId).toBe('c_nolimit3')
  })

  it('字段可信度优先：户类型/卡种(3) > 要求列(2) > 名称/正文(1)', () => {
    const match = resolveCategory(
      [
        { source: '户类型', text: '限制3户', weight: 3 },
        { source: '要求列', text: '可搭配三方', weight: 2 }
      ],
      categories
    )
    expect(match?.label).toBe('限三')
    expect(match?.reason).toContain('同时提及三方')
  })

  it('文本里的空格/连字符不影响匹配', () => {
    expect(resolveCategory(texts(['产品名', '中 泰 - 限 三 任意卡']), categories)?.categoryId).toBe(
      'c_limit3'
    )
  })
})
