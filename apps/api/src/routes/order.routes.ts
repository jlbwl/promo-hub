import { Router } from 'express'
import { requireAdmin, requireAuth, requireManager } from '../middleware/auth.js'
import { orderCreateLimiter } from '../middleware/rateLimit.js'
import {
  createOrder,
  getOrders,
  getMergedOrders,
  getOrderUserOptions,
  adminDeleteOrder,
  deleteUserOrder,
  getDeletedOrders,
  restoreUserOrder,
  purgeUserOrder,
  submitFundAccount,
  submitMyOrders,
  saveMyOrderRemark,
  unsubmitMyOrders,
  revokeMyOrders,
  getMySubmissionSummary,
  getMySubmissionCalendar,
  reviewOrder,
  settleOrder,
  updateOrderTeamName,
} from '../controllers/order.controller.js'

const router: Router = Router()

// 订单创建 - 登录用户下单，或访客携带分享链接（sharerId）下单；无归属依据返回 401
router.post('/orders', orderCreateLimiter, createOrder)
// 订单列表 - 所有已登录用户均可（controller 层根据 role 强制过滤）
router.get('/orders', requireAuth, getOrders)
// 主记录合并底账 - 只读，按角色收紧到本团队/本人订单，越权返回 404
router.get('/orders/:id/merged', requireAuth, getMergedOrders)
// 订单中"用户+团队名称"去重组合（管理员筛选用户下拉选项）
router.get('/orders/user-options', requireAdmin, getOrderUserOptions)
// 管理员删除订单
router.delete('/orders/:id', requireAdmin, adminDeleteOrder)
// 用户删除自己的订单（软删除）
router.delete('/user/orders/:id', requireAuth, deleteUserOrder)
// 用户查看回收站
router.get('/user/orders/deleted', requireAuth, getDeletedOrders)
// 用户从回收站恢复订单
router.post('/user/orders/:id/restore', requireAuth, restoreUserOrder)
// 用户永久删除回收站订单（物理删除，不可恢复）
router.delete('/user/orders/:id/purge', requireAuth, purgeUserOrder)
// 用户提交资金号
router.post('/user/orders/fund-account', requireAuth, submitFundAccount)
// 用户交单（指定式 orderIds / 排除式 excludeIds）
router.post('/user/orders/submit', requireAuth, submitMyOrders)
// 用户保存订单备注（交单中心复合码逐单备注，只写备注不交单）
router.put('/user/orders/:orderId/remark', requireAuth, saveMyOrderRemark)
// 用户撤回交单（已收单的单服务端跳过）
router.post('/user/orders/unsubmit', requireAuth, unsubmitMyOrders)
// 一键撤销交单（待收单整页回退待交单，已收单/资金流程中的单跳过并说明原因）
router.post('/user/orders/revoke', requireAuth, revokeMyOrders)
// 交单中心汇总计数（底部菜单角标/页签计数）
router.get('/user/orders/submission-summary', requireAuth, getMySubmissionSummary)
// 交单中心日历按天单量（日期选择器角标，按月窗口按需拉取）
router.get('/user/orders/submission-calendar', requireAuth, getMySubmissionCalendar)
// 经理/管理员审核订单
router.put('/orders/:id/review', requireManager, reviewOrder)
// 经理/管理员结算订单
router.put('/orders/:id/settle', requireManager, settleOrder)
// 管理员更新订单团队名称
router.put('/orders/:id/team-name', requireAdmin, updateOrderTeamName)

export default router
