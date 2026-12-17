import { Router } from 'express'
import { requireAdmin } from '../middleware/auth.js'
import {
  getKbVersion,
  listKbEntries,
  listKbVersions,
  publishKbHandler,
  updateKbEntryHandler,
} from '../controllers/kbAdmin.controller.js'
import { asyncHandler } from '../utils/response.js'

/**
 * AI 答疑知识库维护（管理端，仅 admin）。
 *
 * 为什么用 requireAdmin 而不是 requireManager：知识库内容会直接改变对外答疑口径，
 * 编辑与发布都只对管理员开放；沿用同一套鉴权中间件，不新建权限体系。
 * promo 不直连 growth 库，全部转发到 growth 的 /internal/v1/kb/*（HMAC）。
 */
const router: Router = Router()

router.get('/admin/kb/entries', requireAdmin, asyncHandler(listKbEntries))
router.put('/admin/kb/entries/:entryId', requireAdmin, asyncHandler(updateKbEntryHandler))
router.post('/admin/kb/publish', requireAdmin, asyncHandler(publishKbHandler))
router.get('/admin/kb/versions', requireAdmin, asyncHandler(listKbVersions))
router.get('/admin/kb/versions/:version', requireAdmin, asyncHandler(getKbVersion))

export default router
