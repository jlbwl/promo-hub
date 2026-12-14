import type { CartItem, Product } from '@promo/shared'
import { readFileData, writeFileData } from './_shared.js'

// ============ Cart ============

/**
 * 收藏列表（含产品当前状态）：与 DB 版 LEFT JOIN 口径一致，
 * 关联不到产品时状态为空串，同样视为不可售。
 */
export async function readCartItems(userId: string): Promise<CartItem[]> {
  const cart = await readFileData<CartItem>('cart')
  const products = await readFileData<Product>('products')
  const statusByProductId = new Map(products.map((p) => [p.id, p.status || '']))
  return cart
    .filter((item) => item.userId === userId)
    .sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime())
    .map((item) => ({ ...item, productStatus: statusByProductId.get(item.productId) ?? '' }))
}

export async function readCartByManagerId(managerId: string): Promise<CartItem[]> {
  const cart = await readFileData<CartItem>('cart')
  return cart.filter((item) => item.managerId === managerId).sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime())
}

export async function addToCart(item: Omit<CartItem, 'id' | 'addedAt'>): Promise<string> {
  const cart = await readFileData<CartItem>('cart')
  const id = `cart_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
  cart.push({
    id,
    userId: item.userId,
    managerId: item.managerId || '',
    productId: item.productId,
    productName: item.productName || '',
    productPrice: item.productPrice || 0,
    coverImage: item.coverImage || '',
    optionLabel: item.optionLabel || '',
    redirectUrl: item.redirectUrl || '',
    addedAt: new Date().toISOString()
  })
  await writeFileData('cart', cart)
  return id
}

export async function removeFromCart(id: string): Promise<void> {
  const cart = await readFileData<CartItem>('cart')
  const filtered = cart.filter((item) => item.id !== id)
  await writeFileData('cart', filtered)
}

export async function removeCartItems(userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const cart = await readFileData<CartItem>('cart')
  const idSet = new Set(ids)
  const filtered = cart.filter((item) => !(item.userId === userId && idSet.has(item.id)))
  await writeFileData('cart', filtered)
}

export async function removeFromCartByProductId(userId: string, productId: string): Promise<void> {
  const cart = await readFileData<CartItem>('cart')
  const filtered = cart.filter((item) => !(item.userId === userId && item.productId === productId))
  await writeFileData('cart', filtered)
}

export async function isInCart(userId: string, productId: string): Promise<boolean> {
  const cart = await readFileData<CartItem>('cart')
  return cart.some((item) => item.userId === userId && item.productId === productId)
}

/** 收藏数量（用于收藏上限校验） */
export async function countCartItems(userId: string): Promise<number> {
  const cart = await readFileData<CartItem>('cart')
  return cart.filter((item) => item.userId === userId).length
}
