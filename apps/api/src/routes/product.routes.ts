import { Router } from 'express'
import {
  getProducts,
  getProductById,
  getPriceMeta,
  createProduct,
  updateProductById,
  offlineAllProducts,
  deleteProductById
} from '../controllers/product.controller.js'
import { requireManager, requireAuth, requireFullManager } from '../middleware/auth.js'
import { resourcePermission } from '../middleware/resourcePermission.js'

const router: Router = Router()

// 获取产品列表 - 允许所有用户（包括访客）访问
router.get('/products', getProducts)

// 渠道价口径（差价）：必须放在 /products/:id 之前，否则会被当成产品 ID
router.get('/products/price-meta', requireManager, getPriceMeta)

// 获取单个产品详情 - 允许所有用户（包括访客）访问
router.get('/products/:id', getProductById)

// 创建产品 - 只有经理可以创建
router.post(
  '/products',
  requireManager,
  createProduct
)

// 一键下架 - 只能下架当前经理名下已发布产品；必须放在 /products/:id 之前，
// 否则 "offline-all" 会被当成产品 ID。身份只认 token，接口内不再接受 managerId。
// 团队放单只有 1 个产品，批量下架无语义且易误操作，对团队放单 403（方案 §3.2）。
router.put('/products/offline-all', requireFullManager, offlineAllProducts)

// 更新产品 - 使用资源级权限验证
router.put(
  '/products/:id',
  requireAuth,
  resourcePermission({
    resourceType: 'product',
    action: 'update',
    adminOverride: true
  }),
  updateProductById
)

// 删除产品 - 使用资源级权限验证
router.delete(
  '/products/:id',
  requireAuth,
  resourcePermission({
    resourceType: 'product',
    action: 'delete',
    adminOverride: true
  }),
  deleteProductById
)

export default router
