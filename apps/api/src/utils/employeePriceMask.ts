/**
 * 员工子账户价格脱敏。
 *
 * 口径：员工子账户所属主账户开启「隐藏价格」后，员工端订单相关接口
 * 不返回任何金额与结算字段。字段直接移除（而非置 0/null），避免被误读为真实金额；
 * 同时返回 priceMasked 供前端渲染遮挡态，与访客产品价格的既有约定一致。
 *
 * 主账号与 admin/manager 不受影响：只在 role === 'employee' 时生效。
 */
import type { MergedOrderDetail } from '@promo/shared/types'
import type { AuthUser } from '../middleware/auth.js'
import type { OrderRow } from '../data-memory.js'
import { readUserPriceHidden } from '../data/index.js'

/** 当前登录的员工子账户是否继承了「隐藏价格」 */
export async function isEmployeePriceHidden(user: AuthUser | undefined): Promise<boolean> {
  if (!user || user.role !== 'employee' || !user.userId) return false
  return readUserPriceHidden(user.userId)
}

/** 裁剪订单中的金额与结算字段，并标记遮罩态 */
export function maskOrderFinancials(order: OrderRow): OrderRow {
  const masked: Record<string, unknown> = { ...order, priceMasked: true }
  delete masked.productPrice
  delete masked.commission
  delete masked.fundAccount
  delete masked.settledAt
  delete masked.addedToPaymentAt
  return masked as unknown as OrderRow
}

/** 裁剪合并底账中的佣金金额，并标记遮罩态 */
export function maskMergedOrderFinancials(item: MergedOrderDetail): MergedOrderDetail {
  const masked: Record<string, unknown> = { ...item, priceMasked: true }
  delete masked.commissionAmount
  return masked as unknown as MergedOrderDetail
}

/** 按当前登录身份决定是否裁剪单条订单（做单响应等） */
export async function maskOrderForEmployee(
  user: AuthUser | undefined,
  order: OrderRow
): Promise<OrderRow> {
  return (await isEmployeePriceHidden(user)) ? maskOrderFinancials(order) : order
}

/** 按当前登录身份决定是否裁剪订单列表；非员工或主账户未隐藏时原样返回 */
export async function maskOrdersForEmployee(
  user: AuthUser | undefined,
  orders: OrderRow[]
): Promise<OrderRow[]> {
  return (await isEmployeePriceHidden(user)) ? orders.map(maskOrderFinancials) : orders
}

/** 按当前登录身份决定是否裁剪合并底账；非员工或主账户未隐藏时原样返回 */
export async function maskMergedOrdersForEmployee<T extends MergedOrderDetail>(
  user: AuthUser | undefined,
  items: T[]
): Promise<T[]> {
  return (await isEmployeePriceHidden(user)) ? items.map(maskMergedOrderFinancials) as T[] : items
}
