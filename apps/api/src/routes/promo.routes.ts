import { Router } from 'express'
import {
  getPublicBanners,
  getPublicMaterialDetail,
  getPublicMaterials,
} from '../controllers/promo.controller.js'
import { asyncHandler } from '../utils/response.js'

const router: Router = Router()

// 营销内容对访客开放，与首页一致；只返回已发布且在有效期内的数据
router.get('/promo-materials', asyncHandler(getPublicMaterials))
router.get('/promo-materials/:id', asyncHandler(getPublicMaterialDetail))
router.get('/promo-banners', asyncHandler(getPublicBanners))

export default router
