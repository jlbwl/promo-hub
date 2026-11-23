
import { query, queryOne } from '../db.js'
import type { CartItem } from '@promo/shared'

export async function readCartItem(id: string): Promise<CartItem | null> {
  return (await queryOne('SELECT * FROM cart WHERE id = ?', [id])) as CartItem | null
}

export async function readCartItems(userId: string): Promise<CartItem[]> {
  return (await query(
    'SELECT * FROM cart WHERE userId = ? ORDER BY addedAt DESC',
    [userId]
  )) as CartItem[]
}

export async function readCartByManagerId(managerId: string): Promise<CartItem[]> {
  return (await query(
    'SELECT * FROM cart WHERE managerId = ? ORDER BY addedAt DESC',
    [managerId]
  )) as CartItem[]
}

export async function addToCart(item: Omit<CartItem, 'id' | 'addedAt'>): Promise<void> {
  const id = `cart_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
  await query(
    `INSERT INTO cart (id, userId, managerId, productId, productName, productPrice, coverImage, optionLabel, redirectUrl, addedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [id, item.userId, item.managerId || '', item.productId, item.productName || '', item.productPrice || 0, item.coverImage || '', item.optionLabel || '', item.redirectUrl || '']
  )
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
