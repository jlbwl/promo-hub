
import { query, queryOne } from '../db.js'
import type { CartItem } from '@promo/shared'
import { readYuan, toCents } from '../utils/moneyDualWrite.js'

type CartRow = Omit<CartItem, 'productPrice'> & {
  productPrice?: number | string | null
  productPriceCents?: number | string | null
}

/** 读取以分为准，历史行分列为 NULL 时回退元 */
function mapCartRow(row: CartRow): CartItem {
  return {
    ...row,
    // 关联不到产品行（产品已删除）时 LEFT JOIN 为 NULL，统一成空串：空串同样代表不可售
    productStatus: row.productStatus ?? '',
    productPrice: readYuan(row.productPriceCents, row.productPrice),
  }
}

export async function readCartItem(id: string): Promise<CartItem | null> {
  const row = (await queryOne('SELECT * FROM cart WHERE id = ?', [id])) as CartRow | null
  return row ? mapCartRow(row) : null
}

/**
 * 收藏列表（含产品当前状态）。
 * 左连产品表只取 status，不按状态过滤：产品下架后收藏必须保留在列表里，
 * 由前端标记「已下架」并禁止做单，避免用户以为收藏丢了。
 */
export async function readCartItems(userId: string): Promise<CartItem[]> {
  const rows = (await query(
    `SELECT cart.*, products.status AS productStatus
       FROM cart LEFT JOIN products ON products.id = cart.productId
      WHERE cart.userId = ?
      ORDER BY cart.addedAt DESC`,
    [userId]
  )) as CartRow[]
  return rows.map(mapCartRow)
}

export async function readCartByManagerId(managerId: string): Promise<CartItem[]> {
  const rows = (await query(
    'SELECT * FROM cart WHERE managerId = ? ORDER BY addedAt DESC',
    [managerId]
  )) as CartRow[]
  return rows.map(mapCartRow)
}

export async function addToCart(item: Omit<CartItem, 'id' | 'addedAt'>): Promise<string> {
  const id = `cart_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
  await query(
    `INSERT INTO cart (id, userId, managerId, productId, productName, productPrice, productPriceCents, coverImage, optionLabel, redirectUrl, addedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [id, item.userId, item.managerId || '', item.productId, item.productName || '', item.productPrice || 0, toCents(item.productPrice), item.coverImage || '', item.optionLabel || '', item.redirectUrl || '']
  )
  return id
}

export async function removeFromCart(id: string): Promise<void> {
  await query('DELETE FROM cart WHERE id = ?', [id])
}

export async function removeCartItems(userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const placeholders = ids.map(() => '?').join(',')
  await query(`DELETE FROM cart WHERE userId = ? AND id IN (${placeholders})`, [userId, ...ids])
}

export async function removeFromCartByProductId(userId: string, productId: string): Promise<void> {
  await query('DELETE FROM cart WHERE userId = ? AND productId = ?', [userId, productId])
}

export async function isInCart(userId: string, productId: string): Promise<boolean> {
  const rows = (await query(
    'SELECT id FROM cart WHERE userId = ? AND productId = ?',
    [userId, productId]
  )) as { id: string }[]
  return rows.length > 0
}

/** 收藏数量（用于收藏上限校验） */
export async function countCartItems(userId: string): Promise<number> {
  const row = (await queryOne(
    'SELECT COUNT(1) as count FROM cart WHERE userId = ?',
    [userId]
  )) as { count?: number | string } | null
  return Number(row?.count) || 0
}
