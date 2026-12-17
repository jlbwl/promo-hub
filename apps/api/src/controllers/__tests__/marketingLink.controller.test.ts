import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

/**
 * 推广链接接口：服务端现签、密钥不出进程、到期状态可见。
 * 签名向量与 growth 侧 Python 实现交叉验证（见 leadLinkSigner.test.ts）。
 */

const state = vi.hoisted(() => ({ key: 'test-signing-key-please-change' }))

vi.mock('../../config/env.js', () => ({
  env: {
    leadLink: {
      get signingKey() {
        return state.key
      },
      baseUrl: 'https://www.jlbtg.cn/growth-api',
      expiringDays: 7,
    },
  },
}))

vi.mock('../../data/marketingLink.js', () => ({
  listMarketingLinks: vi.fn(),
  findMarketingLinkById: vi.fn(),
  insertMarketingLink: vi.fn(),
  marketingLinkExists: vi.fn(),
}))

import {
  findMarketingLinkById,
  insertMarketingLink,
  listMarketingLinks,
  marketingLinkExists,
} from '../../data/marketingLink.js'
import {
  createMarketingLinkHandler,
  exportMarketingLinksHandler,
  listMarketingLinksHandler,
} from '../marketingLink.controller.js'
import { signLeadLink } from '../../services/leadLinkSigner.js'

const KEY = 'test-signing-key-please-change'

const makeReq = (body: Record<string, unknown> = {}): Request =>
  ({
    body,
    user: { id: 'admin_1', role: 'admin', phone: '13800000000', nickname: '小管' },
  }) as unknown as Request

interface MockResponse extends Response {
  __writes: string[]
}

const makeRes = (): MockResponse => {
  const writes: string[] = []
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    setHeader: vi.fn().mockReturnThis(),
    write: vi.fn((chunk: string) => {
      writes.push(String(chunk))
      return true
    }),
    end: vi.fn().mockReturnThis(),
    __writes: writes,
  }
  return res as unknown as MockResponse
}

const row = (patch: Record<string, unknown> = {}) => ({
  id: 'mkl_test_e2e_douyin',
  channel: 'douyin',
  campaignId: 'test-e2e',
  exp: 0,
  createdBy: 'system',
  createdAt: new Date('2026-12-17T02:00:00Z'),
  updatedAt: new Date('2026-12-17T02:00:00Z'),
  ...patch,
})

const lastJson = (res: MockResponse) =>
  vi.mocked(res.json).mock.calls.at(-1)?.[0] as {
    code: number
    data: { list?: Array<Record<string, unknown>> } & Record<string, unknown>
  }

beforeEach(() => {
  vi.clearAllMocks()
  state.key = KEY
  vi.mocked(marketingLinkExists).mockResolvedValue(false)
  vi.mocked(insertMarketingLink).mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /admin/marketing-links', () => {
  it('返回签名链接与到期状态，且响应里不含密钥', async () => {
    vi.mocked(listMarketingLinks).mockResolvedValue([
      row(),
      row({
        id: 'mkl_recruit_xiaohongshu',
        channel: 'xiaohongshu',
        campaignId: 'recruit-2026-12',
        exp: 1790000000,
      }),
    ])
    const res = makeRes()
    await listMarketingLinksHandler(makeReq(), res)

    const payload = lastJson(res)
    expect(payload.code).toBe(0)
    expect(payload.data.total).toBe(2)

    const [never, expired] = payload.data.list as Array<Record<string, unknown>>
    expect(never.link).toBe(
      `https://www.jlbtg.cn/growth-api/p/test-e2e?sig=${signLeadLink(KEY, 'test-e2e', 'douyin')}&ch=douyin`
    )
    expect(never.status).toBe('never')
    expect(never.expiresAt).toBe('')
    expect(never.channelLabel).toBe('抖音')

    // exp 参与签名：换一个 exp 就是另一个签名
    expect(expired.link).toContain('sig=73066ae6937ea2e67a3c4ad584cc1102')
    expect(expired.link).toContain('exp=1790000000')
    expect(expired.status).toBe('expired')

    expect(JSON.stringify(payload)).not.toContain(KEY)
  })

  it('未配置签名密钥时拒绝访问，提示可定位', async () => {
    state.key = ''
    const res = makeRes()

    await expect(listMarketingLinksHandler(makeReq(), res)).rejects.toMatchObject({
      code: 6005,
      statusCode: 403,
    })
    expect(vi.mocked(res.json)).not.toHaveBeenCalled()
  })
})

describe('POST /admin/marketing-links', () => {
  it('按渠道 + 活动 + 有效期现签，签名与 exp 绑定', async () => {
    const nowMs = Date.UTC(2026, 11, 17, 0, 0, 0)
    vi.useFakeTimers()
    vi.setSystemTime(nowMs)

    const inserted: { value: Record<string, unknown> | null } = { value: null }
    vi.mocked(insertMarketingLink).mockImplementation(async (input) => {
      inserted.value = input as unknown as Record<string, unknown>
    })
    vi.mocked(findMarketingLinkById).mockImplementation(async () =>
      inserted.value
        ? row({
            ...inserted.value,
            id: String(inserted.value.id),
            createdAt: new Date(nowMs),
          })
        : null
    )

    const res = makeRes()
    await createMarketingLinkHandler(
      makeReq({ channel: 'douyin', campaignId: 'test-e2e', validDays: 30 }),
      res
    )

    const expectedExp = Math.floor(nowMs / 1000) + 30 * 24 * 60 * 60
    expect(insertMarketingLink).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'douyin',
        campaignId: 'test-e2e',
        exp: expectedExp,
        createdBy: '小管',
      })
    )

    const payload = lastJson(res)
    expect(payload.code).toBe(0)
    const item = payload.data as unknown as Record<string, unknown>
    expect(item.exp).toBe(expectedExp)
    expect(item.link).toBe(
      `https://www.jlbtg.cn/growth-api/p/test-e2e?sig=${signLeadLink(
        KEY,
        'test-e2e',
        'douyin',
        String(expectedExp)
      )}&exp=${expectedExp}&ch=douyin`
    )
    expect(JSON.stringify(payload)).not.toContain(KEY)
  })

  it('有效期缺省按长期处理（不带 exp）', async () => {
    vi.mocked(findMarketingLinkById).mockResolvedValue(row())
    const res = makeRes()
    await createMarketingLinkHandler(makeReq({ channel: 'douyin', campaignId: 'test-e2e' }), res)

    expect(insertMarketingLink).toHaveBeenCalledWith(expect.objectContaining({ exp: 0 }))
    expect(lastJson(res).code).toBe(0)
  })

  it('渠道不在落地页白名单时 400', async () => {
    await expect(
      createMarketingLinkHandler(makeReq({ channel: 'kuaishou', campaignId: 'test-e2e' }), makeRes())
    ).rejects.toThrow(/渠道不合法/)
    expect(insertMarketingLink).not.toHaveBeenCalled()
  })

  it('活动编号不合规时 400', async () => {
    await expect(
      createMarketingLinkHandler(makeReq({ channel: 'douyin', campaignId: 'AB' }), makeRes())
    ).rejects.toThrow(/活动编号/)
  })

  it('有效期越界时 400', async () => {
    await expect(
      createMarketingLinkHandler(
        makeReq({ channel: 'douyin', campaignId: 'test-e2e', validDays: 9999 }),
        makeRes()
      )
    ).rejects.toThrow(/有效期/)
  })

  it('同一组合重复登记时 409，不重复插库', async () => {
    vi.mocked(marketingLinkExists).mockResolvedValue(true)
    await expect(
      createMarketingLinkHandler(makeReq({ channel: 'douyin', campaignId: 'test-e2e' }), makeRes())
    ).rejects.toMatchObject({ code: 409, statusCode: 409 })
    expect(insertMarketingLink).not.toHaveBeenCalled()
  })
})

describe('GET /admin/marketing-links/export', () => {
  it('导出 CSV：含 BOM、表头、完整链接与状态文案', async () => {
    vi.mocked(listMarketingLinks).mockResolvedValue([
      row(),
      row({
        id: 'mkl_recruit_xiaohongshu',
        channel: 'xiaohongshu',
        campaignId: 'recruit-2026-12',
        exp: 1790000000,
      }),
    ])
    const res = makeRes()
    await exportMarketingLinksHandler(makeReq(), res)

    const csv = res.__writes.join('')
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('"完整签名链接"')
    expect(csv).toContain('"抖音（douyin）"')
    expect(csv).toContain('sig=9db1ce73d50850cec5c2b3b23a175414')
    expect(csv).toContain('"长期有效"')
    expect(csv).toContain('"已过期"')
    expect(csv).not.toContain(KEY)
    expect(res.end).toHaveBeenCalled()
  })
})
