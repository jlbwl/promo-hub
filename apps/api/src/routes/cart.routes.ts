import { Router } from 'express'
import {
  getCartItems,
  getManagerCart,
  addItemToCart,
  removeItemFromCart,
  removeItemsFromCart,
  checkProductInCart,
} from '../controllers/cart.controller.js'
import { requireAuth, requireFullManager } from '../middleware/auth.js'

const router: Router = Router()

router.get('/cart', requireAuth, getCartItems)
// 经理下所有购物车：仅经理/管理员可查看（无前端调用，保留作内部接口）
// 经理端收藏与放单无关，对团队放单 403（方案 §3.2 必须显式排除的越权面）
router.get('/manager/cart', requireFullManager, getManagerCart)
router.post('/cart', requireAuth, addItemToCart)
router.delete('/cart/batch', requireAuth, removeItemsFromCart)
router.delete('/cart/:id', requireAuth, removeItemFromCart)
router.get('/cart/check', requireAuth, checkProductInCart)

export default router
