import { computed, ref } from 'vue'
import { get } from '@promo/shared/utils/request'
import { logger } from '@promo/shared/utils/logger'
import type { PromoBanner } from '@promo/shared/types'

/**
 * 首页轮播（用户端）
 *
 * 两段拼接：既有 3 张静态图保持整图展示（自带文案），后台新增轮播只放背景图，
 * 标题由前端叠加。后台接口失败时静默降级为静态图，绝不让首页开天窗。
 */
export interface HomeBannerItem {
  /** v-for key：静态图用文件名，后台图用轮播 id */
  key: string
  src: string
  alt: string
  /** 叠加文案：仅后台轮播有值 */
  title: string
  /** 是否可点击：仅后台轮播且配置了跳转 */
  clickable: boolean
  materialId: string | null
  linkUrl: string
}

const STATIC_BANNERS: HomeBannerItem[] = [
  { file: 'banner-manager-autonomy.png', alt: '客户经理独立管理后台放单' },
  { file: 'banner-commission-direct.png', alt: '佣金结算无中间环节，费用直达工作室钱包' },
  { file: 'banner-verified-settlement.png', alt: '客户经理实名入驻，平台担保结算' },
].map((item) => ({
  key: item.file,
  src: `${import.meta.env.BASE_URL}banners/${item.file}`,
  alt: item.alt,
  title: '',
  clickable: false,
  materialId: null,
  linkUrl: '',
}))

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
  const remoteBanners = ref<HomeBannerItem[]>([])

  const banners = computed<HomeBannerItem[]>(() => [...STATIC_BANNERS, ...remoteBanners.value])

  const loadBanners = async (): Promise<void> => {
    try {
      const res = await get<{ list: PromoBanner[] }>('/promo-banners')
      remoteBanners.value = (res.data.list || []).map(toHomeBanner)
    } catch (error) {
      // 轮播是增值位：接口异常只记日志，不影响产品列表与既有静态轮播
      logger.warn('[首页轮播] 加载失败，回退为静态轮播', error)
    }
  }

  return { banners, loadBanners }
}
