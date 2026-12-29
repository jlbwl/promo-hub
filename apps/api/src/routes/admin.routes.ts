import { Router } from 'express'
import { smsLimiter, loginLimiter } from '../middleware/rateLimit.js'
import { smsSendLimiter } from '../middleware/smsSendLimiter.js'
import { requireAdmin } from '../middleware/auth.js'
import {
  adminLogin,
  adminSmsLogin,
  sendAdminSmsCode,
  adminChangePassword,
  adminPasswordUpdate,
  getAdminStats,
  getOperationLogs,
  getOperationLogAdmins,
  adminOfflineProduct,
  adminUpdateProductPrepayRatio,
} from '../controllers/admin.controller.js'
import { exportOperationLogs } from '../controllers/operationLogExport.controller.js'
import { exportCommissionOrders } from '../controllers/commissionExport.controller.js'
import {
  getDispatchExportBaseline,
  saveDispatchExportSnapshot,
} from '../controllers/dispatchSnapshot.controller.js'
import {
  batchMarkDailyPrepayPaid,
  getDailyOrders,
  receiveSubmittedOrders,
  updateDailyOrderReceived,
  updateDailyOrderRemark,
} from '../controllers/dailyOrder.controller.js'
import {
  getCustomers,
  getCustomerByTeam,
  createCustomer,
  updateCustomerById,
  deleteCustomerById,
  updateCustomerQrcode,
  importCustomers,
  exportCustomers,
} from '../controllers/customer.controller.js'
import {
  adminListMaterials,
  adminCreateMaterial,
  adminGetMaterial,
  adminUpdateMaterial,
  adminSetMaterialStatus,
  adminArchiveMaterial,
  adminListBanners,
  adminCreateBanner,
  adminUpdateBanner,
  adminSetBannerStatus,
  adminArchiveBanner,
} from '../controllers/promo.controller.js'
import {
  adminApproveAllProductListingRequests,
  adminListProductListingRequests,
  adminProductListingPendingCount,
  adminReviewProductListingRequest,
} from '../controllers/productListingRequest.controller.js'
import {
  adminListTeamOptions,
  adminGetProductTeamScopes,
  adminUpdateProductTeamScope,
} from '../controllers/productTeamScope.controller.js'
import { asyncHandler } from '../utils/response.js'

const router: Router = Router()

// 管理员登录接口
router.post('/admin/login', loginLimiter, adminLogin)
router.post('/admin/sms/send', smsLimiter, smsSendLimiter, sendAdminSmsCode)
// 短信登录同样需要限流，防止 6 位验证码被暴力尝试
router.post('/admin/sms/login', loginLimiter, adminSmsLogin)
router.post('/admin/change-password', requireAdmin, adminChangePassword)
router.post('/admin/password/update', requireAdmin, adminPasswordUpdate)
router.get('/admin/stats', requireAdmin, getAdminStats)
router.get('/admin/operation-logs', requireAdmin, getOperationLogs)
router.get('/admin/operation-logs/admins', requireAdmin, getOperationLogAdmins)
// 导出必须与列表使用同一套筛选参数；requireAdmin 保证权限一致
router.get('/admin/operation-logs/export', requireAdmin, exportOperationLogs)
// 佣金管理「一键导出」：按列表当前筛选参数导出（服务端流式 CSV，分页不影响导出范围）
router.get('/admin/orders/export', requireAdmin, exportCommissionOrders)
router.put('/admin/products/:id/offline', requireAdmin, adminOfflineProduct)
// 商品上架审核：经理提交被下架商品后生成工单，管理员审核通过即完成上架
router.get('/admin/product-listing-requests', requireAdmin, asyncHandler(adminListProductListingRequests))
router.get('/admin/product-listing-requests/pending-count', requireAdmin, asyncHandler(adminProductListingPendingCount))
// 一键通过：逐条复用单条审核逻辑，单条失败不影响其它工单
router.put('/admin/product-listing-requests/approve-all', requireAdmin, asyncHandler(adminApproveAllProductListingRequests))
router.put('/admin/product-listing-requests/:id/review', requireAdmin, asyncHandler(adminReviewProductListingRequest))
// 订单资源分配：产品对用户端团队的可见范围（全部 / 指定），已上架产品也可随时调整
router.get('/admin/team-options', requireAdmin, asyncHandler(adminListTeamOptions))
router.get('/admin/product-team-scopes', requireAdmin, asyncHandler(adminGetProductTeamScopes))
router.put('/admin/products/:id/team-scope', requireAdmin, asyncHandler(adminUpdateProductTeamScope))
// 预付比例统一由管理后台维护，经理端不再提供编辑入口
router.put('/admin/products/:id/prepay-ratio', requireAdmin, adminUpdateProductPrepayRatio)
// 一键派单导出快照：读取上次基线 / 写入本次快照
router.get('/admin/dispatch-export/baseline', requireAdmin, getDispatchExportBaseline)
router.post('/admin/dispatch-export/snapshots', requireAdmin, saveDispatchExportSnapshot)
// 每日收单：只读聚合，日期过滤与分组均在服务端完成
router.get('/admin/daily-orders', requireAdmin, getDailyOrders)
// 每日收单「已收单」逐条标记/取消（独立表持久化，记录标记人与时间）
router.put('/admin/daily-orders/:orderId/received', requireAdmin, updateDailyOrderReceived)
// 每日收单订单备注：收单确认时填写，也可随时修正（隶属订单数据，全局展示）
router.put('/admin/daily-orders/:orderId/remark', requireAdmin, updateDailyOrderRemark)
// 每日收单：按团队批量标记预付已打款（逐笔复用核销规则，单事务）
router.post('/admin/daily-orders/prepay-batch-paid', requireAdmin, batchMarkDailyPrepayPaid)
// 每日收单：一键收下当日全部已交单（逐笔复用收单+预付联动，单笔失败不影响其它单）
router.post('/admin/daily-orders/receive-submitted', requireAdmin, receiveSubmittedOrders)

// 客户档案：全局共享，仅管理端维护
router.get('/admin/customers', requireAdmin, getCustomers)
router.post('/admin/customers', requireAdmin, createCustomer)
// 导入为整表 JSON 提交，限制在 /admin/customers/import 单独放宽（见 index.ts）
router.post('/admin/customers/import', requireAdmin, importCustomers)
router.get('/admin/customers/export', requireAdmin, exportCustomers)
// 移动端团队管理「收款方式」：只读按团队查卡
router.get('/admin/customers/by-team/:userId', requireAdmin, getCustomerByTeam)
router.put('/admin/customers/:id/qrcode', requireAdmin, updateCustomerQrcode)
router.put('/admin/customers/:id', requireAdmin, updateCustomerById)
router.delete('/admin/customers/:id', requireAdmin, deleteCustomerById)

// 宣传资料：攻略内容与首页轮播，仅管理员可维护，写操作均落审计日志
router.get('/admin/promo-materials', requireAdmin, asyncHandler(adminListMaterials))
router.post('/admin/promo-materials', requireAdmin, asyncHandler(adminCreateMaterial))
router.get('/admin/promo-materials/:id', requireAdmin, asyncHandler(adminGetMaterial))
router.put('/admin/promo-materials/:id', requireAdmin, asyncHandler(adminUpdateMaterial))
router.put('/admin/promo-materials/:id/status', requireAdmin, asyncHandler(adminSetMaterialStatus))
router.delete('/admin/promo-materials/:id', requireAdmin, asyncHandler(adminArchiveMaterial))
router.get('/admin/promo-banners', requireAdmin, asyncHandler(adminListBanners))
router.post('/admin/promo-banners', requireAdmin, asyncHandler(adminCreateBanner))
router.put('/admin/promo-banners/:id', requireAdmin, asyncHandler(adminUpdateBanner))
router.put('/admin/promo-banners/:id/status', requireAdmin, asyncHandler(adminSetBannerStatus))
router.delete('/admin/promo-banners/:id', requireAdmin, asyncHandler(adminArchiveBanner))

export default router
