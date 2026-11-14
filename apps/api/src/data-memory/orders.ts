import type { OrderStats, User } from '@promo/shared'
import { readFileData, writeFileData } from './_shared.js'
import type { OrderRow } from './types.js'

// ============ Orders ============

export async function readOrders(): Promise<OrderRow[]> {
  const orders = await readFileData<OrderRow>('orders')
  return orders.filter((o) => !o.deleted)
}

export async function writeOrders(orders: OrderRow[]): Promise<void> {
  writeFileData('orders', orders)
}

export async function readOrder(id: string): Promise<OrderRow | null> {
  const orders = await readFileData<OrderRow>('orders')
  return orders.find((o) => o.id === id && !o.deleted) || null
}

// 优化的订单统计
export async function getOrderStats(managerId?: string): Promise<OrderStats> {
  const orders = await readOrders()
  let filtered = orders
  if (managerId) {
    filtered = orders.filter((o) => o.managerId === managerId)
  }
  return {
    total: filtered.length,
    pending: filtered.filter((o) => o.status === 'pending').length,
    approved: filtered.filter((o) => o.status === 'approved').length,
    pendingPayment: filtered.filter((o) => o.status === 'pending_payment').length,
    settled: filtered.filter((o) => o.status === 'settled').length,
    settledAmount: filtered
      .filter((o) => o.status === 'settled')
      .reduce((sum, o) => sum + (Number(o.productPrice) || 0), 0),
    rejected: filtered.filter((o) => o.status === 'rejected').length,
  }
}

export async function readDeletedOrders(userId?: string): Promise<OrderRow[]> {
  const orders = await readFileData<OrderRow>('orders')
  let filtered = orders.filter((o) => o.deleted)
  if (userId) {
    filtered = filtered.filter((o) => o.userId === userId)
  }
  return filtered.sort((a, b) => new Date(b.deletedAt as string).getTime() - new Date(a.deletedAt as string).getTime())
}

export async function insertOrder(o: OrderRow): Promise<void> {
  const orders = await readFileData<OrderRow>('orders')
  orders.push(o)
  await writeOrders(orders)
}

export async function deleteOrder(id: string): Promise<void> {
  const orders = await readFileData<OrderRow>('orders')
  const updated = orders.map((o) => {
    if (o.id === id) {
      return { ...o, deleted: 1, deletedAt: new Date().toISOString() }
    }
    return o
  })
  await writeOrders(updated)
}

export async function restoreOrder(id: string): Promise<void> {
  const orders = await readFileData<OrderRow>('orders')
  const updated = orders.map((o) => {
    if (o.id === id) {
      return { ...o, deleted: 0, deletedAt: null }
    }
    return o
  })
  await writeOrders(updated)
}

export async function updateOrder(id: string, fields: Record<string, unknown>): Promise<void> {
  const orders = await readFileData<OrderRow>('orders')
  const updated = orders.map((o) => {
    if (o.id === id) {
      return { ...o, ...fields }
    }
    return o
  })
  await writeOrders(updated)
}

// ============ 优化的订单查询方法 ============

export async function getOrdersPaginated(params: {
  userId?: string
  managerId?: string
  employeeId?: string
  status?: string
  managedBy?: string
  userPhone?: string
  teamName?: string
  keyword?: string
  onlyDuplicate?: boolean
  /** 审核日期范围（YYYY-MM-DD，自然日闭区间） */
  reviewedStartDate?: string
  reviewedEndDate?: string
  /** 做单日期范围（YYYY-MM-DD，自然日闭区间） */
  createdStartDate?: string
  createdEndDate?: string
  page?: number
  pageSize?: number
}): Promise<{ list: OrderRow[]; total: number }> {
  let orders = await readOrders()

  if (params.userId) {
    orders = orders.filter((o) => o.userId === params.userId)
  }
  if (params.userPhone) {
    orders = orders.filter((o) => o.userPhone === params.userPhone)
  }
  if (params.teamName) {
    orders = orders.filter((o) => o.teamName === params.teamName)
  }
  if (params.managerId) {
    orders = orders.filter((o) => o.managerId === params.managerId)
  }
  if (params.employeeId) {
    orders = orders.filter((o) => o.employeeId === params.employeeId)
  }
  if (params.status) {
    // 支持逗号分隔的多状态（如 approved,pending_payment），与数据库查询保持一致
    const statuses = params.status.split(',').map((item) => item.trim()).filter(Boolean)
    orders = orders.filter((o) => statuses.includes(o.status))
  }
  if (params.managedBy) {
    orders = orders.filter((o) => o.managedBy === params.managedBy)
  }
  if (params.keyword) {
    const keyword = params.keyword.toLowerCase()
    orders = orders.filter((o) =>
      (o.productName?.toLowerCase()?.includes(keyword)) ||
      (o.optionLabel?.toLowerCase()?.includes(keyword)) ||
      (o.userName?.toLowerCase()?.includes(keyword)) ||
      (o.userPhone?.includes(keyword))
    )
  }

  if (params.reviewedStartDate || params.reviewedEndDate) {
    // 与 SQL 分支一致：取 reviewedAt 的日期部分按自然日闭区间比较；无审核时间的订单不命中
    orders = orders.filter((o) => {
      const reviewedDate = (o.reviewedAt || '').slice(0, 10)
      if (!reviewedDate) return false
      if (params.reviewedStartDate && reviewedDate < params.reviewedStartDate) return false
      if (params.reviewedEndDate && reviewedDate > params.reviewedEndDate) return false
      return true
    })
  }

  if (params.createdStartDate || params.createdEndDate) {
    // 与 SQL 分支一致：createdAt 的日期部分按自然日闭区间比较，起止日整天覆盖
    orders = orders.filter((o) => {
      const createdDate = (o.createdAt || '').slice(0, 10)
      if (!createdDate) return false
      if (params.createdStartDate && createdDate < params.createdStartDate) return false
      if (params.createdEndDate && createdDate > params.createdEndDate) return false
      return true
    })
  }

  if (params.onlyDuplicate) {
    const fundingStatuses = new Set(['approved', 'pending_payment', 'settled'])
    const inFlow = orders.filter((o) => fundingStatuses.has(o.status) && o.userPhone && o.productId)
    orders = orders
      .filter((o) => {
        if (!['pending', 'approved', 'pending_payment', 'settled'].includes(o.status)) return false
        if (!o.userPhone || !o.productId) return false
        return inFlow.some((f) => f.id !== o.id && f.userPhone === o.userPhone && f.productId === o.productId)
      })
      .map((o) => ({ ...o, duplicate: true }))
  }

  orders.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())

  const total = orders.length
  const page = Math.max(1, params.page || 1)
  const pageSize = Math.min(100, Math.max(1, params.pageSize || 20))
  const start = (page - 1) * pageSize
  const list = orders.slice(start, start + pageSize)

  const userIds = Array.from(new Set(list.map((o) => o.userId).filter(Boolean)))
  const usersMap = new Map<string, string | undefined>()
  if (userIds.length > 0) {
    const users = await readFileData<User>('users')
    users.forEach((user) => {
      usersMap.set(user.id, user.teamName)
    })
  }

  return {
    list: list.map((order) => ({
      ...order,
      productPrice: Number(order.productPrice) || 0,
      teamName: order.teamName || usersMap.get(order.userId) || '',
    })),
    total,
  }
}
