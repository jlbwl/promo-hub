import { describe, expect, it } from 'vitest'
import { maskAlipayAccount, maskCardNo } from '../dailyOrders.js'

describe('maskAlipayAccount', () => {
  it('手机号保留前 3 后 4', () => {
    expect(maskAlipayAccount('13800138000')).toBe('138****8000')
  })

  it('邮箱保留域名并遮盖账号主体', () => {
    expect(maskAlipayAccount('zhangsan@example.com')).toBe('zh******@example.com')
  })

  it('普通账号保留尾号', () => {
    expect(maskAlipayAccount('alipay_user_001')).toBe('ali********_001')
  })

  it('空值返回空串', () => {
    expect(maskAlipayAccount('')).toBe('')
    expect(maskAlipayAccount('   ')).toBe('')
  })
})

describe('maskCardNo', () => {
  it('保留最后 4 位数字，其余数字替换为星号', () => {
    expect(maskCardNo('招商银行 6222 0212 3456 7890')).toBe('招商银行 **** **** **** 7890')
  })

  it('纯文本备注不泄露内容', () => {
    expect(maskCardNo('走公司对公账户')).toBe('已填写')
  })

  it('空值返回空串', () => {
    expect(maskCardNo('')).toBe('')
  })
})
