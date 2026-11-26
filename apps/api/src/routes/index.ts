import { Router } from 'express'
import adminRoutes from './admin.routes.js'
import managerRoutes from './manager.routes.js'
import userRoutes from './user.routes.js'
import employeeRoutes from './employee.routes.js'
import productRoutes from './product.routes.js'
import orderRoutes from './order.routes.js'
import cartRoutes from './cart.routes.js'
import statsRoutes from './stats.routes.js'
import categoryRoutes from './category.routes.js'
import authRoutes from './auth.routes.js'
import qrcodeRoutes from './qrcode.routes.js'
import shareRoutes from './share.routes.js'
import ocrRoutes from './ocr.routes.js'
import settlementRoutes from './settlement.routes.js'
import commissionSettlementRoutes from './commissionSettlement.routes.js'
import promoRoutes from './promo.routes.js'
import feedbackRoutes from './feedback.routes.js'
import referralRoutes from './referral.routes.js'
import walletRoutes from './wallet.routes.js'

const router: Router = Router()

// 挂载各个模块路由
router.use(authRoutes)
router.use(adminRoutes)
router.use(categoryRoutes)
router.use(orderRoutes)
router.use(cartRoutes)
router.use(managerRoutes)
router.use(userRoutes)
router.use(employeeRoutes)
router.use(productRoutes)
router.use(statsRoutes)
router.use(qrcodeRoutes)
router.use(shareRoutes)
router.use(ocrRoutes)
router.use(settlementRoutes)
// 佣金分阶段核销（预付/尾款逐笔标记打款）
router.use(commissionSettlementRoutes)
// 宣传资料公开接口（无鉴权，仅返回已发布内容）
router.use(promoRoutes)
// 意见反馈：用户端公开提交 + 管理端最小收纳
router.use(feedbackRoutes)
// 拉新激励：邀请落地、实名认证与审核
router.use(referralRoutes)
// 拉新钱包：流水、提现申请与批次
router.use(walletRoutes)

export default router
