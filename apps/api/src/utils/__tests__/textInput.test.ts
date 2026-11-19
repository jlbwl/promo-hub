import { describe, it, expect } from 'vitest'
import { validatePlainText } from '../textInput.js'

describe('validatePlainText', () => {
  it('合法文本通过校验', () => {
    expect(validatePlainText('wx_123456', { label: '资金账号', maxLength: 64 })).toBeNull()
    expect(validatePlainText('  张三团队  ', { label: '团队名称', maxLength: 32 })).toBeNull()
  })

  it('空值与空白：默认拒绝，allowEmpty 时放行', () => {
    expect(validatePlainText('', { label: '资金账号', maxLength: 64 })).toBe('请输入资金账号')
    expect(validatePlainText('   ', { label: '资金账号', maxLength: 64 })).toBe('请输入资金账号')
    expect(validatePlainText('', { label: '团队名称', maxLength: 32, allowEmpty: true })).toBeNull()
  })

  it('超过长度上限时拒绝（按 trim 后长度计算）', () => {
    expect(validatePlainText('a'.repeat(65), { label: '资金账号', maxLength: 64 })).toBe(
      '资金账号不能超过 64 个字符'
    )
    expect(validatePlainText(` ${'a'.repeat(64)} `, { label: '资金账号', maxLength: 64 })).toBeNull()
  })

  it('包含控制字符时拒绝', () => {
    expect(validatePlainText('abc\u0000def', { label: '资金账号', maxLength: 64 })).toBe(
      '资金账号包含非法字符'
    )
    expect(validatePlainText('a\tb', { label: '团队名称', maxLength: 32 })).toBe(
      '团队名称包含非法字符'
    )
    expect(validatePlainText('a\u007Fb', { label: '下架理由', maxLength: 200 })).toBe(
      '下架理由包含非法字符'
    )
  })

  it('非字符串输入直接拒绝', () => {
    expect(validatePlainText(123, { label: '下架理由', maxLength: 200 })).toBe('下架理由格式不正确')
    expect(validatePlainText(null, { label: '下架理由', maxLength: 200 })).toBe('下架理由格式不正确')
  })
})
