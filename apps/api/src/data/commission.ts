
import { query, queryOne } from '../db.js'
import { buildDynamicUpdateQuery } from './utils.js'
import type { Commission } from '@promo/shared'
import { readYuan, toCents } from '../utils/moneyDualWrite.js'

// 写入参数：id 必填，其余字段按代码访问模式均可缺省（写入时兜底为空值/默认状态）
type CommissionInput = Partial<Commission> & { id: string }

type CommissionRow = Omit<Commission, 'amount'> & {
  amount?: number | string | null
  amountCents?: number | string | null
}

/** 读取以分为准：历史行 amountCents 为 NULL 时回退 amount */
function mapCommissionRow(row: CommissionRow): Commission {
  const { amountCents, ...rest } = row
  return { ...rest, amount: readYuan(amountCents, row.amount) }
}

export async function readCommissions(): Promise<Commission[]> {
  const rows = (await query('SELECT * FROM commissions ORDER BY createdAt DESC')) as CommissionRow[]
  return rows.map(mapCommissionRow)
}

export async function readCommission(id: string): Promise<Commission | null> {
  const row = (await queryOne('SELECT * FROM commissions WHERE id = ?', [id])) as CommissionRow | null
  return row ? mapCommissionRow(row) : null
}

export async function readCommissionByOrderId(orderId: string): Promise<Commission | null> {
  const row = (await queryOne(
    'SELECT * FROM commissions WHERE orderId = ? ORDER BY createdAt DESC LIMIT 1',
    [orderId]
  )) as CommissionRow | null
  return row ? mapCommissionRow(row) : null
}

export async function writeCommissions(commissions: CommissionInput[]): Promise<void> {
  for (const c of commissions) {
    const existing = await queryOne('SELECT id FROM commissions WHERE id = ?', [c.id])
    if (existing) {
      await query(
        `UPDATE commissions SET orderId=?, userId=?, managerId=?, productName=?, amount=?, amountCents=?, status=?, approvedAt=?, paidAt=? WHERE id=?`,
        [c.orderId || '', c.userId || '', c.managerId || '', c.productName || '', c.amount || 0, toCents(c.amount || 0), c.status || 'pending', c.approvedAt || null, c.paidAt || null, c.id]
      )
    } else {
      await query(
        `INSERT INTO commissions (id, orderId, userId, managerId, productName, amount, amountCents, status, approvedAt, paidAt, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [c.id, c.orderId || '', c.userId || '', c.managerId || '', c.productName || '', c.amount || 0, toCents(c.amount || 0), c.status || 'pending', c.approvedAt || null, c.paidAt || null]
      )
    }
  }
}

export async function insertCommission(c: CommissionInput): Promise<void> {
  await query(
    `INSERT INTO commissions (id, orderId, userId, managerId, productName, amount, amountCents, status, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [c.id, c.orderId || '', c.userId || '', c.managerId || '', c.productName || '', c.amount || 0, toCents(c.amount || 0), c.status || 'pending']
  )
}

/**
 * commissions 表允许动态 UPDATE 的字段白名单（防止任意 key 拼接进 SQL）。
 * amount 不在白名单内：佣金金额由订单审核时确定，不允许事后修改。
 */
const COMMISSION_MUTABLE_FIELDS = new Set(['status', 'paidAt'])

export async function updateCommission(id: string, fields: object): Promise<void> {
  await buildDynamicUpdateQuery('commissions', COMMISSION_MUTABLE_FIELDS, id, fields, {
    nullInsteadOfEmpty: true,
    skipUpdatedAt: true,
  })
}
