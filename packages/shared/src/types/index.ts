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
  /**
   * 「提交后展示的小程序码图片」地址（AI 工作台从资料里识别并落盘，如 /uploads/docqrcodes/xxx.png）。
   * 没有 redirectUrl 的选项靠它作为做单入口：做单提交成功后弹出该图，由用户长按识别继续。
   * 不参与同链接比价（比价只看 redirectUrl）。
   */
  scanImageUrl?: string
  /** 复合码：一次点击可完成多个任务，下单不做四要素合并 */
  compoundCode?: boolean
  /** 仅产品详情响应计算，不落库：有限量时为剩余可做单数 */
  remaining?: number
}

/**
 * 产品状态：线下枚举（offline / admin_offline）与线上状态共用一套定义，
 * 避免前端各自声明导致枚举漂移。
 */
export type ProductStatus = 'draft' | 'published' | 'offline' | 'admin_offline' | 'archived'

/**
 * 订单资源分配：产品对用户端团队的可见范围。
 * - all：全部团队可见（默认值，存量产品一律视为 all）；
 * - specified：仅 product_team_scopes 中列出的团队可见。
 */
export type ProductTeamScopeMode = 'all' | 'specified'

export interface Product {
  id: string
  title: string
  description: string
  coverImage: string
  images?: string[]
  price: number
  originalPrice?: number
  /**
   * 渠道价（元）：渠道经理与平台结算的单价。
   * null/undefined 表示历史产品未落渠道价，结算按放单价（price）处理，差价 0。
   * 仅管理员/经理可见，用户端响应会被抹掉。
   */
  channelPrice?: number | null
  /** 预付比例 0-100；null/undefined 表示未配置（不预付），0 表示明确不预付 */
  prepayRatio?: number | null
  category: string
  categoryId?: string
  categoryNameSnapshot?: string
  status: ProductStatus
  /**
   * 产品所有者类型快照：manager=渠道经理 / publisher=团队放单。
   * 由建品时的 managers.accountType 决定，创建后不再变更；存量产品为 manager。
   */
  ownerType?: 'manager' | 'publisher'
  /** 订单资源分配：可见团队范围；未设置（存量产品）等价于 all */
  teamScope?: ProductTeamScopeMode
  managerId?: string
  stock?: number
  options?: ProductOption[]
  publishedBy?: string
  publishedAt?: string
  offlineReason?: string
  offlineAt?: string
  /**
   * 仅经理提交管理员下架商品时由响应临时携带：表示已生成上架审核工单。
   * 不落库，普通列表/详情接口不会返回。
   */
  listingReviewSubmitted?: boolean
  /**
   * 仅上架写入响应临时携带的同链接冲突提示（同价放行 / 已自动下架低价二手单）。
   * 不落库，普通列表/详情接口不会返回。
   */
  linkConflictNotice?: string
  requireName?: boolean
  requirePhone?: boolean
  createdAt: string
  updatedAt?: string
}

/**
 * 对外（含访客）产品视图：未登录时服务端不下发真实价格，
 * price 为 null 且 priceMasked 为 true；不改变内部 Product 的必填价格语义。
 */
export type PublicProduct = Omit<Product, 'price' | 'originalPrice'> & {
  price: number | null
  originalPrice?: number | null
  /** 价格是否因未登录被服务端脱敏 */
  priceMasked?: boolean
}

/**
 * 派单变更标签：与「一键派单 → 导出表格」的「更新状态」列同口径。
 * 由服务端对比最近两次派单快照产出，仅用户端产品大厅展示，不落库到产品表。
 */
export type DispatchChangeTag = 'new' | 'price_up' | 'price_down' | 'file'

/**
 * 用户端大厅展示偏好的服务端视图（按账号持久化，跨设备一致）。
 * - priceHidden：产品价格是否遮挡，取本人值。
 * - prepayHidden：产品大厅卡片上的预付比例是否隐藏，取本人值；与价格偏好各自独立。
 * - canToggle：该身份是否允许改写。仅用户本人为 true。
 */
export interface PriceVisibility {
  priceHidden: boolean
  prepayHidden: boolean
  canToggle: boolean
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
  /** 账号子类型：manager=渠道经理 / publisher=团队放单（见「我要放单」方案 §3.2） */
  accountType?: 'manager' | 'publisher'
  username?: string
  totalCommission?: number
  managedUserCount?: number
}

// ============ 订单相关 ============
/**
 * 删除前置校验的阻断项：来自订单状态痕迹或关联业务表。
 * 服务端只下发结构化数据，文案由展示层按 label / count 组装。
 */
export interface DeletionBlocker {
  /** 阻断来源名称，如「已审核驳回」「收单记录」 */
  label: string
  /** 关联记录条数；状态类阻断没有条数概念时为 0 */
  count: number
}

export interface Order {
  id: string
  productId: string
  userId: string
  managerId: string
  productName: string
  productPrice: number
  optionLabel?: string
  /**
   * 订单备注：用户交单时对复合码订单逐单填写（子任务名称），
   * 或管理端每日收单确认收单时补充；隶属该条做单数据，随订单在各端做单记录展示。
   */
  remark?: string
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
  /** 历史打款批次号：旧结算链路遗留，挂过批次的订单不得再删除 */
  payoutBatchId?: string | null
  /** 待审核去重键（仅 pending 主记录持有，审核/驳回/删除后清空） */
  dedupeKey?: string | null
  /** 复合码订单快照：下单选项被标记为复合码时为 true，做单记录展示标签 */
  isCompoundCode?: boolean
  deleted?: boolean
  deletedAt?: string
  /** 每日收单页「已收单」标记：按订单明细逐条标记，独立表持久化 */
  received?: boolean
  /** 标记时间（未标记时为空） */
  receivedAt?: string
  /** 标记人（管理员名称，便于追溯） */
  receivedByName?: string
  /** 用户端「已交单」标记：工作室确认该单有效并提交平台收单；与审核状态机正交，不参与任何统计口径 */
  submitted?: boolean
  /** 交单时间（未交单时为空） */
  submittedAt?: string
  /** 确认完成时间：管理员手动确认订单已完成，作为尾款结算触发基准 */
  completedAt?: string
  /** 佣金阶段摘要（管理端与用户端订单列表返回，用于展示预付/尾款进度） */
  commission?: OrderCommissionSummary
  /**
   * 回收站行能否永久删除，由服务端按审核/收单/结算引用判定后下发。
   * 前端不再按状态自行推断，避免出现「按钮可点、请求被拒」。
   */
  canPurge?: boolean
  /** 不可永久删除的原因清单（可删除时为空数组） */
  purgeBlockers?: DeletionBlocker[]
  createdAt: string
}

/** 佣金单阶段状态：待打款 / 已打款 / 已取消 / 已冲正 / 已抵扣（由核销动作流水推导） */
export type OrderCommissionStageStatus = 'pending' | 'paid' | 'canceled' | 'reversed' | 'offset'

/** 佣金单个阶段（预付或尾款）摘要 */
export interface OrderCommissionStage {
  settlementId: string
  amountCents: number
  status: OrderCommissionStageStatus
}

/** 订单佣金阶段摘要：settled 表示所有已存在阶段均已打款 */
export interface OrderCommissionSummary {
  prepay: OrderCommissionStage | null
  tail: OrderCommissionStage | null
  settled: boolean
  /** 下单时固化的预付比例快照（%），null/0 表示未开启预付 */
  prepayRatio: number | null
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
  /** 来源：用户端下单 / 经理端代下单 */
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

// ============ 佣金分阶段核销（管理端） ============
/** 结算阶段：预付 / 尾款（冲正流水不在核销页展示） */
export type CommissionSettleStage = 'prepay' | 'tail'

/** 核销列表行：金额统一为整数分 */
export interface CommissionSettlementListItem {
  settlementId: string
  orderId: string
  settleStage: CommissionSettleStage
  amountCents: number
  status: OrderCommissionStageStatus
  productNameSnapshot: string
  payeeNameSnapshot: string
  payeePhoneSnapshot: string
  payeeAccountSnapshot: string
  orderStatus: string
  orderCompletedAt: string
  createdAt: string
  /** 标记已打款的时间与操作人（未打款时为空） */
  paidAt: string
  paidByName: string
  voucherCount: number
}

/** 核销动作轨迹（标记已打款/取消/恢复/冲正/抵扣） */
export interface CommissionSettlementOperationView {
  id: string
  action: string
  amountCents: number
  voucherId: string
  operatorId: string
  operatorName: string
  operatorRole: string
  ip: string
  remark: string
  createdAt: string
}

export interface CommissionSettlementVoucherView {
  id: string
  fileName: string
  mime: string
  size: number
  uploadedBy: string
  uploadedAt: string
  /** 鉴权下载地址，前端需用 blob 请求 */
  fileUrl: string
}

/** 冲正/抵扣负数流水（挂在被冲正流水详情下） */
export interface CommissionReversalView {
  settlementId: string
  /** 负数，单位分 */
  amountCents: number
  direction: number
  reversalOfId: string
  /** 人工抵扣时指向欠款订单 */
  offsetOrderId: string
  idempotencyKey: string
  createdBy: string
  createdAt: string
}

/** 人工登记的退款事实 */
export interface OrderRefundView {
  id: string
  orderId: string
  refundNo: string
  amountCents: number
  refundedAt: string
  source: string
  remark: string
  createdBy: string
  createdAt: string
}

/** 核销详情：结算单 + 订单 + 快照 + 动作轨迹 + 凭证 + 冲正行 + 退款记录 */
export interface CommissionSettlementDetail {
  settlementId: string
  orderId: string
  settleStage: CommissionSettleStage
  amountCents: number
  status: OrderCommissionStageStatus
  productNameSnapshot: string
  payeeNameSnapshot: string
  payeePhoneSnapshot: string
  payeeAccountSnapshot: string
  idempotencyKey: string
  createdBy: string
  createdAt: string
  paidAt: string
  paidByName: string
  order: {
    id: string
    status: string
    completedAt: string
    createdAt: string
    userName: string
    userPhone: string
    fundAccount: string
    productName: string
    optionLabel: string
    managerId: string
    teamName: string
  } | null
  snapshot: {
    productPriceCents: number
    prepayRatio: number | null
    prepayAmountCents: number
    tailAmountCents: number
  } | null
  operations: CommissionSettlementOperationView[]
  vouchers: CommissionSettlementVoucherView[]
  /** 该流水产生的冲正/抵扣负数行 */
  reversals: CommissionReversalView[]
  /** 该订单的全部退款登记 */
  refunds: OrderRefundView[]
}

/** 人工退款处理结果：已打款整额冲正，待打款尾款直接作废 */
export interface ReverseSettlementResult {
  settlementId: string
  orderId: string
  status: 'reversed' | 'canceled'
  reversalSettlementId: string | null
  refundId: string
  refundNo: string
}

/** 人工抵扣结果 */
export interface OffsetSettlementResult {
  settlementId: string
  orderId: string
  status: 'offset'
  reversalSettlementId: string
  offsetOrderId: string
}

export type CommissionSettlementListResult = PaginatedResponse<CommissionSettlementListItem>

// ============ 预付款应退款任务（审核驳回触发） ============
export interface PrepayRefundTask {
  id: string
  orderId: string
  settlementId: string
  amountCents: number
  status: 'pending' | 'refunded' | 'offset'
  reason: string
  source: string
  refundId: string
  refundNo: string
  handledBy: string
  handledAt: string
  /** 团队尾款结算抵扣结案说明 */
  handledRemark?: string
  /** 抵扣结案的团队尾款结算单 ID */
  teamSettlementId?: string
  createdBy: string
  createdAt: string
  /** 联表带出的收款人/产品信息（登记退款接口返回时可能为空） */
  payeeName?: string
  payeePhone?: string
  payeeAccount?: string
  productName?: string
}

export type PrepayRefundTaskListResult = PaginatedResponse<PrepayRefundTask>

// ============ 佣金结算净额报表（M6，管理端） ============
/** 报表筛选：与核销列表共用阶段/关键词/日期，状态由报表自行拆分为各口径金额 */
export interface CommissionSettlementReportFilters {
  stage?: string
  keyword?: string
  startDate?: string
  endDate?: string
}

/** 报表分组：all=合计，prepay/tail=阶段明细；金额统一为整数分 */
export interface CommissionSettlementReportBucket {
  stage: 'all' | CommissionSettleStage
  settlementCount: number
  /** 应结金额：该分组全部正数流水的金额合计 */
  totalAmountCents: number
  paidAmountCents: number
  pendingAmountCents: number
  canceledAmountCents: number
  reversedAmountCents: number
  offsetAmountCents: number
  /** 净支付 = 已打款 - 已冲正 - 已抵扣 */
  netPaidAmountCents: number
}

/** 退款登记合计（客户实际退款，独立于佣金冲正金额） */
export interface CommissionSettlementRefundSummary {
  count: number
  amountCents: number
}

export interface CommissionSettlementReport {
  summary: CommissionSettlementReportBucket
  byStage: CommissionSettlementReportBucket[]
  refunds: CommissionSettlementRefundSummary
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
  /**
   * 收藏时对应产品的当前状态（列表接口按 productId 关联产品表回填）。
   * 下架产品仍保留在收藏列表，前端据此标记「已下架」并禁止做单；
   * 空串表示产品已不存在，同样视为不可售。
   */
  productStatus?: string
}

// ============ 我的排单（产品大厅待做队列）相关 ============
/** 队列条目的产品摘要：仅在产品可见时下发（已删除/不在团队可见范围时为 null） */
export interface OrderQueueProduct {
  id: string
  title: string
  coverImage: string
  price: number | null
  prepayRatio: number | null
}

/**
 * 我的排单条目。
 * - sortOrder 从 0 开始连续，前端展示序号 = sortOrder + 1；
 * - product 为 null 表示该产品已删除或对当前用户不可见（只能移出）；
 * - productStatus 为空串表示产品不存在或不可见，非 published 表示已下架。
 */
export interface OrderQueueItem {
  id: string
  productId: string
  sortOrder: number
  status: 'pending'
  product: OrderQueueProduct | null
  productStatus: string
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

// ============ 站内通知（资金状态变更） ============
/**
 * prepayment=预付款已打款；settlement=结算款（尾款）已打款；
 * system=系统提示（如历史资金记录补记汇总，不对应单笔打款）
 */
export type NotificationType = 'prepayment' | 'settlement' | 'system'

/**
 * 批次类型：
 * - prepay：预付款打款批次（PAY...，按一次批量打款或同一打款日+操作人生成）；
 * - settlement：结算批次（ST...，即 settlement_batches.batchNo）；
 * - system：系统提示（无批次，如历史补记汇总）。
 */
export type NotificationBatchType = 'prepay' | 'settlement' | 'system'

export interface NotificationItem {
  id: string
  type: NotificationType
  title: string
  content: string
  isRead: boolean
  createdAt: string
  /** 批次类型；历史未回填数据可能为 null */
  batchType: NotificationBatchType | null
  /** 批次号；无批次（系统提示）为 null */
  batchNo: string | null
  /** 该条通知对应的资金金额（分）；系统提示为 null */
  amountCents: number | null
}

export interface NotificationListResult extends PaginatedResponse<NotificationItem> {
  /** 当前用户未对账批次数（与底部角标同口径：同批次多条只算 1，无批次折叠为 1） */
  unreconciledCount: number
}

/** 结算中心按批次聚合后的一组通知 */
export interface NotificationBatch {
  batchType: NotificationBatchType
  /** 批次号；system 类型为空字符串 */
  batchNo: string
  /** 本批次通知条数 */
  count: number
  /** 本批次未读条数（只影响明细视觉，不影响角标） */
  unreadCount: number
  /** 本批次金额合计（分）；无金额的批次为 0 */
  amountCents: number
  /** 本批次最新一条通知时间（ISO 8601） */
  latestAt: string
  /** 整批是否已对账；系统通知不参与对账，固定为 true */
  reconciled: boolean
  /** 本批次内的通知（时间倒序） */
  list: NotificationItem[]
}

export interface NotificationBatchListResult extends PaginatedResponse<NotificationBatch> {
  /** 当前用户未对账批次数 */
  unreconciledCount: number
}

export interface NotificationReadResult {
  /** 本次实际标记为已读的条数 */
  updated: number
  /** 标记后的未对账批次数（已读不改对账状态） */
  unreconciledCount: number
}

export interface NotificationUnreadCount {
  /** 未对账批次数（不是条数；系统通知不参与对账） */
  unreconciledCount: number
}

/** 对账请求：type 只允许预付/结算两类，batchNo 为空表示该类型下全部未对账批次 */
export interface NotificationReconcileInput {
  type: 'prepay' | 'settlement'
  batchNo?: string
}

export interface NotificationReconcileResult {
  /** 本次确认的批次数 */
  reconciledBatches: number
  /** 本次确认的条数 */
  reconciledRows: number
  /** 对账后的未对账批次数（角标即时更新） */
  unreconciledCount: number
}

// ============ 渠道经理站内消息 ============

/** 经理端消息类型：产品被同链接高价产品替代下架 / 系统提示 */
export type ManagerNotificationType = 'product_offline' | 'system'

/** 经理端单条消息 */
export interface ManagerNotificationItem {
  id: string
  type: ManagerNotificationType
  title: string
  content: string
  isRead: boolean
  /** ISO 8601 瞬时字符串 */
  createdAt: string
}

export interface ManagerNotificationListResult extends PaginatedResponse<ManagerNotificationItem> {
  /** 本人未读消息数（顶栏角标同口径） */
  unreadCount: number
}

export interface ManagerNotificationUnreadCount {
  /** 未读消息条数 */
  unreadCount: number
}

export interface ManagerNotificationReadResult {
  /** 本次实际标记为已读的条数 */
  updated: number
  /** 标记后的未读条数（角标即时更新） */
  unreadCount: number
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

// ============ 线下结算记账闭环（一期） ============
/** 批次状态：pending_funding → funded_pending_review → funded → paying/completed，另有 partial / canceled / no_payment */
export type SettlementBatchStatus =
  | 'pending_funding'
  | 'funded_pending_review'
  | 'funded'
  | 'paying'
  | 'partial'
  | 'completed'
  | 'canceled'
  | 'no_payment'

/** 明细状态：included / zero_due 为经理结算（manager_only）的终态 */
export type SettlementItemStatus =
  | 'pending'
  | 'paid'
  | 'confirmed'
  | 'failed'
  | 'canceled'
  | 'included'
  | 'zero_due'

/** 批次资金模式：经理 → 平台交款 / 历史团队结算批次（经理端只读） */
export type SettlementSettleMode = 'manager_only' | 'legacy_team_payout'

/** 凭证用途：经理→平台 付款凭证 / 平台→推广者 打款凭证 */
export type SettlementVoucherScope = 'batch_funding' | 'item_payout' | 'team_tail_payout'

/** 金额字段统一为整数分（*Cents），前端只做展示换算，不做二次计算落库 */
export interface SettlementBatch {
  id: string
  batchNo: string
  managerId: string
  managerNameSnapshot: string
  status: SettlementBatchStatus
  settleMode: SettlementSettleMode
  totalPayableCents: number
  itemCount: number
  paidItemCount: number
  confirmedItemCount: number
  fundingAmountCents: number | null
  fundingAccount: string
  fundingVoucherNo: string
  fundingRegisteredAt: string | null
  fundingConfirmedAt: string | null
  fundingReviewRemark: string
  cancelReason: string
  /**
   * @deprecated 「接收确认」功能已移除，字段仅随数据库列保留，不再使用。
   * 撤销锁定改由「登记付款」与「复核通过」后的批次状态表达。
   */
  receivedAt: string | null
  /** @deprecated 同 receivedAt，保留字段但不再使用 */
  receivedBy: string
  /** 详情接口按当前操作人返回的撤销入口开关（后端仍会二次校验） */
  canCancel?: boolean
  createdAt: string
  completedAt: string | null
}

export interface SettlementItem {
  id: string
  batchId: string
  orderId: string
  userId: string
  payeeNameSnapshot: string
  payeePhoneSnapshot: string
  payeeAccountSnapshot: string
  productNameSnapshot: string
  grossAmountCents: number
  feeCents: number
  payableAmountCents: number
  paidAmountCents: number
  status: SettlementItemStatus
  paymentMethod: string
  payoutVoucherNo: string
  paidAt: string | null
  confirmedAt: string | null
  /** active 为空表示该明细已被取消（批次取消时释放订单） */
  active: boolean | null
  /** 明细列表接口额外返回 */
  batchNo?: string
  managerId?: string
}

export interface SettlementVoucher {
  id: string
  scope: SettlementVoucherScope
  batchId: string
  itemId: string
  fileName: string
  mime: string
  size: number
  uploadedAt: string
  reviewStatus: 'pending' | 'approved' | 'rejected'
  /** 后端返回的是鉴权下载地址，前端必须用 blob 请求，不能直接当静态 URL 使用 */
  fileUrl: string
}

/** 可入批订单（经理审核通过/驳回，未入批；驳回单 0 元） */
export interface SettlementCandidate {
  id: string
  userId: string
  managerId: string
  productName: string
  optionLabel?: string
  productPrice: number
  /** 经理端应付金额（分）：驳回单为 0，其余为推广费全额 */
  payableAmountCents: number
  userName: string
  userPhone: string
  teamName: string
  fundAccount: string
  status: string
  payoutBatchId: string | null
  reviewedAt: string | null
  createdAt: string
  commissionId: string | null
  commissionAmount: number | null
  commissionStatus: string | null
}

export interface SettlementBatchDetail {
  batch: SettlementBatch
  items: SettlementItem[]
  vouchers: SettlementVoucher[]
}

// ============ 团队尾款预览（复核通过批次，只读，不落库） ============
export type TeamTailPreviewKind = 'qualified' | 'rejected' | 'pending' | 'exception'

export interface TeamTailPreviewOrder {
  orderId: string
  teamKey: string
  managerId: string
  teamName: string
  productName: string
  orderStatus: string
  completedAt: string | null
  kind: TeamTailPreviewKind
  /** 快照尾款（原始应付基准，不含并入的预付） */
  snapshotTailCents: number
  /** 快照预付金额（下单时固化） */
  snapshotPrepayCents: number
  /** 预付阶段最新状态：none / pending / paid / canceled / reversed / offset */
  prepayStatus: string
  /** 未打款预付并入尾款的金额；> 0 即「0 预付订单」标记 */
  prepayRolledIntoTailCents: number
  /** 合格单已付尾款（从应付中扣除） */
  paidTailDeductionCents: number
  /** 合格单本次应结尾款（含并入的未打款预付） */
  qualifiedTailCents: number
  /** 驳回单已付预付 */
  paidPrepayCents: number
  /** 驳回单已付尾款 */
  rejectedPaidTailCents: number
  /** 已实际退款 */
  refundedCents: number
  /** 冲正金额（无退款记录时参与扣减） */
  reversalCents: number
  /** 抵扣回收（已封顶） */
  offsetRecoveredCents: number
  /** 驳回单扣减合计 */
  deductionCents: number
  /** 本单对团队净额的影响 */
  netCents: number
  /** 未到期订单的潜在尾款（不计入净额） */
  pendingTailCents: number
  exceptionLabels: string[]
}

export interface TeamTailPreviewTeam {
  teamKey: string
  managerId: string
  teamName: string
  orderCount: number
  qualifiedCount: number
  qualifiedTailCents: number
  /** 合格单中未打款预付并入尾款的合计（留痕「0 预付」） */
  prepayRolledIntoTailCents: number
  paidTailDeductionCents: number
  rejectedCount: number
  rejectedPaidPrepayCents: number
  rejectedPaidTailCents: number
  refundedCents: number
  reversalCents: number
  offsetRecoveredCents: number
  rejectedDeductionCents: number
  pendingCount: number
  pendingTailCents: number
  exceptionCount: number
  /** 抵扣往期挂账前的本期净额 */
  preCarryNetAmountCents: number
  /** 本期抵扣的往期挂账合计（正数） */
  carryInCents: number
  /** 抵扣来源（来源单号 + 金额），用于追溯 */
  carryInSources: TeamTailCarryInSource[]
  /** 抵扣往期挂账后的净额 */
  netAmountCents: number
  settlementDirection: 'payable' | 'carryover'
  carryoverCents: number
}

export interface TeamTailCarryInSource {
  settlementId: string
  settlementNo: string
  amountCents: number
}

export interface TeamTailPreviewTotals {
  teamCount: number
  orderCount: number
  qualifiedCount: number
  qualifiedTailCents: number
  /** 合格单中未打款预付并入尾款的合计（留痕「0 预付」） */
  prepayRolledIntoTailCents: number
  paidTailDeductionCents: number
  rejectedCount: number
  rejectedPaidPrepayCents: number
  rejectedPaidTailCents: number
  refundedCents: number
  offsetRecoveredCents: number
  rejectedDeductionCents: number
  pendingCount: number
  pendingTailCents: number
  exceptionCount: number
  carryInCents: number
  netAmountCents: number
}

export interface TeamTailPreviewResult {
  batch: {
    id: string
    batchNo: string
    status: string
    settleMode: string
    managerId: string
    managerNameSnapshot: string
    completedAt: string | null
    fundingConfirmedAt: string | null
  }
  teams: TeamTailPreviewTeam[]
  orders: TeamTailPreviewOrder[]
  totals: TeamTailPreviewTotals
  generatedAt: string
}

// ============ 团队尾款结算单（P1：draft 快照） ============
/** 团队收款信息摘要（脱敏）；登记打款时用于核对线下收款方式 */
export interface TeamPaymentSummary {
  /** 团队主账户 ID，用于按团队查看完整收款信息 */
  teamUserId: string
  contactName: string
  payMethod: string
  payMethodLabel: string
  alipayAccountMasked: string
  cardNoMasked: string
  hasAlipayQr: boolean
  hasWechatQr: boolean
}

export interface TeamTailSettlementRecord {
  id: string
  settlementNo: string
  sourceBatchId: string
  managerId: string
  managerNameSnapshot: string
  teamKey: string
  teamNameSnapshot: string
  /** 团队收款信息摘要（脱敏）；未建卡为 null，读取失败时不返回该字段 */
  teamPayment?: TeamPaymentSummary | null
  status: string
  calcVersion: string
  orderCount: number
  qualifiedCount: number
  rejectedCount: number
  pendingCount: number
  exceptionCount: number
  qualifiedTailCents: number
  /** 合格单中未打款预付并入尾款的合计（留痕「0 预付」） */
  prepayRolledIntoTailCents: number
  paidTailDeductionCents: number
  rejectedPaidPrepayCents: number
  rejectedPaidTailCents: number
  refundedCents: number
  reversalCents: number
  offsetRecoveredCents: number
  rejectedDeductionCents: number
  pendingTailCents: number
  netAmountCents: number
  settlementDirection: string
  carryoverCents: number
  /** 本期抵扣的往期挂账合计（分） */
  carryInCents: number
  /** 抵扣来源摘要：来源单号:金额 */
  carryInSourceSummary: string
  /** 本单挂账被哪张下一期结算单抵扣 */
  carryoverUsedBySettlementId: string
  carryoverUsedBySettlementNo: string
  carryoverUsedAt: string | null
  /** 累计调整额（分），正数增加应付、负数减少应付 */
  adjustmentCents: number
  recalcCount: number
  calculatedBy: string
  calculatedAt: string
  lastRecalculatedBy: string
  lastRecalculatedAt: string | null
  confirmedBy: string
  confirmedAt: string | null
  paidBy: string
  paidAt: string | null
  paidAmountCents: number
  /** 当前生效凭证；历史凭证仍在 settlement_vouchers，可通过 vouchers 查看 */
  voucherId: string
  voucherNo: string
  /** 该团队的全部凭证（含历史），按上传时间升序；列表接口返回 */
  vouchers?: TeamTailSettlementVoucherRecord[]
  payRemark: string
  carryoverMemo: string
  carryoverStatus: string
  remark: string
  createdAt: string
  updatedAt: string
}

export interface TeamTailSettlementItemRecord {
  id: string
  teamSettlementId: string
  orderId: string
  teamNameSnapshot: string
  productNameSnapshot: string
  orderStatusSnapshot: string
  kind: TeamTailPreviewKind
  completedAtSnapshot: string | null
  snapshotTailCents: number
  /** 快照预付金额（下单时固化） */
  snapshotPrepayCents: number
  /** 未打款预付并入尾款的金额；> 0 即「0 预付订单」标记 */
  prepayRolledIntoTailCents: number
  /** 生成快照时的预付阶段状态：none / pending / paid / canceled / reversed / offset */
  prepayStatus: string
  paidTailDeductionCents: number
  qualifiedTailCents: number
  paidPrepayCents: number
  rejectedPaidTailCents: number
  refundedCents: number
  reversalCents: number
  offsetRecoveredCents: number
  deductionCents: number
  netCents: number
  pendingTailCents: number
  exceptionLabels: string
  commissionSettlementId: string
  prepayRefundTaskId: string
  createdAt: string
  /**
   * 详情/导出时按 orderId 回查 orders 得到的「是否复合码订单」。
   * 快照表不落这列，历史快照同样可展示，无需重新生成。
   */
  isCompoundCode?: boolean
  /** 详情/导出时按 orderId 回查 orders.remark 得到的券商备注；非复合码订单为空 */
  orderRemark?: string
}

export interface TeamTailSettlementRecalcLogRecord {
  id: string
  teamSettlementId: string
  beforeNetAmountCents: number
  afterNetAmountCents: number
  reason: string
  operatorId: string
  operatorName: string
  createdAt: string
}

export interface TeamTailSettlementDeductionLogRecord {
  id: string
  teamSettlementId: string
  orderId: string
  deductionCents: number
  prepayRefundTaskId: string
  taskStatus: string
  remark: string
  operatorId: string
  operatorName: string
  createdAt: string
}

export interface TeamTailSettlementAdjustmentRecord {
  id: string
  teamSettlementId: string
  beforeNetAmountCents: number
  afterNetAmountCents: number
  adjustAmountCents: number
  reason: string
  operatorId: string
  operatorName: string
  createdAt: string
}

export interface TeamTailSettlementVoucherRecord {
  id: string
  fileName: string
  fileUrl: string
  mime: string
  size: number
  uploadedBy: string
  uploadedAt: string
}

export interface TeamTailSettlementCarryoverLinkRecord {
  id: string
  sourceSettlementId: string
  sourceSettlementNo: string
  targetSettlementId: string
  targetSettlementNo: string
  amountCents: number
  createdAt: string
}

export interface TeamTailSettlementDetail {
  settlement: TeamTailSettlementRecord
  items: TeamTailSettlementItemRecord[]
  recalcLogs: TeamTailSettlementRecalcLogRecord[]
  deductionLogs: TeamTailSettlementDeductionLogRecord[]
  adjustments: TeamTailSettlementAdjustmentRecord[]
  vouchers: TeamTailSettlementVoucherRecord[]
  /** 本单抵扣的往期挂账来源 */
  carryInLinks: TeamTailSettlementCarryoverLinkRecord[]
  /** 本单挂账被下一期抵扣的去向（已使用时非空） */
  carryoverUsedLinks: TeamTailSettlementCarryoverLinkRecord[]
}

export interface TeamTailSettlementOrderConflict {
  orderId: string
  teamSettlementId: string
  settlementNo: string
  status: string
}

export interface ConfirmTeamTailSettlementResult {
  settlement: TeamTailSettlementRecord
  idempotent: boolean
  closedDeductionCount: number
  closedAsNoPayment: boolean
}

export interface PayTeamTailSettlementInput {
  amountCents: number
  voucherId?: string
  voucherNo?: string
  remark?: string
}

export interface PayTeamTailSettlementResult {
  settlement: TeamTailSettlementRecord
  alreadyPaid: boolean
  paidOrderCount: number
  paidTailCents: number
}

export interface ReopenTeamTailSettlementResult {
  settlement: TeamTailSettlementRecord
}

export interface AdjustTeamTailSettlementResult {
  settlement: TeamTailSettlementRecord
  adjustment: TeamTailSettlementAdjustmentRecord
}

export type TeamTailBatchOutcome =
  | 'confirmed'
  | 'closed_no_payment'
  | 'paid'
  | 'already_paid'
  | 'skipped'
  | 'failed'

export interface TeamTailBatchItemResult {
  id: string
  settlementNo: string
  ok: boolean
  outcome: TeamTailBatchOutcome
  reason?: string
  message?: string
  alreadyPaid?: boolean
  idempotent?: boolean
  closedDeductionCount?: number
  paidOrderCount?: number
  paidTailCents?: number
}

export interface TeamTailBatchSummary {
  total: number
  confirmed: number
  closed: number
  paid: number
  alreadyPaid: number
  skipped: number
  failed: number
}

export interface TeamTailBatchConfirmResult {
  batchId: string
  results: TeamTailBatchItemResult[]
  summary: TeamTailBatchSummary
}

export interface TeamTailBatchPayItemInput {
  id: string
  amountCents: number
  voucherId?: string
  voucherNo?: string
  remark?: string
}

export interface TeamTailBatchPayInput {
  /** 每张结算单必须各自提供凭证与流水号，不再支持共用凭证 */
  items: TeamTailBatchPayItemInput[]
  remark?: string
}

export interface TeamTailBatchPayResult {
  batchId: string
  results: TeamTailBatchItemResult[]
  summary: TeamTailBatchSummary
}

export interface GenerateTeamTailSettlementsResult {
  createdCount: number
  existingCount: number
  settlements: TeamTailSettlementRecord[]
  /** 已存在而跳过的团队及原因 */
  skippedTeams: Array<{ teamKey: string; teamName: string; reason: 'existing' }>
}

export interface TeamTailBackfillTeamPreview {
  teamKey: string
  teamName: string
  orderCount: number
  qualifiedCount: number
  exceptionCount: number
  preCarryNetAmountCents: number
  carryInCents: number
  carryInSourceSummary: string
  netAmountCents: number
  settlementDirection: 'payable' | 'carryover'
  carryoverCents: number
  action: 'create' | 'skip_existing'
  existingSettlementId: string
  existingSettlementNo: string
  existingStatus: string
  anomalyLabels: string[]
}

export interface TeamTailBackfillPreview {
  batchId: string
  batchNo: string
  teams: TeamTailBackfillTeamPreview[]
  createCount: number
  skipCount: number
  anomalyTeamCount: number
  generatedAt: string
}

/** 只读体检命中的更早期次挂账来源 */
export interface TeamTailCarryoverHealthSource {
  settlementId: string
  settlementNo: string
  sourceBatchNo: string
  /** 来源单所属批次的业务时间（到账/完成/创建） */
  periodAt: string
  amountCents: number
  status: string
}

/** 疑似漏抵扣历史挂账的结算单（仅提示，不自动回填） */
export interface TeamTailCarryoverHealthAnomaly {
  settlementId: string
  settlementNo: string
  teamKey: string
  teamName: string
  status: string
  carryInCents: number
  netAmountCents: number
  sources: TeamTailCarryoverHealthSource[]
}

export interface TeamTailCarryoverHealthResult {
  batchId: string
  batchNo: string
  checkedCount: number
  anomalyCount: number
  anomalies: TeamTailCarryoverHealthAnomaly[]
  generatedAt: string
}

// ============ 平台应付聚合（预付/尾款已打款，只读虚拟批次） ============
export type CommissionPaidStage = 'prepay' | 'tail'

/**
 * 由 commission_settlements + commission_settlement_operations 实时聚合，
 * 不落 settlement_batches，因此没有批次类操作（到账确认/打款/作废）。
 */
export interface CommissionPaidBatch {
  id: string
  batchNo: string
  source: 'commission'
  settleStage: CommissionPaidStage
  settleStageText: string
  managerId: string
  managerNameSnapshot: string
  teamName: string
  payDate: string
  status: 'paid'
  itemCount: number
  paidItemCount: number
  totalPayableCents: number
  amountCents: number
  paidAt: string
  createdAt: string
  operatorNames: string[]
}

export interface CommissionPaidBatchItem {
  settlementId: string
  orderId: string
  settleStage: CommissionPaidStage
  settleStageText: string
  amountCents: number
  payeeNameSnapshot: string
  payeePhoneSnapshot: string
  productNameSnapshot: string
  managerNameSnapshot: string
  teamName: string
  operatorName: string
  operatorRole: string
  remark: string
  paidAt: string
}

export type CommissionPaidBatchListResult = PaginatedResponse<CommissionPaidBatch>

// ============ 平台应收（经理 → 平台，platform_receipts） ============
/** unregistered：应缴未登记（默认）；registered：已登记待确认；confirmed：已确认到账 */
export type PlatformReceiptStatus = 'unregistered' | 'registered' | 'confirmed'

export interface PlatformReceipt {
  id: string
  receiptNo: string
  source: 'receipt'
  managerId: string
  managerNameSnapshot: string
  teamName: string
  periodStart: string
  periodEnd: string
  periodKey: string
  /** 系统按周期内审核通过订单渠道价合计计算的值（生成时快照，重算或人工调整后不再等于当前应缴） */
  systemDueAmountCents: number
  /** 周期内合格订单推广费全额（冲减前） */
  grossAmountCents: number
  /** 已发生退款冲减（order_refunds 实退金额，不限发生时间） */
  refundAmountCents: number
  /** 已发生冲正冲减（无退款记录时取 offsetOrderId 为空的 direction=-1 流水，不限发生时间） */
  reversalAmountCents: number
  /** 已发生抵扣冲减（offsetOrderId 非空的 direction=-1 流水，与冲正互斥计数，不限发生时间） */
  offsetAmountCents: number
  /**
   * 当前净应收：永远反映最新净额，含周期后发生的退款、冲正与抵扣（可能被人工调整）。
   * 口径不按周期截止时间冻结，历史点位见调整留痕。
   */
  dueAmountCents: number
  orderCount: number
  status: PlatformReceiptStatus
  statusText: string
  /** 未登记时为 null，不能与 0 混淆 */
  paidAmountCents: number | null
  paidAccount: string
  paidVoucherNo: string
  voucherId: string
  registeredBy: string
  registeredAt: string | null
  confirmedBy: string
  confirmedAt: string | null
  reviewRemark: string
  remark: string
  createdBy: string
  createdAt: string
  updatedAt: string
  version: number
}

export interface PlatformReceiptAdjustment {
  id: string
  receiptId: string
  fromAmountCents: number
  toAmountCents: number
  /** manual：人工调整；recalculate：系统重算 */
  source: 'manual' | 'recalculate' | string
  operatorId: string
  operatorName: string
  remark: string
  createdAt: string
}

export interface PlatformReceiptVoucher {
  id: string
  scope: 'receipt_funding'
  fileUrl: string
  fileName: string
  mime: string
  size: number
  uploadedBy: string
  uploadedAt: string
}

export interface PlatformReceiptDetail {
  receipt: PlatformReceipt
  adjustments: PlatformReceiptAdjustment[]
  vouchers: PlatformReceiptVoucher[]
  replayed?: boolean
  changed?: boolean
}

export type PlatformReceiptListResult = PaginatedResponse<PlatformReceipt>

/** 净额对账 · 应收侧（platform_receipts 聚合，日期为审核期间） */
export interface PlatformLedgerReceivableSide {
  receiptCount: number
  periodStart: string
  periodEnd: string
  dueCents: number
  receivedCents: number
  pendingCents: number
}

/** 净额对账 · 应付侧（预付 + 尾款打款聚合，日期为实际打款日） */
export interface PlatformLedgerPayableSide {
  itemCount: number
  amountCents: number
  prepayCents: number
  tailCents: number
  firstPayDate: string
  lastPayDate: string
}

export interface PlatformLedgerEntry {
  key: string
  managerId: string
  managerNameSnapshot: string
  teamName: string
  receivable: PlatformLedgerReceivableSide | null
  payable: PlatformLedgerPayableSide | null
  /** 应收应缴 − 应付合计 */
  netCents: number
}

export interface PlatformLedgerSummary {
  receivable: {
    receiptCount: number
    dueCents: number
    receivedCents: number
    pendingCents: number
  }
  payable: {
    itemCount: number
    amountCents: number
    prepayCents: number
    tailCents: number
  }
  netCents: number
}

export interface PlatformLedgerOverview {
  summary: PlatformLedgerSummary
  entries: PlatformLedgerEntry[]
}

export interface SettlementReconciliationRow {
  managerId: string
  managerNameSnapshot: string
  batchCount: number
  itemCount: number
  totalPayableCents: number
  fundingConfirmedCents: number
  paidCents: number
  confirmedCents: number
}

export interface SettlementReconciliation {
  summary: {
    batchCount: number
    itemCount: number
    totalPayableCents: number
    fundingConfirmedCents: number
    paidCents: number
    confirmedCents: number
    failedCount: number
    canceledCount: number
  }
  byManager: SettlementReconciliationRow[]
}

// ============ 宣传资料 ============
/** 攻略 / 轮播的发布状态：草稿仅后台可见，归档为软删除 */
export type PromoStatus = 'draft' | 'published' | 'archived'

/** 攻略正文形态：一期只用 rich_text，images 为长图预留 */
export type PromoContentFormat = 'rich_text' | 'images'

/** 公开攻略列表项（不含正文） */
export interface PromoMaterialSummary {
  id: string
  title: string
  summary: string
  coverImage: string
  sort: number
  updatedAt: string
}

/** 公开攻略详情 */
export interface PromoMaterial extends PromoMaterialSummary {
  content: string
  contentFormat: PromoContentFormat
}

export type PromoBannerLinkType = 'none' | 'material' | 'url' | 'feedback'

/** 公开轮播项：materialTitle 取自关联攻略，用于叠加文案 */
export interface PromoBanner {
  id: string
  title: string
  imageUrl: string
  linkType: PromoBannerLinkType
  materialId: string | null
  linkUrl: string
  materialTitle?: string
  sort: number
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
  settledAmount?: number
}
