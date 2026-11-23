/**
 * 通用常量
 */

/** 分页默认值 */
export const DEFAULT_PAGE_SIZE = 10
export const PAGE_SIZE_OPTIONS = [10, 20, 50, 100]

/** 文件上传大小限制 (MB) */
export const MAX_UPLOAD_SIZE = 5

/** 支持的图片格式 */
export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

/**
 * 结算凭证上传限制（与后端结算凭证 10MB 口径一致）
 * admin / manager 共用，避免两端限制漂移
 */
export const VOUCHER_UPLOAD = {
  maxSize: 10 * 1024 * 1024,
  accept: 'image/jpeg,image/png,image/webp,application/pdf',
  mimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
} as const

/**
 * 收款码图片上传限制（与后端收款码 5MB 口径一致）
 * user 端上传收款码使用
 */
export const PAYMENT_IMAGE_UPLOAD = {
  maxSize: 5 * 1024 * 1024,
  accept: 'image/png,image/jpeg,image/webp',
  mimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
} as const

/** 大陆手机号校验：三端统一口径 */
export const PHONE_PATTERN = /^1[3-9]\d{9}$/

/**
 * 订单自动合并去重：三端（用户端 / 经理端 / 管理端）统一标记
 * - 判定：主记录 mergedCount > 0 即表示该订单合并过重复单
 * - 文案：统一为「已合并去重」/「已合并去重 · N 条」
 * - 颜色语义：三端均使用成功色（绿色）标签
 */
export const MERGED_ORDER_TAG_TEXT = '已合并去重'

/** 是否为合并过重复单的主记录 */
export function isMergedOrder(order?: { mergedCount?: number | null } | null): boolean {
  return Number(order?.mergedCount || 0) > 0
}

/** 统一合并标记文案：有合并条数时追加「 · N 条」 */
export function formatMergedOrderTag(mergedCount?: number | null): string {
  const count = Number(mergedCount || 0)
  return count > 0 ? `${MERGED_ORDER_TAG_TEXT} · ${count} 条` : MERGED_ORDER_TAG_TEXT
}

/**
 * 被合并记录来源：三端统一文案
 * - user：用户端下单（含分享链接访客单）
 * - manager：经理端代下单（当前由员工子账号代下单落库）
 */
export const MERGED_ORDER_SOURCE_LABELS: Record<'user' | 'manager', string> = {
  user: '用户端下单',
  manager: '经理端代下单',
}

/** 合并明细来源文案，未知值回退为用户端下单 */
export function formatMergedOrderSourceLabel(source?: string | null): string {
  return source === 'manager' ? MERGED_ORDER_SOURCE_LABELS.manager : MERGED_ORDER_SOURCE_LABELS.user
}

/** 合并明细空态文案 */
export const MERGED_ORDER_EMPTY_TEXT = '暂无合并记录'

/** 合并底账角色文案：主记录保留生效，其余为被去重的重复提交 */
export const MERGED_ORDER_ROLE_LABELS: Record<'master' | 'merged', string> = {
  master: '保留',
  merged: '已合并',
}

/** 合并底账角色文案，未知值按被合并记录处理 */
export function formatMergedOrderRoleLabel(role?: string | null): string {
  return role === 'master' ? MERGED_ORDER_ROLE_LABELS.master : MERGED_ORDER_ROLE_LABELS.merged
}

/** 合并底账角色说明：三端统一，避免用户误解「只合了 1 条」 */
export const MERGED_ORDER_ROLE_HINT = '「保留」为最终生效、参与审核的记录；「已合并」为被去重的重复提交'

/** 仅主记录、没有重复合并时的文案 */
export const MERGED_ORDER_ONLY_MASTER_TEXT = '该订单无重复合并记录，原始提交 1 条'

/**
 * 合并底账汇总文案：明确写出「原始提交 N 条 → 合并为 1 条」，
 * 避免出现「共合并 1 条」这种与原始条数对不上的读法
 */
export function formatMergedOrderSummary(totalCount: number, mergedCount: number): string {
  const merged = Number(mergedCount) || 0
  if (merged <= 0) return MERGED_ORDER_ONLY_MASTER_TEXT
  const total = Number(totalCount) > 0 ? Number(totalCount) : merged + 1
  return `原始提交 ${total} 条 → 合并为 1 条（保留 1 条，已合并 ${merged} 条）`
}

/**
 * ICP 备案号：环境变量 VITE_ICP_NUMBER 未配置时的兜底值
 * 三端共用同一备案号，避免各端各写一份
 */
export const DEFAULT_ICP_NUMBER = '豫ICP备2026039429号'

/** 工信部备案查询地址 */
export const ICP_FILING_URL = 'https://beian.miit.gov.cn/'

// ============ 线下结算记账闭环（一期） ============

/** 批次状态文案与标签色（manager / admin 共用，避免两端漂移） */
export const SETTLEMENT_BATCH_STATUS: Record<
  string,
  { label: string; tag: 'primary' | 'success' | 'warning' | 'info' | 'danger' }
> = {
  pending_funding: { label: '待付款', tag: 'warning' },
  funded_pending_review: { label: '待复核', tag: 'primary' },
  funded: { label: '已收款', tag: 'success' },
  paying: { label: '打款中', tag: 'primary' },
  partial: { label: '部分打款', tag: 'warning' },
  completed: { label: '已完成', tag: 'success' },
  canceled: { label: '已取消', tag: 'info' },
  no_payment: { label: '无需付款', tag: 'info' },
}

/** 明细状态文案与标签色 */
export const SETTLEMENT_ITEM_STATUS: Record<
  string,
  { label: string; tag: 'primary' | 'success' | 'warning' | 'info' | 'danger' }
> = {
  pending: { label: '待打款', tag: 'warning' },
  paid: { label: '已打款', tag: 'primary' },
  confirmed: { label: '已到账', tag: 'success' },
  failed: { label: '打款失败', tag: 'danger' },
  canceled: { label: '已取消', tag: 'info' },
  included: { label: '已计入', tag: 'success' },
  zero_due: { label: '无需付款', tag: 'info' },
}

/** 批次筛选下拉（按主流程顺序） */
export const SETTLEMENT_BATCH_STATUS_OPTIONS = [
  'pending_funding',
  'funded_pending_review',
  'funded',
  'paying',
  'partial',
  'completed',
  'canceled',
  'no_payment',
].map((value) => ({ value, label: SETTLEMENT_BATCH_STATUS[value].label }))

/**
 * 后端 409 的 details.reason → 用户可读提示
 * 服务端 message 是兜底，这里只在能给出更具体操作指引时覆盖
 */
export const SETTLEMENT_ERROR_MESSAGES: Record<string, string> = {
  ORDER_ALREADY_IN_BATCH: '所选订单中有已被其他批次占用的，请刷新列表后重试',
  ORDER_NOT_ELIGIBLE: '所选订单状态已变化（需为已通过 / 待发放 / 已结算 / 已驳回），请刷新列表后重试',
  ORDER_NOT_FOUND: '部分订单已不存在，请刷新列表后重试',
  AMOUNT_MISMATCH: '付款金额与批次应付总额不一致，请按应付金额登记',
  MIXED_MANAGERS: '所选订单属于不同经理，不能合并为同一批次',
  BATCH_LIMIT_EXCEEDED: '单个批次订单数超出上限，请拆分为多个批次',
  BATCH_NO_CONFLICT: '批次号生成冲突，请重新提交',
  BATCH_RETRY_EXHAUSTED: '批次创建繁忙，请稍后重试',
  BATCH_NOT_FUNDED: '批次尚未确认收到经理款项，暂时不能登记打款',
  BATCH_HAS_PAID_ITEMS: '批次内已有打款记录的明细，不能撤销',
  BATCH_HAS_CONFIRMED_ITEMS: '批次内已有确认到账的明细，不能撤销',
  BATCH_FUNDING_REGISTERED: '批次已登记付款，不能撤销',
  BATCH_NOT_CANCELABLE: '当前批次状态不允许撤销，请刷新后重试',
  BATCH_HAS_TEAM_SETTLEMENT:
    '批次内订单已进入团队结算（预付/尾款），撤销会破坏团队结算批次入口，已禁止撤销',
  OVERPAY: '打款金额超过该笔剩余应付金额，请核对后重填',
  ITEM_ALREADY_CONFIRMED: '该笔已确认到账，不能重复打款',
  INVALID_ITEM_STATUS: '明细状态已变化，请刷新后重试',
  INVALID_BATCH_STATUS: '批次状态已变化，请刷新后重试',
  IDEMPOTENCY_KEY_REUSED: '本次提交与历史请求冲突，请刷新后重试',
  VOUCHER_CONFLICT: '凭证写入冲突，请重新上传',
  ORDER_STATE_CONFLICT: '订单状态不是「待打款」，无法确认到账',
  MANAGER_ONLY_READONLY: '经理结算批次仅需向平台交款，不再登记向推广者打款',
  LEGACY_BATCH_READONLY: '历史批次已归档为只读，请联系平台处理',
  // 结算批次 · 团队尾款（文案与后端 409/400 message 一致）
  INVALID_ORDER_PRICE: '存在价格非法的订单，无法生成结算金额',
  BATCH_NOT_COMPLETED: '仅复核通过的批次可查看团队尾款预览',
  TEAM_NOT_FOUND_IN_PREVIEW: '该团队在当前批次中已无成员，无法重算',
  TEAM_SETTLEMENT_NOT_DRAFT: '仅 draft 状态的团队尾款结算单可重算',
  TEAM_SETTLEMENT_PAID: '该结算单已打款，不能再次确认',
  TEAM_SETTLEMENT_DEDUCTION_CONFLICT: '驳回扣减对应的应退任务已被其他结算单结案',
  TEAM_SETTLEMENT_ORDER_CONFLICT: '订单已在其他已确认/已打款的团队结算单中',
  TEAM_SETTLEMENT_CONFIRM_FAILED: '确认团队尾款结算单失败，请稍后重试',
  TEAM_SETTLEMENT_NOT_CONFIRMED: '请先确认快照后再打款',
  TEAM_SETTLEMENT_NO_PAYMENT: '净额为 0，确认后已直接结案，无需打款',
  TEAM_SETTLEMENT_CARRYOVER: '净额为负的结算单走挂账，不允许打款',
  TEAM_SETTLEMENT_AMOUNT_MISMATCH: '打款金额必须等于快照净额，不支持部分打款',
  TEAM_SETTLEMENT_SNAPSHOT_INVALID: '快照明细与当前佣金数据不一致，请人工核对',
  TEAM_SETTLEMENT_TAIL_PAID: '逐单尾款已打款但快照未扣减，请先核对后重新生成',
  TEAM_SETTLEMENT_TAIL_STATE: '尾款流水状态不支持团队打款',
  TEAM_SETTLEMENT_ORDER_NOT_PAYABLE: '订单已删除或不存在，无法打款',
  TEAM_SETTLEMENT_PAY_FAILED: '团队尾款打款登记失败，请稍后重试',
  TEAM_SETTLEMENT_NOT_REOPENABLE: '仅已确认或无需打款的结算单可退回 draft',
  TEAM_SETTLEMENT_ALREADY_CARRIED_IN:
    '该单的挂账已被下一期结算单抵扣，不能退回 draft；请先处理下一期结算单',
  TEAM_SETTLEMENT_REOPEN_FAILED: '退回 draft 失败，请稍后重试',
  TEAM_SETTLEMENT_NOT_ADJUSTABLE: '已打款或已结案的结算单不允许调整',
  TEAM_SETTLEMENT_ADJUST_FAILED: '调整失败，请稍后重试',
  TEAM_SNAPSHOT_STALE: '快照与当前数据不一致，请先重算后再确认',
  // 平台应收（文案与后端 409/400 message 一致）
  RECEIPT_NO_CONFLICT: '收款单号生成冲突，请重试',
  RECEIPT_EXISTS: '该经理周期已存在应收单',
  RECEIPT_NOT_UNREGISTERED: '仅「应缴未登记」的应收单可以调整金额',
  INVALID_RECEIPT_STATUS: '应收单状态已变化，请刷新后重试',
  RECEIPT_ALREADY_CONFIRMED: '该应收单已确认到账，不能重复登记',
}

/** 结算写操作动作：同一错误码在不同动作下后端文案不同 */
export type SettlementErrorAction =
  | 'recompute'
  | 'confirm'
  | 'pay'
  | 'voucher'
  | 'adjust'
  | 'register'
  | 'review'

/**
 * 同码多文案的动作级覆盖：文案与后端对应分支的 message 原样一致。
 * 未命中的动作回退到 SETTLEMENT_ERROR_MESSAGES 的单值文案。
 */
export const SETTLEMENT_ERROR_ACTION_MESSAGES: Record<
  string,
  Partial<Record<SettlementErrorAction, string>>
> = {
  TEAM_NOT_FOUND_IN_PREVIEW: {
    recompute: '该团队在当前批次中已无成员，无法重算',
    confirm: '该团队在当前批次中已无成员，无法确认',
  },
  TEAM_SETTLEMENT_NOT_DRAFT: {
    recompute: '仅 draft 状态的团队尾款结算单可重算',
    confirm: '仅 draft 状态的团队尾款结算单可确认',
  },
  TEAM_SETTLEMENT_PAID: {
    confirm: '该结算单已打款，不能再次确认',
    voucher: '已打款的结算单不能继续上传凭证',
  },
  TEAM_SETTLEMENT_NO_PAYMENT: {
    pay: '净额为 0，确认后已直接结案，无需打款',
    voucher: '净额为 0 的结算单无需打款凭证',
  },
  RECEIPT_NOT_UNREGISTERED: {
    adjust: '仅「应缴未登记」的应收单可以调整金额',
    recompute: '仅「应缴未登记」的应收单可以重算金额',
  },
  INVALID_RECEIPT_STATUS: {
    register: '该应收单已登记付款，等待平台确认',
    review: '仅「已登记待确认」的应收单可以复核',
    voucher: '该应收单已确认到账，不能再上传凭证',
  },
}

/** 按动作解析结算错误文案；动作未命中时回退单值映射 */
export function resolveSettlementErrorMessage(
  reason: string,
  action?: SettlementErrorAction
): string | undefined {
  const actionMessage = action ? SETTLEMENT_ERROR_ACTION_MESSAGES[reason]?.[action] : undefined
  return actionMessage || SETTLEMENT_ERROR_MESSAGES[reason]
}

/** 批次状态筛选的逗号参数（完全匹配 SQL IN） */
export function toSettlementStatusParam(status?: string): string | undefined {
  return status && status.trim() ? status.trim() : undefined
}
