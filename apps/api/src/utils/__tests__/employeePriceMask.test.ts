import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MergedOrderDetail, Order } from '@promo/shared/types'
import type { AuthUser } from '../../middleware/auth.js'

vi.mock('../../data/index.js', () => ({
  readUserPriceHidden: vi.fn(),
}))

import { readUserPriceHidden } from '../../data/index.js'
import {
  isEmployeePriceHidden,
  maskMergedOrdersForEmployee,
  maskOrdersForEmployee,
} from '../employeePriceMask.js'

const mockReadUserPriceHidden = vi.mocked(readUserPriceHidden)

const OWNER_ID = 'u-owner-1'

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return { id: 'e1', phone: '13800000000', role: 'employee', userId: OWNER_ID, ...overrides }
}

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'o1',
    productId: 'p1',
    userId: OWNER_ID,
    managerId: 'm1',
    productName: '测试产品',
    productPrice: 199,
    optionLabel: '标准版',
    userName: '张三',
    userPhone: '13900000000',
    fundAccount: 'FUND-001',
    status: 'pending',
    settledAt: '2026-11-01T00:00:00.000Z',
    addedToPaymentAt: '2026-11-02T00:00:00.000Z',
    commission: {
      prepay: { settlementId: 's1', amountCents: 5970, status: 'paid' },
      tail: null,
      settled: false,
      prepayRatio: 30,
    },
    createdAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

function makeMergedDetail(overrides: Partial<MergedOrderDetail> = {}): MergedOrderDetail {
  return {
    id: 'o1',
    role: 'master',
    createdAt: '2026-11-01T00:00:00.000Z',
    source: 'user',
    originalStatus: 'approved',
    productName: '测试产品',
    optionLabel: '标准版',
    userName: '张三',
    userPhone: '13900000000',
    commissionAmount: 5970,
    ...overrides,
  }
}

beforeEach(() => {
  mockReadUserPriceHidden.mockReset()
})

describe('isEmployeePriceHidden', () => {
  it('员工 + 主账号隐藏 → true', async () => {
    mockReadUserPriceHidden.mockResolvedValue(true)
    await expect(isEmployeePriceHidden(makeUser())).resolves.toBe(true)
    expect(mockReadUserPriceHidden).toHaveBeenCalledWith(OWNER_ID)
  })

  it('员工 + 主账号未隐藏 → false', async () => {
    mockReadUserPriceHidden.mockResolvedValue(false)
    await expect(isEmployeePriceHidden(makeUser())).resolves.toBe(false)
  })

  it('主账号本人即使隐藏也不走员工裁剪 → false', async () => {
    mockReadUserPriceHidden.mockResolvedValue(true)
    await expect(isEmployeePriceHidden(makeUser({ role: 'user', userId: undefined }))).resolves.toBe(false)
    expect(mockReadUserPriceHidden).not.toHaveBeenCalled()
  })

  it('admin/manager 不受影响 → false', async () => {
    mockReadUserPriceHidden.mockResolvedValue(true)
    await expect(isEmployeePriceHidden(makeUser({ role: 'admin' }))).resolves.toBe(false)
    await expect(isEmployeePriceHidden(makeUser({ role: 'manager' }))).resolves.toBe(false)
    expect(mockReadUserPriceHidden).not.toHaveBeenCalled()
  })
})

describe('maskOrdersForEmployee', () => {
  it('员工 + 主账号隐藏：金额与结算字段不存在（不是 null），并标记 priceMasked', async () => {
    mockReadUserPriceHidden.mockResolvedValue(true)
    const [masked] = await maskOrdersForEmployee(makeUser(), [makeOrder()])

    expect(masked.priceMasked).toBe(true)
    expect('productPrice' in masked).toBe(false)
    expect('commission' in masked).toBe(false)
    expect('fundAccount' in masked).toBe(false)
    expect('settledAt' in masked).toBe(false)
    expect('addedToPaymentAt' in masked).toBe(false)
    // 基础做单信息与订单审核状态保留
    expect(masked.productName).toBe('测试产品')
    expect(masked.status).toBe('pending')
  })

  it('员工 + 主账号未隐藏：字段正常下发', async () => {
    mockReadUserPriceHidden.mockResolvedValue(false)
    const [order] = await maskOrdersForEmployee(makeUser(), [makeOrder()])

    expect(order.priceMasked).toBeUndefined()
    expect(order.productPrice).toBe(199)
    expect(order.commission?.prepay?.amountCents).toBe(5970)
  })

  it('主账号本人 → 不裁剪', async () => {
    mockReadUserPriceHidden.mockResolvedValue(true)
    const [order] = await maskOrdersForEmployee(makeUser({ role: 'user' }), [makeOrder()])

    expect(order.priceMasked).toBeUndefined()
    expect(order.productPrice).toBe(199)
  })

  it('admin/manager → 不裁剪', async () => {
    mockReadUserPriceHidden.mockResolvedValue(true)
    const adminOrders = await maskOrdersForEmployee(makeUser({ role: 'admin' }), [makeOrder()])
    const managerOrders = await maskOrdersForEmployee(makeUser({ role: 'manager' }), [makeOrder()])

    expect(adminOrders[0].productPrice).toBe(199)
    expect(managerOrders[0].productPrice).toBe(199)
  })
})

describe('maskMergedOrdersForEmployee', () => {
  it('员工 + 主账号隐藏：commissionAmount 不存在，并标记 priceMasked', async () => {
    mockReadUserPriceHidden.mockResolvedValue(true)
    const [masked] = await maskMergedOrdersForEmployee(makeUser(), [makeMergedDetail()])

    expect(masked.priceMasked).toBe(true)
    expect('commissionAmount' in masked).toBe(false)
    expect(masked.productName).toBe('测试产品')
  })

  it('员工 + 主账号未隐藏：commissionAmount 正常下发', async () => {
    mockReadUserPriceHidden.mockResolvedValue(false)
    const [item] = await maskMergedOrdersForEmployee(makeUser(), [makeMergedDetail()])

    expect(item.priceMasked).toBeUndefined()
    expect(item.commissionAmount).toBe(5970)
  })
})
