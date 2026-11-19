import { describe, it, expect } from 'vitest'
import { escapeLikePattern, likeContains } from '../like.js'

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
