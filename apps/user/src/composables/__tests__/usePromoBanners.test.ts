/**
 * usePromoBanners 单元测试：接口是唯一数据源，空列表与失败态不回落静态图
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { get } from '@promo/shared/utils/request'
import { usePromoBanners } from '../usePromoBanners'
import type { PromoBanner } from '@promo/shared/types'

vi.mock('@promo/shared/utils/request', () => ({ get: vi.fn() }))

const materialBanner: PromoBanner = {
  id: 'bn_1',
  title: '轮播标题',
  imageUrl: 'https://cdn.example.com/a.jpg',
  linkType: 'material',
  materialId: 'pm_1',
  materialTitle: '立减金攻略',
  linkUrl: '',
  sort: 0,
}

describe('usePromoBanners', () => {
  beforeEach(() => {
    vi.mocked(get).mockReset()
  })

  it('接口有数据时映射为首页轮播项', async () => {
    vi.mocked(get).mockResolvedValue({ code: 0, data: { list: [materialBanner] } } as never)
    const { banners, error, loadBanners } = usePromoBanners()
    await loadBanners()

    expect(error.value).toBe(false)
    expect(banners.value).toHaveLength(1)
    expect(banners.value[0].title).toBe('立减金攻略')
    expect(banners.value[0].clickable).toBe(true)
    expect(banners.value[0].materialId).toBe('pm_1')
  })

  it('反馈类型轮播可点击，标题取备注，CTA 使用「去提建议」', async () => {
    const feedbackBanner: PromoBanner = {
      id: 'bn_fb',
      title: '征集团队使用建议',
      imageUrl: 'https://cdn.example.com/feedback.jpg',
      linkType: 'feedback',
      materialId: null,
      linkUrl: '',
      sort: 1,
    }
    vi.mocked(get).mockResolvedValue({ code: 0, data: { list: [feedbackBanner] } } as never)
    const { banners, loadBanners } = usePromoBanners()
    await loadBanners()

    expect(banners.value[0].isFeedback).toBe(true)
    expect(banners.value[0].clickable).toBe(true)
    expect(banners.value[0].title).toBe('征集团队使用建议')
    expect(banners.value[0].cta).toBe('去提建议 ›')
  })

  it('接口返回空列表时轮播为空且不报错（无静态兜底）', async () => {
    vi.mocked(get).mockResolvedValue({ code: 0, data: { list: [] } } as never)
    const { banners, error, loadBanners } = usePromoBanners()
    await loadBanners()

    expect(error.value).toBe(false)
    expect(banners.value).toHaveLength(0)
  })

  it('接口失败时进入可见失败态且不保留数据', async () => {
    vi.mocked(get).mockRejectedValue(new Error('network down'))
    const { banners, error, loadBanners } = usePromoBanners()
    await loadBanners()

    expect(error.value).toBe(true)
    expect(banners.value).toHaveLength(0)
  })

  it('重试成功后清除失败态', async () => {
    vi.mocked(get).mockRejectedValueOnce(new Error('network down'))
    vi.mocked(get).mockResolvedValue({ code: 0, data: { list: [materialBanner] } } as never)
    const { banners, error, loadBanners } = usePromoBanners()

    await loadBanners()
    expect(error.value).toBe(true)

    await loadBanners()
    expect(error.value).toBe(false)
    expect(banners.value).toHaveLength(1)
  })
})
