import { describe, expect, it } from 'vitest'
import { normalizeProductFields, validateProductFields } from '../productFields.js'

describe('productFields 校验与归一化', () => {
  it('以真实字段 price 做价格校验', () => {
    expect(validateProductFields({ price: -1 })).toBe('产品价格需在 0-10000 之间')
    expect(validateProductFields({ price: 10001 })).toBe('产品价格需在 0-10000 之间')
    expect(validateProductFields({ price: 1.234 })).toBe('产品价格最多保留两位小数')
    expect(validateProductFields({ price: 0 })).toBeNull()
    expect(validateProductFields({ price: 9999.99 })).toBeNull()
  })

  it('兼容旧客户端 productPrice，但归一化后写入 price', () => {
    expect(validateProductFields({ productPrice: -5 })).toBe('产品价格需在 0-10000 之间')
    expect(normalizeProductFields({ productPrice: '12.34' }).price).toBe(12.34)
  })

  it('库存：空值为不限量 -1，0 合法（售罄），非整数与越界拒绝', () => {
    expect(normalizeProductFields({ stock: '' }).stock).toBe(-1)
    expect(normalizeProductFields({ stock: 0 }).stock).toBe(0)
    expect(normalizeProductFields({ stock: -1 }).stock).toBe(-1)
    expect(validateProductFields({ stock: -2 })).toContain('库存必须为')
    expect(validateProductFields({ stock: 1.5 })).toContain('库存必须为')
    expect(validateProductFields({ stock: 1000001 })).toContain('库存必须为')
  })

  it('商品状态必须是已知值', () => {
    expect(validateProductFields({ status: 'published' })).toBeNull()
    expect(validateProductFields({ status: 'admin_offline' })).toBeNull()
    expect(validateProductFields({ status: 'hacked' })).toBe('商品状态不合法')
  })
})
