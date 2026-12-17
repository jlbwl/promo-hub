import { Router } from 'express'
import { requireAdmin } from '../middleware/auth.js'
import {
  createMarketingLinkHandler,
  exportMarketingLinksHandler,
  listMarketingLinksHandler,
} from '../controllers/marketingLink.controller.js'
import { asyncHandler } from '../utils/response.js'

/**
 * AI 获客推广链接（管理端）。
 *
 * 权限沿用现有管理端鉴权：签发链接会直接影响渠道归因，只对 admin 开放
 * （与「AI 答疑知识库」同档）；manager 只读 ROI/线索，不签发。
 * 签名密钥只在服务端 env，本组接口不提供任何读取密钥的入口。
 */
const router: Router = Router()

router.get('/admin/marketing-links', requireAdmin, asyncHandler(listMarketingLinksHandler))
router.post('/admin/marketing-links', requireAdmin, asyncHandler(createMarketingLinkHandler))
router.get(
  '/admin/marketing-links/export',
  requireAdmin,
  asyncHandler(exportMarketingLinksHandler)
)

export default router
