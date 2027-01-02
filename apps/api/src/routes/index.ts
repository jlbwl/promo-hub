import { Router } from 'express'
import adminRoutes from './admin.routes.js'
import managerRoutes from './manager.routes.js'
import userRoutes from './user.routes.js'
import productRoutes from './product.routes.js'
import orderRoutes from './order.routes.js'
import cartRoutes from './cart.routes.js'
import queueRoutes from './queue.routes.js'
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
import leadRoiRoutes from './leadRoi.routes.js'
import leadSourceRoutes from './leadSource.routes.js'
import kbAdminRoutes from './kbAdmin.routes.js'
import marketingLinkRoutes from './marketingLink.routes.js'
import notificationRoutes from './notification.routes.js'
import managerNotificationRoutes from './managerNotification.routes.js'
import managerApplicationRoutes from './managerApplication.routes.js'
import publisherRoutes from './publisher.routes.js'
import aiWorkbenchRoutes from './aiWorkbench.routes.js'
import commissionAuditRoutes from './commissionAudit.routes.js'

const router: Router = Router()

// 挂载各个模块路由
router.use(authRoutes)
router.use(adminRoutes)
router.use(categoryRoutes)
router.use(orderRoutes)
router.use(cartRoutes)
// 我的排单：产品大厅顶部待做队列（按登录用户隔离）
router.use(queueRoutes)
router.use(managerRoutes)
router.use(userRoutes)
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
// AI 获客渠道 ROI 只读看板（manager / admin）
router.use(leadRoiRoutes)
// AI 获客线索明细（manager / admin）：列表只出掩码号，查看完整号码单条解密并写审计
router.use(leadSourceRoutes)
// AI 答疑知识库维护（仅 admin，转发 growth /internal/v1/kb）
router.use(kbAdminRoutes)
// AI 获客推广链接（仅 admin）：服务端现签落地页链接，密钥不出进程
router.use(marketingLinkRoutes)
// 用户端站内通知：资金状态变更消息（预付款/结算款已打款）
router.use(notificationRoutes)
// 渠道经理站内消息：产品被同链接高价产品替代下架等运营通知
router.use(managerNotificationRoutes)
// 渠道经理入驻申请：公开表单提交 + 管理端审核（通过后创建启用态渠道账号）
router.use(managerApplicationRoutes)
// 团队放单（经理账号子类型）：用户端自助身份/工作台票据 + 运营启停
router.use(publisherRoutes)
// 渠道经理 AI 工作台：价格表 + 资料文件识别预览与变更提交
router.use(aiWorkbenchRoutes)
// 渠道经理佣金 AI 一键审单：截图识别 + 逐条匹配预览，人工确认后批量通过审核
router.use(commissionAuditRoutes)

export default router
