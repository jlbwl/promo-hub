import type { OrderStats, User } from '@promo/shared'
import { readFileData, writeFileData } from './_shared.js'
import { readCommissions } from './commissions.js'
import type { OrderRow } from './types.js'
import type { OrderDayGroup } from '../data/order.js'

// ============ Orders ============

export async function readOrders(): Promise<OrderRow[]> {
  const orders = await readFileData<OrderRow>('orders')
  // 被合并去重的重复单不参与列表/统计/销量等任何读取路径
  return orders.filter((o) => !o.deleted && o.status !== 'merged')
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

/** 按去重键查询待审核主记录（内存模式同样保证同键至多一条） */
export async function findPendingOrderByDedupeKey(dedupeKey: string): Promise<OrderRow | null> {
  if (!dedupeKey) return null
  const orders = await readFileData<OrderRow>('orders')
  return orders.find((o) => !o.deleted && o.status === 'pending' && o.dedupeKey === dedupeKey) || null
}

/** 复合码 180 秒窗口：同账号 + 同产品 + 同选项 + 同客户（姓名 + 手机号） */
export async function findRecentOrderForCompoundWindow(params: {
  userId: string
  productId: string
  optionLabel: string
  userName: string
  userPhone: string
  withinSeconds: number
}): Promise<OrderRow | null> {
  const orders = await readFileData<OrderRow>('orders')
  const threshold = Date.now() - params.withinSeconds * 1000
  const matches = orders
    .filter((o) => !o.deleted
      && o.status === 'pending'
      && o.userId === params.userId
      && o.productId === params.productId
      && (o.optionLabel || '') === params.optionLabel
      && (o.userName || '') === params.userName
      && (o.userPhone || '') === params.userPhone
      && new Date(o.createdAt).getTime() >= threshold)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  return matches[0] || null
}

/** 统计复合码窗口内同客户的其它待审核订单数量（结算侧重复单告警） */
export async function countOrdersInCompoundWindow(params: {
  userId: string
  productId: string
  optionLabel: string
  userName: string
  userPhone: string
  withinSeconds: number
  excludeOrderId: string
}): Promise<number> {
  const orders = await readFileData<OrderRow>('orders')
  const threshold = Date.now() - params.withinSeconds * 1000
  return orders.filter((o) => !o.deleted
    && o.status === 'pending'
    && o.id !== params.excludeOrderId
    && o.userId === params.userId
    && o.productId === params.productId
    && (o.optionLabel || '') === params.optionLabel
    && (o.userName || '') === params.userName
    && (o.userPhone || '') === params.userPhone
    && new Date(o.createdAt).getTime() >= threshold).length
}

/** 主记录合并计数 +1 */
export async function incrementOrderMergedCount(id: string): Promise<void> {
  const orders = await readFileData<OrderRow>('orders')
  await writeOrders(orders.map((o) => (o.id === id ? { ...o, mergedCount: (o.mergedCount || 0) + 1 } : o)))
}

/** 将一条待审核订单标记为已合并，并指向主记录（不物理删除，保留追溯） */
export async function applyOrderMerge(orderId: string, masterId: string): Promise<void> {
  const orders = await readFileData<OrderRow>('orders')
  await writeOrders(orders.map((o) => (o.id === orderId
    ? { ...o, status: 'merged' as const, mergedIntoId: masterId, mergedAt: new Date().toISOString(), dedupeKey: null }
    : o)))
}

/** 被合并行的只读底账行（用于主记录合并明细接口） */
export interface MergedOrderMemoryRow {
  id: string
  productName: string | null
  optionLabel: string | null
  userName: string | null
  userPhone: string | null
  status: string
  employeeId: string | null
  createdAt: string
  mergedAt: string | null
  commissionAmount: number | null
}

/** 查询主记录被合并掉的原始订单（只读，不参与列表/统计） */
export async function readMergedOrders(masterId: string): Promise<MergedOrderMemoryRow[]> {
  const orders = await readFileData<OrderRow>('orders')
  const commissions = await readCommissions()
  const amountByOrderId = new Map<string, number>()
  for (const commission of commissions) {
    if (commission.orderId) {
      amountByOrderId.set(commission.orderId, Number(commission.amount) || 0)
    }
  }

  return orders
    .filter((o) => !o.deleted && o.status === 'merged' && o.mergedIntoId === masterId)
    .sort((a, b) => {
      const diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      return diff !== 0 ? diff : a.id.localeCompare(b.id)
    })
    .map((o) => ({
      id: o.id,
      productName: o.productName || null,
      optionLabel: o.optionLabel || null,
      userName: o.userName || null,
      userPhone: o.userPhone || null,
      status: o.status,
      employeeId: o.employeeId || null,
      createdAt: o.createdAt,
      mergedAt: o.mergedAt || null,
      commissionAmount: amountByOrderId.get(o.id) ?? null,
    }))
}

export async function deleteOrder(id: string): Promise<void> {
  const orders = await readFileData<OrderRow>('orders')
  const updated = orders.map((o) => {
    if (o.id === id) {
      // 软删时释放去重键，避免已删除订单占用同键待审核主记录的唯一位置
      return { ...o, deleted: 1, deletedAt: new Date().toISOString(), dedupeKey: null, compoundDedupeKey: null }
    }
    return o
  })
  await writeOrders(updated)
}

export async function restoreOrder(id: string, dedupeKey: string | null = null): Promise<void> {
  const orders = await readFileData<OrderRow>('orders')
  const updated = orders.map((o) => {
    if (o.id === id) {
      // 刷新 updatedAt：交单保质期的惰性清理以恢复时间重新计算（与 DB 版口径一致）
      return { ...o, deleted: 0, deletedAt: null, dedupeKey, compoundDedupeKey: null, updatedAt: new Date().toISOString() }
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
  /** 交单标记筛选：true=仅已交单，false=仅未交单 */
  submitted?: boolean
  /** 收单标记筛选：内存模式无收单标记表，received=true 返回空集 */
  received?: boolean
  /** 审核日期范围（YYYY-MM-DD，自然日闭区间） */
  reviewedStartDate?: string
  reviewedEndDate?: string
  /** 做单日期范围（YYYY-MM-DD，自然日闭区间） */
  createdStartDate?: string
  createdEndDate?: string
  /** 交单日期范围（YYYY-MM-DD，自然日闭区间）；无交单时间的历史单不命中 */
  submittedStartDate?: string
  submittedEndDate?: string
  /** 收单日期范围（YYYY-MM-DD，自然日闭区间）；内存模式无收单标记表，无收单时间的订单不命中 */
  receivedStartDate?: string
  receivedEndDate?: string
  /** 列表排序字段（白名单）：createdAt=做单时间倒序（默认），submittedAt=交单时间倒序，userName=按客户姓名排序 */
  orderBy?: 'createdAt' | 'submittedAt' | 'receivedAt' | 'userName'
  /** 仅 orderBy=userName 时生效：升序（默认）/降序 */
  sortOrder?: 'asc' | 'desc'
  /** 分组维度：receivedDay=按收单日折叠（内存模式无收单标记表，恒为空分组） */
  groupBy?: 'receivedDay'
  page?: number
  pageSize?: number
}): Promise<{ list: OrderRow[]; total: number; days?: OrderDayGroup[]; totalDays?: number }> {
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
      (o.userPhone?.includes(keyword)) ||
      (o.id?.toLowerCase()?.includes(keyword))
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

  if (params.submittedStartDate || params.submittedEndDate) {
    // 与 SQL 分支一致：按 submittedAt 的日期部分比较自然日闭区间；无交单时间的历史单不命中
    orders = orders.filter((o) => {
      const submittedDate = (o.submittedAt || '').slice(0, 10)
      if (!submittedDate) return false
      if (params.submittedStartDate && submittedDate < params.submittedStartDate) return false
      if (params.submittedEndDate && submittedDate > params.submittedEndDate) return false
      return true
    })
  }

  if (params.receivedStartDate || params.receivedEndDate) {
    // 与 SQL 分支一致：按收单时间的日期部分比较；内存模式没有收单标记表，
    // 无 receivedAt 的订单不会被任何收单日期条件命中
    orders = orders.filter((o) => {
      const receivedDate = ((o as { receivedAt?: string }).receivedAt || '').slice(0, 10)
      if (!receivedDate) return false
      if (params.receivedStartDate && receivedDate < params.receivedStartDate) return false
      if (params.receivedEndDate && receivedDate > params.receivedEndDate) return false
      return true
    })
  }

  if (params.onlyDuplicate) {
    // 只看重单：筛选被自动合并过的待审核主记录（mergedCount > 0），
    // 与 SQL 分支口径一致，被合并掉的 merged 记录已在上游排除
    orders = orders.filter((o) => (o.mergedCount || 0) > 0)
  }

  if (params.submitted !== undefined) {
    orders = orders.filter((o) => Boolean(o.submitted) === params.submitted)
  }
  // received 筛选：内存模式没有收单标记表（收单为 DB 模式能力），
  // received=true 必然为空集；received=false 与 SQL 分支同口径排除已驳回单
  if (params.received === true) {
    orders = []
  } else if (params.received === false) {
    orders = orders.filter((o) => o.status !== 'rejected')
  }

  // 已收单按天折叠：收单标记是 DB 模式能力，内存模式没有收单时间可用，天数恒为 0
  if (params.groupBy === 'receivedDay' && params.received === true) {
    return { list: [], total: 0, days: [] as OrderDayGroup[], totalDays: 0 }
  }

  if (params.orderBy === 'userName') {
    // 姓名 + 手机号 + id 组合键，与 SQL 侧口径一致；dir 让整体升降序同步翻转
    const dir = params.sortOrder === 'desc' ? -1 : 1
    orders.sort((a, b) => {
      return (
        dir * String(a.userName || '').localeCompare(String(b.userName || ''), 'zh-CN') ||
        dir * String(a.userPhone || '').localeCompare(String(b.userPhone || '')) ||
        dir * String(a.id).localeCompare(String(b.id))
      )
    })
  } else if (params.orderBy === 'submittedAt') {
    // 交单时间倒序；无交单时间的历史单排在最后，与 SQL NULL 在 DESC 下的位置一致
    orders.sort((a, b) => {
      const diff = (b.submittedAt || '').localeCompare(a.submittedAt || '')
      return diff !== 0 ? diff : b.id.localeCompare(a.id)
    })
  } else {
    orders.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  }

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
