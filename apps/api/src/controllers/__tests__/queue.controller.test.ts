/**
 * 我的排单接口：鉴权口径（只作用于 req.user.id）、团队可见性过滤、越权 404、参数校验。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const dataMocks = vi.hoisted(() => ({
  readProduct: vi.fn(),
  readPendingQueueEntries: vi.fn(),
  appendQueueItem: vi.fn(),
  removeQueueItem: vi.fn(),
  completeQueueItem: vi.fn(),
  reorderQueue: vi.fn(),
  pruneUnavailableQueueItems: vi.fn(),
  ORDER_QUEUE_LIMIT: 50,
}))

const scopeMocks = vi.hoisted(() => ({
  resolveActorTeamName: vi.fn(),
  visibleProductIds: vi.fn(),
  isVisibleToTeam: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../../services/ProductTeamScopeService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ProductTeamScopeService.js')>()
  return { ...actual, productTeamScopeService: scopeMocks }
})
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import {
  addQueueItem,
  deleteQueueItem,
  getQueue,
  markQueueItemDone,
  reorderQueueItems,
} from '../queue.controller.js'

const queueRow = (productId: string, sortOrder: number, productStatus = 'published') => ({
  id: `q_${productId}`,
  productId,
  sortOrder,
  productStatus,
  productTitle: `产品-${productId}`,
  productCoverImage: '',
  productPrice: 10,
  productPrepayRatio: null,
})

const makeRes = () =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }) as unknown as Response

const jsonOf = (res: Response) => vi.mocked(res.json).mock.calls[0][0] as {
  code: number
  message: string
  data: unknown
}

const makeReq = (overrides: Partial<Request> = {}): Request =>
  ({
    body: {},
    params: {},
    query: {},
    user: { id: 'u1', phone: '', role: 'user' },
    ...overrides,
  }) as unknown as Request

beforeEach(() => {
  vi.clearAllMocks()
  dataMocks.readPendingQueueEntries.mockResolvedValue([queueRow('p1', 0), queueRow('p2', 1)])
  dataMocks.pruneUnavailableQueueItems.mockResolvedValue(0)
  dataMocks.readProduct.mockResolvedValue({ id: 'p1', status: 'published' })
  dataMocks.appendQueueItem.mockResolvedValue({ ok: true, id: 'q1', sortOrder: 0 })
  dataMocks.removeQueueItem.mockResolvedValue('ok')
  dataMocks.completeQueueItem.mockResolvedValue('ok')
  dataMocks.reorderQueue.mockResolvedValue('ok')
  scopeMocks.resolveActorTeamName.mockResolvedValue('团队A')
  scopeMocks.visibleProductIds.mockResolvedValue(new Set(['p1', 'p2']))
  scopeMocks.isVisibleToTeam.mockResolvedValue(true)
})

describe('GET /api/queue', () => {
  it('读取前先清理下架/失效条目，按时序返回可见产品摘要', async () => {
    const res = makeRes()
    await getQueue(makeReq(), res)

    expect(dataMocks.pruneUnavailableQueueItems).toHaveBeenCalledWith('u1')
    expect(dataMocks.readPendingQueueEntries).toHaveBeenCalledWith('u1')
    const payload = jsonOf(res).data as Array<{ product: { id: string } | null; sortOrder: number }>
    expect(payload.map((item) => item.sortOrder)).toEqual([0, 1])
    expect(payload[0].product?.id).toBe('p1')
  })

  it('不在团队可见范围的产品：条目保留（序号连续），但产品摘要与状态都不下发', async () => {
    scopeMocks.visibleProductIds.mockResolvedValue(new Set(['p1']))
    const res = makeRes()
    await getQueue(makeReq(), res)

    const payload = jsonOf(res).data as Array<{ product: unknown; productStatus: string }>
    expect(payload).toHaveLength(2)
    expect(payload[1].product).toBeNull()
    // 不泄露该产品当前状态
    expect(payload[1].productStatus).toBe('')
  })

  it('清理之后仍读到「已下架」条目（竞态兜底）时，按真实状态下发由前端标记已下架', async () => {
    dataMocks.readPendingQueueEntries.mockResolvedValue([queueRow('p1', 0, 'offline')])
    const res = makeRes()
    await getQueue(makeReq(), res)

    const payload = jsonOf(res).data as Array<{ product: { id: string } | null; productStatus: string }>
    expect(payload[0].product?.id).toBe('p1')
    expect(payload[0].productStatus).toBe('offline')
  })

  it('管理员不做团队过滤', async () => {
    const res = makeRes()
    await getQueue(makeReq({ user: { id: 'a1', phone: '', role: 'admin' } }), res)

    expect(scopeMocks.visibleProductIds).not.toHaveBeenCalled()
    const payload = jsonOf(res).data as Array<{ product: unknown }>
    expect(payload.every((item) => item.product !== null)).toBe(true)
  })
})

describe('POST /api/queue', () => {
  it('缺少 productId 返回 400', async () => {
    const res = makeRes()
    await addQueueItem(makeReq(), res)
    expect(jsonOf(res).code).toBe(400)
    expect(dataMocks.appendQueueItem).not.toHaveBeenCalled()
  })

  it('产品不存在返回 404，已下架返回 400', async () => {
    dataMocks.readProduct.mockResolvedValueOnce(null)
    const missing = makeRes()
    await addQueueItem(makeReq({ body: { productId: 'p0' } }), missing)
    expect(jsonOf(missing).code).toBe(404)

    dataMocks.readProduct.mockResolvedValueOnce({ id: 'p1', status: 'offline' })
    const offline = makeRes()
    await addQueueItem(makeReq({ body: { productId: 'p1' } }), offline)
    expect(jsonOf(offline).code).toBe(400)
    expect(dataMocks.appendQueueItem).not.toHaveBeenCalled()
  })

  it('对当前用户不可见的产品按不存在返回 404（不泄露存在性）', async () => {
    scopeMocks.isVisibleToTeam.mockResolvedValue(false)
    const res = makeRes()
    await addQueueItem(makeReq({ body: { productId: 'p1' } }), res)

    expect(jsonOf(res).code).toBe(404)
    expect(dataMocks.appendQueueItem).not.toHaveBeenCalled()
  })

  it('重复加入返回 400', async () => {
    dataMocks.appendQueueItem.mockResolvedValue({ ok: false, reason: 'duplicate' })
    const res = makeRes()
    await addQueueItem(makeReq({ body: { productId: 'p1' } }), res)

    expect(jsonOf(res).code).toBe(400)
    expect(jsonOf(res).message).toBe('该产品已在排单中')
  })

  it('队列已满（pending 达 50）时明确拒绝并提示上限，不静默丢弃', async () => {
    dataMocks.appendQueueItem.mockResolvedValue({ ok: false, reason: 'limit' })
    const res = makeRes()
    await addQueueItem(makeReq({ body: { productId: 'p1' } }), res)

    expect(jsonOf(res).code).toBe(400)
    expect(jsonOf(res).message).toContain('排单已达上限（50 个）')
  })

  it('成功加入只作用于 req.user.id（忽略 body 里的 userId）', async () => {
    const res = makeRes()
    await addQueueItem(makeReq({ body: { productId: 'p1', userId: 'u2' } }), res)

    expect(dataMocks.appendQueueItem).toHaveBeenCalledWith('u1', 'p1')
    expect(jsonOf(res).code).toBe(0)
  })
})

describe('DELETE /api/queue/:id 与 PATCH /api/queue/:id/done', () => {
  it('别人的排单按不存在返回 404（而不是 403）', async () => {
    dataMocks.removeQueueItem.mockResolvedValue('not_found')
    const res = makeRes()
    await deleteQueueItem(makeReq({ params: { id: 'q_other' } }), res)

    expect(dataMocks.removeQueueItem).toHaveBeenCalledWith('u1', 'q_other')
    expect(jsonOf(res).code).toBe(404)
    expect(vi.mocked(res.status).mock.calls[0][0]).toBe(404)
  })

  it('移出成功', async () => {
    const res = makeRes()
    await deleteQueueItem(makeReq({ params: { id: 'q1' } }), res)
    expect(jsonOf(res).code).toBe(0)
  })

  it('标记完成：不存在返回 404，成功返回 0', async () => {
    dataMocks.completeQueueItem.mockResolvedValueOnce('not_found')
    const missing = makeRes()
    await markQueueItemDone(makeReq({ params: { id: 'q9' } }), missing)
    expect(jsonOf(missing).code).toBe(404)

    const ok = makeRes()
    await markQueueItemDone(makeReq({ params: { id: 'q1' } }), ok)
    expect(dataMocks.completeQueueItem).toHaveBeenLastCalledWith('u1', 'q1')
    expect(jsonOf(ok).code).toBe(0)
  })
})

describe('PUT /api/queue/reorder', () => {
  it('ids 不是数组或为空返回 400', async () => {
    const res = makeRes()
    await reorderQueueItems(makeReq({ body: { ids: [] } }), res)
    expect(jsonOf(res).code).toBe(400)
    expect(dataMocks.reorderQueue).not.toHaveBeenCalled()
  })

  it('ids 含重复项返回 400', async () => {
    const res = makeRes()
    await reorderQueueItems(makeReq({ body: { ids: ['q1', 'q1'] } }), res)
    expect(jsonOf(res).code).toBe(400)
    expect(dataMocks.reorderQueue).not.toHaveBeenCalled()
  })

  it('与当前 pending 集合不一致返回 400（前端视图过期）', async () => {
    dataMocks.reorderQueue.mockResolvedValue('mismatch')
    const res = makeRes()
    await reorderQueueItems(makeReq({ body: { ids: ['q1', 'q2'] } }), res)

    expect(dataMocks.reorderQueue).toHaveBeenCalledWith('u1', ['q1', 'q2'])
    expect(jsonOf(res).code).toBe(400)
  })

  it('校验通过后按传入顺序落库', async () => {
    const res = makeRes()
    await reorderQueueItems(makeReq({ body: { ids: ['q2', 'q1'] } }), res)
    expect(dataMocks.reorderQueue).toHaveBeenCalledWith('u1', ['q2', 'q1'])
    expect(jsonOf(res).code).toBe(0)
  })
})
