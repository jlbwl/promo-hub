/**
 * 通用类型定义 - 与后端实现保持一致
 */

// ============ 用户角色 ============
export enum UserRole {
  ADMIN = 'admin',
  MANAGER = 'manager',
  USER = 'user',
}

// ============ 产品相关 ============
// 产品单选选项（manager 端编辑下发，user 端做单时选择；
// manager 编辑表单会临时附加 _qrLoading UI 状态，属本地扩展不进此类型）
export interface ProductOption {
  label: string
  limit?: string
  redirectUrl?: string
}

export interface Product {
  id: string
  title: string
  description: string
  coverImage: string
  images?: string[]
  price: number
  originalPrice?: number
  category: string
  categoryId?: string
  categoryNameSnapshot?: string
  status: 'draft' | 'published' | 'archived'
  managerId?: string
  stock?: number
  options?: ProductOption[]
  publishedBy?: string
  publishedAt?: string
  offlineReason?: string
  offlineAt?: string
  requireName?: boolean
  requirePhone?: boolean
  createdAt: string
  updatedAt?: string
}

export interface ProductCategory {
  id: string
  name: string
  value: string
  sort: number
  status: 'active' | 'archived'
  createdAt: string
  updatedAt: string
}

// ============ 用户相关 ============
export interface User {
  id: string
  name: string
  phone: string
  avatar?: string
  role: UserRole
  status: 'active' | 'inactive' | 'banned'
  teamName?: string
  managerId?: string
  password?: string
  createdAt: string
  updatedAt?: string
  lastLoginAt?: string | null
}

export interface Manager extends User {
  role: UserRole
  username?: string
  totalCommission?: number
  managedUserCount?: number
}

// ============ 员工相关 ============
export interface Employee {
  id: string
  userId: string
  phone: string
  password: string
  nickname?: string
  expiresAt?: string
  status: 'active' | 'inactive' | 'expired'
  createdAt: string
  updatedAt?: string
}

// ============ 订单相关 ============
export interface Order {
  id: string
  productId: string
  userId: string
  managerId: string
  productName: string
  productPrice: number
  optionLabel?: string
  redirectUrl?: string
  userName?: string
  userPhone?: string
  teamName?: string
  fundAccount?: string
  status: 'pending' | 'approved' | 'pending_payment' | 'settled' | 'rejected' | 'merged'
  reviewedAt?: string
  rejectReason?: string
  addedToPaymentAt?: string
  settledAt?: string
  transferredFromManager?: string
  transferredAt?: string
  managedBy?: string
  /** 待审核重复单自动合并：主记录合并的重复单数量（>0 时列表展示「已合并去重」） */
  mergedCount?: number
  /** 被合并记录指向的主记录 ID（merged 状态记录使用，便于追溯） */
  mergedIntoId?: string
  mergedAt?: string
  /** 待审核去重键（仅 pending 主记录持有，审核/驳回/删除后清空） */
  dedupeKey?: string | null
  deleted?: boolean
  deletedAt?: string
  createdAt: string
}

/** 合并底账中的单条角色：master = 最终保留、参与审核的主记录；merged = 被去重的重复提交 */
export type MergedOrderRole = 'master' | 'merged'

/** 合并前原始提交明细（只读底账，含主记录与被合并记录） */
export interface MergedOrderDetail {
  id: string
  /** master=保留的主记录，merged=被合并掉的重复单 */
  role: MergedOrderRole
  /** 下单时间 */
  createdAt: string
  /** 来源：用户端下单 / 经理端代下单（员工子账号代下单） */
  source: 'user' | 'manager'
  /**
   * 合并前的状态：
   * - 被合并单固定为 pending（合并范围只含待审核）
   * - 主记录为其当前状态（如 pending/approved），即最终生效状态
   */
  originalStatus: string
  productName: string
  optionLabel?: string
  userName?: string
  userPhone?: string
  /** 佣金金额（若有）；被合并单未进入审核流程通常为空，主记录审核后可能有值 */
  commissionAmount?: number | null
  /** 被合并时间；主记录未发生合并，恒为空 */
  mergedAt?: string
}

/** 主记录的合并底账查询结果（主记录置顶，其后为按时间升序的被合并记录） */
export interface MergedOrderDetailResult {
  masterOrderId: string
  /** 被合并掉的重复单数量（不含主记录） */
  mergedCount: number
  /** 原始提交总条数 = mergedCount + 1（含主记录） */
  totalCount: number
  list: MergedOrderDetail[]
}

// ============ 购物车相关 ============
export interface CartItem {
  id: string
  userId: string
  managerId?: string
  productId: string
  productName: string
  productPrice: number
  coverImage: string
  optionLabel?: string
  redirectUrl?: string
  addedAt: string
}

// ============ 佣金相关 ============
export enum CommissionStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  PAID = 'paid',
  REJECTED = 'rejected',
}

export interface Commission {
  id: string
  orderId?: string
  userId: string
  managerId?: string
  productId?: string
  productName?: string
  amount: number
  status: CommissionStatus
  approvedBy?: string
  approvedAt?: string
  paidAt?: string
  userName?: string
  productTitle?: string
  createdAt: string
  updatedAt?: string
}

export interface CommissionSummary {
  total: number
  pending: number
  approved?: number
  paid: number
}

// ============ 通用 ============
export interface PaginatedResponse<T> {
  list: T[]
  total: number
  page: number
  pageSize: number
  totalPages?: number
}

export interface ApiResponse<T = unknown> {
  code: number
  message: string
  data: T
  timestamp?: number
}

export interface PaginationParams {
  page: number
  pageSize: number
}

export interface LoginParams {
  phone: string
  password: string
}

export interface LoginResult {
  token?: string
  refreshToken?: string
  user: User
}

export interface RefreshTokenResult {
  token: string
  refreshToken: string
}

// ============ 订单统计 ============
export interface OrderStats {
  total: number
  pending: number
  approved: number
  pendingPayment: number
  settled: number
  rejected: number
  /** 已发放佣金（已结算订单按结算金额聚合，服务端计算） */
  settledAmount: number
}
