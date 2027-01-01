import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

/**
 * 分类管理控制器：参数校验、审计日志字段，以及数据库异常时
 * 「允许降级 → 内存实现 / 生产环境禁止降级 → 500·503」的分叉。
 */

const serviceMocks = vi.hoisted(() => ({
  getAllCategories: vi.fn(),
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
  getCategoryById: vi.fn(),
  archiveCategory: vi.fn(),
}))
const memoryMocks = vi.hoisted(() => ({
  readCategories: vi.fn(),
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
  archiveCategory: vi.fn(),
}))
const envMocks = vi.hoisted(() => ({ allowMemoryFallback: vi.fn(() => true) }))
const auditMocks = vi.hoisted(() => ({ logAdminOperation: vi.fn() }))
const loggerMocks = vi.hoisted(() => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), logError: vi.fn() },
}))

vi.mock('../../services/CategoryService.js', () => ({
  CategoryService: class {
    getAllCategories = serviceMocks.getAllCategories
    createCategory = serviceMocks.createCategory
    updateCategory = serviceMocks.updateCategory
    getCategoryById = serviceMocks.getCategoryById
    archiveCategory = serviceMocks.archiveCategory
  },
}))
vi.mock('../../data-memory.js', () => memoryMocks)
vi.mock('../../config/env.js', () => envMocks)
vi.mock('../../utils/auditLog.js', () => auditMocks)
vi.mock('../../utils/logger.js', () => loggerMocks)

import {
  archiveCategory,
  createCategory,
  getCategories,
  updateCategory,
} from '../category.controller.js'

const makeReq = (options: {
  query?: Record<string, unknown>
  body?: Record<string, unknown>
  params?: Record<string, string>
} = {}): Request =>
  ({
    query: options.query || {},
    body: options.body || {},
    params: options.params || {},
    ip: '127.0.0.1',
    user: { id: 'a1', role: 'admin', nickname: '管理员A' },
  }) as unknown as Request

const makeRes = () => {
  const json = vi.fn()
  const status = vi.fn()
  const res = {
    json,
    status: (code: number) => {
      status(code)
      return res
    },
  } as unknown as Response
  return { res, json, status }
}

const body = (json: ReturnType<typeof vi.fn>, call = 0): Record<string, unknown> =>
  json.mock.calls[call][0] as Record<string, unknown>

const category = { id: 'c1', name: '渠道A', value: 'channel_a', sort: 1, status: 'active' }

beforeEach(() => {
  vi.clearAllMocks()
  envMocks.allowMemoryFallback.mockReturnValue(true)
  serviceMocks.getAllCategories.mockResolvedValue([category])
  serviceMocks.createCategory.mockResolvedValue(category)
  serviceMocks.getCategoryById.mockResolvedValue(category)
  serviceMocks.updateCategory.mockResolvedValue(category)
  serviceMocks.archiveCategory.mockResolvedValue(true)
})

describe('分类列表', () => {
  it('includeArchived=true 才包含归档分类', async () => {
    const { res, json } = makeRes()
    await getCategories(makeReq({ query: { includeArchived: 'true' } }), res)
    expect(serviceMocks.getAllCategories).toHaveBeenCalledWith(true)
    expect(body(json).data).toMatchObject({ list: [category] })

    await getCategories(makeReq({ query: { includeArchived: '1' } }), res)
    expect(serviceMocks.getAllCategories).toHaveBeenLastCalledWith(false)
  })

  it('数据库失败且允许降级时读内存实现', async () => {
    serviceMocks.getAllCategories.mockRejectedValue(new Error('db down'))
    memoryMocks.readCategories.mockResolvedValue([category])
    const { res, json } = makeRes()

    await getCategories(makeReq(), res)

    expect(memoryMocks.readCategories).toHaveBeenCalledWith(false)
    expect(body(json).data).toMatchObject({ list: [category] })
  })

  it('禁止降级时数据库失败按 500 返回，内存实现不被调用', async () => {
    envMocks.allowMemoryFallback.mockReturnValue(false)
    serviceMocks.getAllCategories.mockRejectedValue(new Error('db down'))
    const { res, status } = makeRes()

    await getCategories(makeReq(), res)

    expect(status).toHaveBeenCalledWith(500)
    expect(memoryMocks.readCategories).not.toHaveBeenCalled()
  })

  it('降级路径也失败时返回 500 而不是空列表', async () => {
    serviceMocks.getAllCategories.mockRejectedValue(new Error('db down'))
    memoryMocks.readCategories.mockRejectedValue(new Error('file broken'))
    const { res, status } = makeRes()

    await getCategories(makeReq(), res)

    expect(status).toHaveBeenCalledWith(500)
    expect(loggerMocks.default.logError).toHaveBeenCalledTimes(2)
  })
})

describe('创建分类', () => {
  it('缺名称或分类值时直接 400，不进服务层', async () => {
    const missingName = makeRes()
    await createCategory(makeReq({ body: { value: 'v' } }), missingName.res)
    expect(missingName.status).toHaveBeenCalledWith(400)
    expect(body(missingName.json).message).toBe('分类名称不能为空')

    const missingValue = makeRes()
    await createCategory(makeReq({ body: { name: '渠道A' } }), missingValue.res)
    expect(body(missingValue.json).message).toBe('分类值不能为空')
    expect(serviceMocks.createCategory).not.toHaveBeenCalled()
  })

  it('创建成功后写审计日志，明细含分类值、排序与状态文案', async () => {
    const { res, json } = makeRes()
    await createCategory(makeReq({ body: { name: '渠道A', value: 'channel_a', sort: 2 } }), res)

    expect(serviceMocks.createCategory).toHaveBeenCalledWith('渠道A', 'channel_a', 2)
    expect(body(json).message).toBe('创建成功')
    const auditArg = auditMocks.logAdminOperation.mock.calls[0][1] as Record<string, unknown>
    expect(auditArg).toMatchObject({ operationType: 'create', targetType: 'category', targetName: '渠道A' })
    expect(String(auditArg.detail)).toContain('启用')
  })

  it('数据库写入失败且允许降级时落到内存实现', async () => {
    serviceMocks.createCategory.mockRejectedValue(new Error('db down'))
    memoryMocks.createCategory.mockResolvedValue({ ...category, id: 'c2' })
    const { res, json } = makeRes()

    await createCategory(makeReq({ body: { name: '渠道B', value: 'channel_b' } }), res)

    expect(memoryMocks.createCategory).toHaveBeenCalledWith('渠道B', 'channel_b', undefined)
    expect(body(json).data).toMatchObject({ id: 'c2' })
  })

  it('禁止降级时数据库失败按 500 返回，不写本地文件', async () => {
    envMocks.allowMemoryFallback.mockReturnValue(false)
    serviceMocks.createCategory.mockRejectedValue(new Error('db down'))
    const { res, status } = makeRes()

    await createCategory(makeReq({ body: { name: '渠道B', value: 'channel_b' } }), res)

    expect(status).toHaveBeenCalledWith(500)
    expect(memoryMocks.createCategory).not.toHaveBeenCalled()
  })

  it('降级写入也失败时返回 500', async () => {
    serviceMocks.createCategory.mockRejectedValue(new Error('db down'))
    memoryMocks.createCategory.mockRejectedValue(new Error('fs down'))
    const { res, status } = makeRes()

    await createCategory(makeReq({ body: { name: '渠道B', value: 'channel_b' } }), res)

    expect(status).toHaveBeenCalledWith(500)
    expect(auditMocks.logAdminOperation).not.toHaveBeenCalled()
  })
})

describe('更新分类', () => {
  it('只记录本次实际提交且发生变化的字段', async () => {
    serviceMocks.updateCategory.mockResolvedValue({ ...category, name: '渠道A2', sort: 5 })
    const { res, json } = makeRes()

    await updateCategory(
      makeReq({ params: { id: 'c1' }, body: { name: '渠道A2', sort: 5 } }),
      res
    )

    expect(serviceMocks.updateCategory).toHaveBeenCalledWith('c1', {
      name: '渠道A2',
      sort: 5,
      status: undefined,
    })
    const auditArg = auditMocks.logAdminOperation.mock.calls[0][1] as Record<string, unknown>
    expect(String(auditArg.detail)).toContain('2 项变更')
    expect(body(json).message).toBe('更新成功')
  })

  it('状态变化时审计明细用中文文案而非原始值', async () => {
    serviceMocks.updateCategory.mockResolvedValue({ ...category, status: 'archived' })
    const { res } = makeRes()
    await updateCategory(makeReq({ params: { id: 'c1' }, body: { status: 'archived' } }), res)

    const auditArg = auditMocks.logAdminOperation.mock.calls[0][1] as Record<string, unknown>
    expect(String(auditArg.detail)).toContain('已归档')
  })

  it('旧值读取失败时不影响更新，变更项仍在 diff 中', async () => {
    serviceMocks.getCategoryById.mockRejectedValue(new Error('read failed'))
    serviceMocks.updateCategory.mockResolvedValue({ ...category, sort: 9 })
    const { res, json } = makeRes()

    await updateCategory(makeReq({ params: { id: 'c1' }, body: { sort: 9 } }), res)

    expect(body(json).message).toBe('更新成功')
    expect(String((auditMocks.logAdminOperation.mock.calls[0][1] as Record<string, unknown>).detail)).toContain(
      '1 项变更'
    )
  })

  it('禁止降级时数据库异常返回 503', async () => {
    envMocks.allowMemoryFallback.mockReturnValue(false)
    serviceMocks.updateCategory.mockRejectedValue(new Error('db down'))
    const { res, status, json } = makeRes()

    await updateCategory(makeReq({ params: { id: 'c1' }, body: { name: 'x' } }), res)

    expect(status).toHaveBeenCalledWith(503)
    expect(body(json).message).toBe('服务暂时不可用，请稍后重试')
  })

  it('数据库返回空时降级到内存；仍为空则 404', async () => {
    serviceMocks.updateCategory.mockResolvedValue(null)
    memoryMocks.updateCategory.mockResolvedValue({ ...category, name: '内存版' })
    const { res, json } = makeRes()
    await updateCategory(makeReq({ params: { id: 'c1' }, body: { name: '内存版' } }), res)
    expect(body(json).data).toMatchObject({ name: '内存版' })

    memoryMocks.updateCategory.mockResolvedValue(null)
    const notFound = makeRes()
    await updateCategory(makeReq({ params: { id: 'c1' }, body: { name: 'x' } }), notFound.res)
    expect(notFound.status).toHaveBeenCalledWith(404)
    expect(body(notFound.json).message).toBe('分类不存在')
  })

  it('降级更新抛错时按 404 收敛，不把文件异常回显给前端', async () => {
    serviceMocks.updateCategory.mockResolvedValue(null)
    memoryMocks.updateCategory.mockRejectedValue(new Error('fs down'))
    const { res, status } = makeRes()

    await updateCategory(makeReq({ params: { id: 'c1' }, body: { name: 'x' } }), res)

    expect(status).toHaveBeenCalledWith(404)
  })
})

describe('归档分类', () => {
  it('归档成功后写删除类日志，targetName 用分类名', async () => {
    const { res, json } = makeRes()
    await archiveCategory(makeReq({ params: { id: 'c1' } }), res)

    expect(serviceMocks.archiveCategory).toHaveBeenCalledWith('c1')
    expect(auditMocks.logAdminOperation.mock.calls[0][1]).toMatchObject({
      operationType: 'delete',
      targetName: '渠道A',
    })
    expect(body(json).message).toBe('归档成功')
  })

  it('分类名读取失败时 targetName 回退为 id，不影响归档', async () => {
    serviceMocks.getCategoryById.mockRejectedValue(new Error('read failed'))
    const { res } = makeRes()
    await archiveCategory(makeReq({ params: { id: 'c1' } }), res)
    expect(auditMocks.logAdminOperation.mock.calls[0][1]).toMatchObject({ targetName: 'c1' })
  })

  it('禁止降级时数据库异常返回 503，不写本地文件', async () => {
    envMocks.allowMemoryFallback.mockReturnValue(false)
    serviceMocks.archiveCategory.mockRejectedValue(new Error('db down'))
    const { res, status } = makeRes()

    await archiveCategory(makeReq({ params: { id: 'c1' } }), res)

    expect(status).toHaveBeenCalledWith(503)
    expect(memoryMocks.archiveCategory).not.toHaveBeenCalled()
  })

  it('内存降级成功时照常归档；仍失败则 404', async () => {
    serviceMocks.archiveCategory.mockResolvedValue(false)
    memoryMocks.archiveCategory.mockResolvedValue(true)
    const { res, json } = makeRes()
    await archiveCategory(makeReq({ params: { id: 'c1' } }), res)
    expect(body(json).message).toBe('归档成功')

    memoryMocks.archiveCategory.mockResolvedValue(false)
    const notFound = makeRes()
    await archiveCategory(makeReq({ params: { id: 'c1' } }), notFound.res)
    expect(notFound.status).toHaveBeenCalledWith(404)
  })

  it('降级归档抛错时按 404 收敛', async () => {
    serviceMocks.archiveCategory.mockRejectedValue(new Error('db down'))
    memoryMocks.archiveCategory.mockRejectedValue(new Error('fs down'))
    const { res, status } = makeRes()

    await archiveCategory(makeReq({ params: { id: 'c1' } }), res)

    expect(status).toHaveBeenCalledWith(404)
  })
})
