/** 拉新管理端文案、标签色与导出工具 */
import { formatCents, formatDate } from '@promo/shared/utils/helpers'
import type { AdminWithdrawal, WithdrawBatch } from './api'

type TagType = 'success' | 'warning' | 'danger' | 'info' | 'primary'

export const RELATION_STATUS_LABELS: Record<string, string> = {
  pending_verify: '待实名',
  active: '生效中',
  frozen: '已冻结',
  invalid: '无效',
}

export const RELATION_STATUS_TAGS: Record<string, TagType> = {
  pending_verify: 'warning',
  active: 'success',
  frozen: 'danger',
  invalid: 'info',
}

export const NODE1_LABELS: Record<string, string> = {
  pending: '待发放',
  passed: '已发放',
  rejected: '未通过',
}

export const NODE2_LABELS: Record<string, string> = {
  waiting: '等待中',
  granted: '已发放',
  expired: '已过期',
  canceled: '已取消',
}

export const OBSERVE_LABELS: Record<string, string> = {
  pending: '待观察',
  passed: '已通过',
  suspicious: '可疑',
}

export const VERIFICATION_STATUS_LABELS: Record<string, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已驳回',
}

export const VERIFICATION_STATUS_TAGS: Record<string, TagType> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'danger',
}

export const WITHDRAW_STATUS_LABELS: Record<string, string> = {
  applied: '待审核',
  approved: '已审核',
  paid: '已打款',
  failed: '打款失败',
  canceled: '已驳回',
}

export const WITHDRAW_STATUS_TAGS: Record<string, TagType> = {
  applied: 'warning',
  approved: 'primary',
  paid: 'success',
  failed: 'danger',
  canceled: 'info',
}

export const BATCH_STATUS_LABELS: Record<string, string> = {
  created: '待打款',
  completed: '已完成',
}

export const WALLET_RECORD_TYPE_LABELS: Record<string, string> = {
  invite_node1: '实名奖励',
  invite_node2: '节点 2 奖励',
  referral_share: '订单分成',
  referral_reversal: '分成冲正',
  admin_adjust: '人工调账',
}

export const WALLET_RECORD_STATUS_LABELS: Record<string, string> = {
  pending: '待结算',
  available: '已入账',
  canceled: '已取消',
}

export const formatBps = (bps: number | null | undefined): string =>
  `${((Number(bps) || 0) / 100).toFixed(2).replace(/\.?0+$/, '')}%`

export function describeWalletRecordTarget(row: {
  orderId: string
  inviteRelationId: string
  inviteeId: string
}): string {
  if (row.orderId) return `订单 ${row.orderId}`
  if (row.inviteRelationId) return `关系 ${row.inviteRelationId}`
  if (row.inviteeId) return `被邀请人 ${row.inviteeId}`
  return '—'
}

/** 批次日：逗号分隔，去重升序；任一段非法（非 1~31 整数）整体返回 null */
export function normalizeBatchDays(raw: string): string | null {
  const parts = raw.split(',').map((item) => item.trim())
  if (parts.length === 0) return null
  const days = new Set<number>()
  for (const part of parts) {
    if (!/^\d{1,2}$/.test(part)) return null
    const day = Number.parseInt(part, 10)
    if (day < 1 || day > 31) return null
    days.add(day)
  }
  return Array.from(days)
    .sort((a, b) => a - b)
    .join(',')
}

/** 带符号的元转分：保留正负方向，0、超两位小数与非法输入返回 null */
export function parseSignedYuan(input: string): number | null {
  const text = input.trim()
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) return null
  const negative = text.startsWith('-')
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.')
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  if (!Number.isSafeInteger(cents) || cents <= 0) return null
  return negative ? -cents : cents
}

// Excel/Sheets 会把以 = + - @ 或制表/回车开头的单元格当公式执行，导出前统一加 ' 前缀
const CSV_FORMULA_PREFIX = /^[=+\-@\t\r]/

function escapeCsvCell(value: unknown): string {
  let text = String(value ?? '')
  if (CSV_FORMULA_PREFIX.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function saveCsv(fileName: string, rows: Array<Array<unknown>>): void {
  const csv = rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  // Safari 立即释放 blob URL 可能中断下载
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 提现批次导出：保留客户与支付宝账号掩码，完整账号不落导出文件 */
export function buildBatchCsvRows(
  batch: WithdrawBatch,
  items: AdminWithdrawal[]
): Array<Array<unknown>> {
  const header = [
    '批次号',
    '结算日期',
    '用户ID',
    '用户姓名',
    '手机号',
    '金额(元)',
    '收款方式',
    '收款户名',
    '支付宝账号(掩码)',
    '客户ID',
    '状态',
    '申请时间',
    '打款时间',
    '凭证',
    '备注',
  ]
  const rows = items.map((item) => [
    batch.batchNo,
    batch.settleDate,
    item.userId,
    item.name || '',
    item.phone || '',
    formatCents(item.amountCents),
    item.payMethod,
    item.accountName,
    item.accountNoMasked,
    item.customerId,
    WITHDRAW_STATUS_LABELS[item.status] || item.status,
    formatDate(item.appliedAt, 'YYYY-MM-DD HH:mm:ss'),
    formatDate(item.paidAt, 'YYYY-MM-DD HH:mm:ss'),
    item.voucherUrl || '',
    item.failReason || '',
  ])
  return [header, ...rows]
}

export function exportBatchCsv(batch: WithdrawBatch, items: AdminWithdrawal[]): void {
  saveCsv(`提现批次_${batch.batchNo}.csv`, buildBatchCsvRows(batch, items))
}