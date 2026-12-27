import { describe, it, expect } from 'vitest'
import { escapeLikePattern, likeContains, matchesKeyword, negatedFormOf } from '../like.js'

describe('LIKE 模式转义', () => {
  it('普通关键词保持不变', () => {
    expect(escapeLikePattern('张三')).toBe('张三')
    expect(likeContains('1163')).toBe('%1163%')
  })

  it('转义百分号与下划线，避免变成通配符', () => {
    expect(escapeLikePattern('100%')).toBe('100!%')
    expect(escapeLikePattern('a_b')).toBe('a!_b')
    expect(likeContains('%')).toBe('%!%%')
    expect(likeContains('_')).toBe('%!_%')
  })

  it('转义符本身也被转义（防止用户构造 ESCAPE 序列）', () => {
    expect(escapeLikePattern('a!%')).toBe('a!!!%')
    expect(likeContains('a!b')).toBe('%a!!b%')
  })

  it('包含匹配始终以两侧通配符包裹', () => {
    expect(likeContains('ST20261119')).toBe('%ST20261119%')
  })
})

describe('否定前缀排除规则', () => {
  it('无否定前缀的关键词给出需要剔除的「不 + 关键词」', () => {
    expect(negatedFormOf('限三')).toBe('不限三')
    expect(negatedFormOf('限制3户')).toBe('不限制3户')
  })

  it('关键词本身带否定前缀时不剔除，否则会把自己的写法也排除掉', () => {
    expect(negatedFormOf('不限三')).toBeNull()
    expect(negatedFormOf('不限制3户')).toBeNull()
  })

  it('搜「限三」不命中「不限三」，仍命中真正的「限三」', () => {
    expect(matchesKeyword('不限三养老年金', '限三')).toBe(false)
    expect(matchesKeyword('限三养老年金', '限三')).toBe(true)
    // 同一字段里两种写法并存时仍应命中
    expect(matchesKeyword('限三/不限三可选', '限三')).toBe(true)
  })

  it('搜「不限三」仍能正常命中带否定前缀的写法', () => {
    expect(matchesKeyword('不限三养老年金', '不限三')).toBe(true)
    expect(matchesKeyword('限三养老年金', '不限三')).toBe(false)
  })

  it('同类「限制3户 / 不限制3户」同规则', () => {
    expect(matchesKeyword('不限制3户产品', '限制3户')).toBe(false)
    expect(matchesKeyword('限制3户产品', '限制3户')).toBe(true)
  })

  it('其它关键词保持普通包含匹配', () => {
    expect(matchesKeyword('中国人寿年金险', '年金')).toBe(true)
    expect(matchesKeyword('中国人寿年金险', '重疾')).toBe(false)
    expect(matchesKeyword(null, '年金')).toBe(false)
    expect(matchesKeyword('年金', '')).toBe(false)
  })
})
