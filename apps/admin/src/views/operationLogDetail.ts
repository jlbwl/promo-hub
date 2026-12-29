/**
 * 操作日志展示层公共逻辑：桌面表格与移动端卡片共用，
 * 保证详情解析、跳转判断、标签文案完全一致。
 */
import { formatDate } from '@promo/shared/utils/helpers'

export interface OperationLogRow {
  id?: string
  createdAt: string
  adminName: string
  adminPhone: string
  operationType: string
  targetType: string
  targetId?: string
  targetName: string
  reason?: string
  detail?: string
  // 兼容未来接口直接返回来源 IP；当前库表未存该字段
  ip?: string
}

export const operationTypeLabels: Record<string, string> = {
  create: '创建',
  update: '更新',
  delete: '删除',
  offline: '下架',
  view: '查看',
}

export const targetTypeLabels: Record<string, string> = {
  order: '订单',
  product: '产品',
  user: '用户',
  manager: '渠道经理',
  category: '分类',
  qrcode: '二维码',
  admin: '管理员',
  // 用户端结算中心的对账动作（一键对账 / 单批次确认）
  notification: '通知对账',
  // 渠道经理入驻申请（审核通过会同时创建渠道账号）
  managerApplication: '入驻申请',
}

// 仅映射到管理端真实存在的模块路由；产品/管理员没有管理页面，不提供跳转
export const targetModuleRoutes: Record<string, { path: string; label: string }> = {
  order: { path: '/commissions', label: '佣金管理' },
  user: { path: '/users', label: '团队管理' },
  manager: { path: '/managers', label: '渠道管理' },
  category: { path: '/categories', label: '派单管理' },
  // 二维码的生成与保存入口在分类管理页
  qrcode: { path: '/categories', label: '派单管理' },
  managerApplication: { path: '/manager-applications', label: '渠道经理入驻审核' },
}

// 目标已删除（删除日志）或类型没有对应页面时不可跳转，避免死链
export const canJumpTarget = (row: OperationLogRow | null): boolean =>
  !!row && !!row.targetId && row.operationType !== 'delete' && !!targetModuleRoutes[row.targetType]

export const targetModuleLabel = (targetType: string): string =>
  targetModuleRoutes[targetType]?.label || ''

export const operationTypeLabel = (type: string): string => operationTypeLabels[type] || type

export const targetTypeLabel = (type: string): string => targetTypeLabels[type] || type

// 删除/下架用状态标签强调，其余保持普通文案
export const operationTagType = (type: string): 'danger' | 'warning' | 'info' => {
  if (type === 'delete') return 'danger'
  if (type === 'offline') return 'warning'
  return 'info'
}

export const formatLogTime = (time?: string): string => (time ? formatDate(time) : '-')

export interface DetailChangeRow {
  key: string
  label: string
  from: string
  to: string
}

export interface DetailMetaRow {
  key: string
  label: string
  value: string
}

export interface DetailView {
  summary: string
  changes: DetailChangeRow[]
  meta: DetailMetaRow[]
  isJson: boolean
  raw: string
}

// 历史日志可能存有完整手机号，展示层统一兜底脱敏（11 位号码保留前 3 后 4）
export const maskPhones = (text: string): string =>
  text.replace(/\b1[3-9]\d{9}\b/g, (phone) => `${phone.slice(0, 3)}****${phone.slice(-4)}`)

const formatValue = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '-'
  if (typeof value === 'object') return maskPhones(JSON.stringify(value))
  return maskPhones(String(value))
}

// detail 约定为 { summary?, changes?, meta? } 的 JSON；解析失败时按历史自由文本展示
export function buildDetailView(log: OperationLogRow | null): DetailView {
  const empty: DetailView = { summary: '', changes: [], meta: [], isJson: false, raw: '' }
  const raw = log?.detail || ''
  if (!raw) return empty

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ...empty, summary: maskPhones(raw) }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...empty, summary: maskPhones(raw) }
  }

  const obj = parsed as { summary?: unknown; changes?: unknown; meta?: unknown }
  const changes = Array.isArray(obj.changes)
    ? obj.changes.map((item, index) => {
        const entry = (item || {}) as { field?: unknown; label?: unknown; from?: unknown; to?: unknown }
        return {
          key: `change-${index}`,
          label: String(entry.label ?? entry.field ?? `字段${index + 1}`),
          from: formatValue(entry.from),
          to: formatValue(entry.to),
        }
      })
    : []
  const meta = obj.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta)
    ? Object.entries(obj.meta as Record<string, unknown>).map(([key, value]) => ({
        key,
        label: key,
        value: formatValue(value),
      }))
    : []

  return {
    summary: typeof obj.summary === 'string' ? maskPhones(obj.summary) : '',
    changes,
    meta,
    isJson: true,
    raw: maskPhones(JSON.stringify(parsed, null, 2)),
  }
}

// 无 detail 或结构中没有 summary 时，用已有字段拼出可读摘要，避免展示「-」
export function buildFallbackSummary(log: OperationLogRow | null): string {
  if (!log) return '-'
  const operation = operationTypeLabel(log.operationType)
  const targetType = targetTypeLabel(log.targetType)
  const target = log.targetName || log.targetId || '-'
  const reason = log.reason ? `，原因：${log.reason}` : ''
  return `${formatLogTime(log.createdAt)}，${log.adminName || '未知管理员'} 对${targetType}「${target}」执行了${operation}操作${reason}。`
}

/**
 * 来源 IP：优先取接口返回的 ip 字段，其次兼容 detail.meta 中记录的 ip 键。
 * 当前 operation_logs 表未存 IP，历史数据会返回空字符串，由展示层显示占位。
 */
export function getOperationLogIp(log: OperationLogRow, view: DetailView): string {
  if (log.ip) return log.ip
  const ipMeta = view.meta.find((item) =>
    ['ip', 'ipaddress', 'clientip', '来源ip', '来源IP'].includes(item.key.toLowerCase())
  )
  return ipMeta?.value && ipMeta.value !== '-' ? ipMeta.value : ''
}
