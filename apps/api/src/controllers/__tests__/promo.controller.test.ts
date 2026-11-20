import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
    logRejection: vi.fn(),
  },
}))

vi.mock('../../utils/auditLog.js', () => ({
  logAdminOperation: vi.fn(),
}))

vi.mock('../../data/promoMaterial.js', () => ({
  listPublicMaterials: vi.fn(),
  findPublicMaterialById: vi.fn(),
  findMaterialById: vi.fn(),
  listAdminMaterials: vi.fn(),
  countAdminMaterials: vi.fn(),
  insertPromoMaterial: vi.fn(),
  updatePromoMaterial: vi.fn(),
  archivePromoMaterial: vi.fn(),
  countPublishedBannersByMaterial: vi.fn(),
}))

vi.mock('../../data/promoBanner.js', () => ({
  listPublicBanners: vi.fn(),
  listAdminBanners: vi.fn(),
  findBannerById: vi.fn(),
  insertPromoBanner: vi.fn(),
  updatePromoBanner: vi.fn(),
  archivePromoBanner: vi.fn(),
}))

import {
  countPublishedBannersByMaterial,
  findMaterialById,
  findPublicMaterialById,
  insertPromoMaterial,
} from '../../data/promoMaterial.js'
import { listPublicBanners } from '../../data/promoBanner.js'
import {
  adminArchiveMaterial,
  adminCreateBanner,
  adminCreateMaterial,
  getPublicBanners,
  getPublicMaterialDetail,
} from '../promo.controller.js'

const makeReq = (options: {
  body?: Record<string, unknown>
  params?: Record<string, string>
  query?: Record<string, unknown>
} = {}): Request =>
  ({
    body: options.body || {},
    params: options.params || {},
    query: options.query || {},
    user: { id: 'admin_1', phone: '13800000000', nickname: '管理员' },
  }) as unknown as Request

const makeRes = (): Response =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }) as unknown as Response

const jsonPayload = (res: Response) =>
  vi.mocked(res.json).mock.calls[0][0] as { code: number; message: string; data: unknown }

const materialRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'pm_1',
  title: '立减金攻略',
  summary: '',
  coverImage: '/uploads/promo/cover.jpg',
  content: '<p>正文</p>',
  contentFormat: 'rich_text',
  sort: 0,
  status: 'published',
  publishAt: null,
  endAt: null,
  createdBy: '管理员',
  updatedBy: '管理员',
  createdAt: '2026-11-20 10:00:00',
  updatedAt: '2026-11-20 10:00:00',
  ...overrides,
})

describe('宣传资料公开接口', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('攻略未发布或不存在时返回 404', async () => {
    vi.mocked(findPublicMaterialById).mockResolvedValue(null)
    const res = makeRes()

    await expect(getPublicMaterialDetail(makeReq({ params: { id: 'pm_missing' } }), res)).rejects.toMatchObject({
      statusCode: 404,
    })
    expect(res.json).not.toHaveBeenCalled()
  })

  it('轮播列表带上关联攻略标题，供前端叠加文案', async () => {
    vi.mocked(listPublicBanners).mockResolvedValue([
      {
        id: 'bn_1',
        title: '立减金怎么用',
        imageUrl: '/uploads/promo/banner.jpg',
        linkType: 'material',
        materialId: 'pm_1',
        linkUrl: '',
        sort: 0,
        status: 'published',
        startAt: null,
        endAt: null,
        createdBy: '管理员',
        updatedBy: '管理员',
        createdAt: '2026-11-20 10:00:00',
        updatedAt: '2026-11-20 10:00:00',
        materialTitle: '立减金攻略',
        materialStatus: 'published',
      },
    ])
    const res = makeRes()

    await getPublicBanners(makeReq(), res)

    const payload = jsonPayload(res)
    expect(payload.code).toBe(0)
    expect(payload.data).toEqual({
      list: [
        expect.objectContaining({
          id: 'bn_1',
          materialId: 'pm_1',
          materialTitle: '立减金攻略',
          linkType: 'material',
        }),
      ],
    })
  })
})

describe('宣传资料管理端写入规则', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('新建默认草稿，且正文入库前已净化脚本', async () => {
    vi.mocked(insertPromoMaterial).mockResolvedValue(materialRow({ status: 'draft' }))
    const res = makeRes()

    await adminCreateMaterial(
      makeReq({
        body: {
          title: '立减金攻略',
          coverImage: '/uploads/promo/cover.jpg',
          content: '<p>正文</p><script>alert(1)</script>',
        },
      }),
      res
    )

    expect(insertPromoMaterial).toHaveBeenCalledTimes(1)
    const [, input] = vi.mocked(insertPromoMaterial).mock.calls[0]
    expect(input.status).toBe('draft')
    expect(input.content).toBe('<p>正文</p>')
  })

  it('发布前缺封面直接拒绝，不落库', async () => {
    const res = makeRes()

    await expect(
      adminCreateMaterial(
        makeReq({ body: { title: '立减金攻略', content: '<p>正文</p>', status: 'published' } }),
        res
      )
    ).rejects.toMatchObject({ statusCode: 400 })

    expect(insertPromoMaterial).not.toHaveBeenCalled()
  })

  it('被已上线轮播引用时禁止归档', async () => {
    vi.mocked(findMaterialById).mockResolvedValue(materialRow())
    vi.mocked(countPublishedBannersByMaterial).mockResolvedValue(2)
    const res = makeRes()

    await expect(adminArchiveMaterial(makeReq({ params: { id: 'pm_1' } }), res)).rejects.toMatchObject({
      statusCode: 409,
    })
  })

  it('轮播只能关联已发布攻略', async () => {
    vi.mocked(findMaterialById).mockResolvedValue(materialRow({ status: 'draft' }))
    const res = makeRes()

    await expect(
      adminCreateBanner(
        makeReq({
          body: {
            title: '立减金怎么用',
            imageUrl: '/uploads/promo/banner.jpg',
            linkType: 'material',
            materialId: 'pm_1',
            status: 'published',
          },
        }),
        res
      )
    ).rejects.toMatchObject({ statusCode: 400 })
  })
})
