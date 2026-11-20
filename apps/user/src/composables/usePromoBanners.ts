import { ref } from 'vue'
import { get } from '@promo/shared/utils/request'
import { logger } from '@promo/shared/utils/logger'
import type { PromoBanner } from '@promo/shared/types'

/**
 * 首页轮播（用户端）
 *
 * 轮播内容完全由管理后台「首页轮播」配置，接口是唯一数据源：
 * - 返回空列表：首页不展示轮播区（没有兜底静态图）；
 * - 请求失败：向上抛可见的失败态，由首页提供重试，不静默降级。
 */
export interface HomeBannerItem {
  /** v-for key：轮播 id */
  key: string
  src: string
  alt: string
  /** 叠加文案：优先取关联攻略标题 */
  title: string
  /** 是否可点击：配置了攻略或外链 */
  clickable: boolean
  materialId: string | null
  linkUrl: string
}

const toHomeBanner = (banner: PromoBanner): HomeBannerItem => {
  const isMaterial = banner.linkType === 'material' && Boolean(banner.materialId)
  const isExternal = banner.linkType === 'url' && /^https?:\/\//i.test(banner.linkUrl)
  return {
    key: banner.id,
    src: banner.imageUrl,
    alt: banner.materialTitle || banner.title || '运营活动',
    title: banner.materialTitle || banner.title || '',
    clickable: isMaterial || isExternal,
    materialId: banner.materialId,
    linkUrl: isExternal ? banner.linkUrl : '',
  }
}

export function usePromoBanners() {
  const banners = ref<HomeBannerItem[]>([])
  const error = ref(false)

  const loadBanners = async (): Promise<void> => {
    try {
      const res = await get<{ list: PromoBanner[] }>('/promo-banners')
      banners.value = (res.data.list || []).map(toHomeBanner)
      error.value = false
    } catch (err) {
      logger.error('[首页轮播] 加载失败', err)
      banners.value = []
      error.value = true
    }
  }

  return { banners, error, loadBanners }
}
