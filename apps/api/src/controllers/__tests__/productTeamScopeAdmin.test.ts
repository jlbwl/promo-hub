/**
 * 订单资源分配管理端接口：团队选项、批量回显、已上架产品调整分配并落操作日志
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const scopeMocks = vi.hoisted(() => ({
  listTeamOptions: vi.fn(),
  getScopes: vi.fn(),
  getScope: vi.fn(),
  setScope: vi.fn(),
}))

const dataMocks = vi.hoisted(() => ({ queryOne: vi.fn() }))
const logMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('../../services/ProductTeamScopeService.js', () => ({
  productTeamScopeService: scopeMocks,
}))
vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../../utils/auditLog.js', () => ({ logAdminOperation: logMock }))

import {
  adminListTeamOptions,
  adminGetProductTeamScopes,
  adminUpdateProductTeamScope,
} from '../productTeamScope.controller.js'

const createRes = () =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  }) as unknown as Response

const bodyOf = (res: Response) =>
  (res.json as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
    code: number
    message: string
    data: Record<string, unknown>
  }

beforeEach(() => {
  vi.clearAllMocks()
  scopeMocks.listTeamOptions.mockResolvedValue(['团队A', '团队B'])
  scopeMocks.getScopes.mockResolvedValue({
    p1: { mode: 'specified', teams: [{ teamKey: '团队a', teamName: '团队A' }] },
  })
  scopeMocks.getScope.mockResolvedValue({ mode: 'all', teams: [] })
  scopeMocks.setScope.mockResolvedValue({
    mode: 'specified',
    teams: [
      { teamKey: '团队a', teamName: '团队A' },
      { teamKey: '团队b', teamName: '团队B' },
    ],
  })
  dataMocks.queryOne.mockResolvedValue({ id: 'p1', title: '测试产品' })
})

describe('GET /admin/team-options', () => {
  it('返回用户端团队去重列表', async () => {
    const res = createRes()
    await adminListTeamOptions({} as Request, res)

    expect(bodyOf(res).data).toEqual({ teams: ['团队A', '团队B'] })
  })
})

describe('GET /admin/product-team-scopes', () => {
  it('缺 ids 时拒绝', async () => {
    await expect(
      adminGetProductTeamScopes({ query: {} } as unknown as Request, createRes())
    ).rejects.toThrow('请提供产品ID')
  })

  it('批量回显，未配置的产品按全部团队可见', async () => {
    const res = createRes()
    await adminGetProductTeamScopes(
      { query: { ids: 'p1, p2' } } as unknown as Request,
      res
    )

    expect(scopeMocks.getScopes).toHaveBeenCalledWith(['p1', 'p2'])
    expect(bodyOf(res).data).toEqual({
      scopes: {
        p1: { mode: 'specified', teamNames: ['团队A'] },
        p2: { mode: 'all', teamNames: [] },
      },
    })
  })
})

describe('PUT /admin/products/:id/team-scope', () => {
  it('未提交分配时返回 400 文案', async () => {
    await expect(
      adminUpdateProductTeamScope(
        { params: { id: 'p1' }, body: {}, user: { id: 'a1', role: 'admin' } } as unknown as Request,
        createRes()
      )
    ).rejects.toThrow('请提交订单资源分配')
  })

  it('产品不存在时返回 404', async () => {
    dataMocks.queryOne.mockResolvedValue(null)

    await expect(
      adminUpdateProductTeamScope(
        {
          params: { id: 'p404' },
          body: { teamScope: 'specified', teamNames: ['团队A'] },
          user: { id: 'a1', role: 'admin' },
        } as unknown as Request,
        createRes()
      )
    ).rejects.toThrow('商品不存在')
  })

  it('写入分配并记录操作日志（含变更前后文案）', async () => {
    const res = createRes()
    await adminUpdateProductTeamScope(
      {
        params: { id: 'p1' },
        body: { teamScope: 'specified', teamNames: ['团队A', '团队B'] },
        user: { id: 'a1', role: 'admin', phone: '13800000000' },
      } as unknown as Request,
      res
    )

    expect(scopeMocks.setScope).toHaveBeenCalledWith('p1', {
      mode: 'specified',
      teamNames: ['团队A', '团队B'],
    })
    expect(bodyOf(res).data).toEqual({ mode: 'specified', teamNames: ['团队A', '团队B'] })

    const logInfo = logMock.mock.calls[0][1] as { detail: string; targetName: string }
    expect(logInfo.targetName).toBe('测试产品')
    expect(logInfo.detail).toContain('全部团队可见')
    expect(logInfo.detail).toContain('指定团队可见（2 个）：团队A、团队B')
  })
})
