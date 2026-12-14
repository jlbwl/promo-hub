import { describe, it, expect } from 'vitest'
import { buildOrderDedupeKey, normalizeOrderDedupeFields } from '../orderDedupe.js'

const base = {
  productName: '平安不限三任意卡',
  optionLabel: '1163',
  userName: '张三',
  userPhone: '13800000000',
}

describe('orderDedupe 四要素规范化', () => {
  it('去掉首尾空白后归类为同一组', () => {
    expect(
      buildOrderDedupeKey({ ...base, productName: ' 平安不限三任意卡 ', optionLabel: ' 1163 ', userName: ' 张三 ' })
    ).toBe(buildOrderDedupeKey(base))
  })

  it('手机号忽略空格与连字符', () => {
    expect(buildOrderDedupeKey({ ...base, userPhone: ' 138 0000 0000 ' })).toBe(buildOrderDedupeKey(base))
    expect(buildOrderDedupeKey({ ...base, userPhone: '138-0000-0000' })).toBe(buildOrderDedupeKey(base))
  })

  it('任一要素不同即不视为重复单', () => {
    const key = buildOrderDedupeKey(base)
    expect(buildOrderDedupeKey({ ...base, productName: '其他产品' })).not.toBe(key)
    expect(buildOrderDedupeKey({ ...base, optionLabel: '其他选项' })).not.toBe(key)
    expect(buildOrderDedupeKey({ ...base, userName: '李四' })).not.toBe(key)
    expect(buildOrderDedupeKey({ ...base, userPhone: '13900000000' })).not.toBe(key)
  })

  it('输出稳定的 64 位十六进制键，便于建唯一索引', () => {
    expect(buildOrderDedupeKey(base)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('normalizeOrderDedupeFields 返回规范化后的四要素', () => {
    expect(
      normalizeOrderDedupeFields({
        productName: ' 产品 ',
        optionLabel: '',
        userName: ' 张三 ',
        userPhone: '138 0000 0000',
      })
    ).toEqual(['产品', '', '张三', '13800000000'])
  })
})
