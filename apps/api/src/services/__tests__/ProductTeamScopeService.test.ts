import { describe, it, expect, vi, beforeEach } from 'vitest'

const dataMocks = vi.hoisted(() => ({
  readProductTeamScopes: vi.fn(),
  replaceProductTeamScope: vi.fn(),
  readDistinctUserTeamNames: vi.fn(),
  readUser: vi.fn(),
  hasProductTeamScopeColumn: vi.fn(),
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

const cacheMock = vi.hoisted(() => ({
  delete: vi.fn().mockResolvedValue(undefined),
  deletePattern: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../cache/index.js', () => ({
  getCacheService: () => cacheMock,
  CacheKeys: { PRODUCT_DETAIL: (id: string) => `product:${id}` },
}))
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import {
  normalizeTeamScopeMode,
  normalizeProductTeamScopeInput,
  isProductVisibleToTeam,
  shouldApplyTeamScope,
  productTeamScopeService,
  TEAM_SCOPE_MAX_TEAMS,
} from '../ProductTeamScopeService.js'

beforeEach(() => {
  vi.clearAllMocks()
  dataMocks.replaceProductTeamScope.mockResolvedValue(undefined)
  dataMocks.readDistinctUserTeamNames.mockResolvedValue(['团队A', '团队B'])
  dataMocks.hasProductTeamScopeColumn.mockResolvedValue(true)
})

describe('normalizeTeamScopeMode', () => {
  it('缺省视为全部团队可见', () => {
    expect(normalizeTeamScopeMode(undefined)).toBe('all')
    expect(normalizeTeamScopeMode('')).toBe('all')
  })

  it('大小写与空白不敏感', () => {
    expect(normalizeTeamScopeMode(' Specified ')).toBe('specified')
  })

  it('非法取值直接 400', () => {
    expect(() => normalizeTeamScopeMode('partial')).toThrow('订单资源分配方式取值不正确')
  })
})

describe('normalizeProductTeamScopeInput', () => {
  it('全部团队可见时忽略团队明细', () => {
    expect(normalizeProductTeamScopeInput({ mode: 'all', teamNames: ['团队A'] })).toEqual({
      mode: 'all',
      teams: [],
    })
  })

  it('团队名归一化空白并按键去重', () => {
    const result = normalizeProductTeamScopeInput({
      mode: 'specified',
      teamNames: ['  团队A ', '团队a', '团队B'],
    })
    expect(result.teams).toEqual([
      { teamKey: '团队a', teamName: '团队A' },
      { teamKey: '团队b', teamName: '团队B' },
    ])
  })

  it('指定团队但一个都没选时拒绝，避免产品对所有人隐藏', () => {
    expect(() => normalizeProductTeamScopeInput({ mode: 'specified', teamNames: [] })).toThrow(
      '请至少选择一个可见团队'
    )
    expect(() => normalizeProductTeamScopeInput({ mode: 'specified', teamNames: ['   '] })).toThrow(
      '请至少选择一个可见团队'
    )
  })

  it('teamNames 非数组时拒绝', () => {
    expect(() => normalizeProductTeamScopeInput({ mode: 'specified', teamNames: '团队A' })).toThrow(
      '请选择可见团队'
    )
  })

  it('超过上限时拒绝', () => {
    const teamNames = Array.from({ length: TEAM_SCOPE_MAX_TEAMS + 1 }, (_, index) => `团队${index}`)
    expect(() => normalizeProductTeamScopeInput({ mode: 'specified', teamNames })).toThrow(
      `可见团队最多 ${TEAM_SCOPE_MAX_TEAMS} 个`
    )
  })
})

describe('isProductVisibleToTeam', () => {
  it('全部团队可见时对所有身份可见', () => {
    expect(isProductVisibleToTeam({ mode: 'all', teamKeys: [], teamKey: '团队a' })).toBe(true)
    expect(isProductVisibleToTeam({ mode: undefined, teamKeys: [], teamKey: '' })).toBe(true)
  })

  it('指定团队时只对命中的团队可见', () => {
    const params = { mode: 'specified', teamKeys: ['团队a', '团队b'], teamKey: '团队b' }
    expect(isProductVisibleToTeam(params)).toBe(true)
    expect(isProductVisibleToTeam({ ...params, teamKey: '团队c' })).toBe(false)
  })

  it('无团队（访客 / 未设置团队）看不到指定团队产品', () => {
    expect(isProductVisibleToTeam({ mode: 'specified', teamKeys: ['团队a'], teamKey: '' })).toBe(false)
  })
})

describe('shouldApplyTeamScope', () => {
  it('仅普通用户与访客按团队过滤', () => {
    expect(shouldApplyTeamScope(undefined)).toBe(true)
    expect(shouldApplyTeamScope('user')).toBe(true)
    expect(shouldApplyTeamScope('manager')).toBe(false)
    expect(shouldApplyTeamScope('admin')).toBe(false)
  })
})

describe('ProductTeamScopeService', () => {
  it('getScope 未配置时返回全部团队可见', async () => {
    dataMocks.readProductTeamScopes.mockResolvedValue(new Map())
    await expect(productTeamScopeService.getScope('p1')).resolves.toEqual({ mode: 'all', teams: [] })
  })

  it('setScope 归一化后写入并失效产品缓存', async () => {
    const saved = await productTeamScopeService.setScope('p1', {
      mode: 'specified',
      teamNames: ['团队A'],
    })

    expect(saved).toEqual({ mode: 'specified', teams: [{ teamKey: '团队a', teamName: '团队A' }] })
    expect(dataMocks.replaceProductTeamScope).toHaveBeenCalledWith('p1', 'specified', [
      { teamKey: '团队a', teamName: '团队A' },
    ])
    expect(cacheMock.delete).toHaveBeenCalledWith('product:p1')
    expect(cacheMock.deletePattern).toHaveBeenCalledWith('product:list:*')
  })

  it('迁移未执行时 setScope 明确报错且不写库', async () => {
    dataMocks.hasProductTeamScopeColumn.mockResolvedValue(false)

    await expect(
      productTeamScopeService.setScope('p1', { mode: 'all' })
    ).rejects.toThrow('订单资源分配尚未启用')

    expect(dataMocks.replaceProductTeamScope).not.toHaveBeenCalled()
  })

  it('isVisibleToTeam 命中指定团队时为 true，未命中为 false', async () => {
    dataMocks.readProductTeamScopes.mockResolvedValue(
      new Map([['p1', { mode: 'specified', teams: [{ teamKey: '团队a', teamName: '团队A' }] }]])
    )

    await expect(productTeamScopeService.isVisibleToTeam('p1', '团队A')).resolves.toBe(true)
    await expect(productTeamScopeService.isVisibleToTeam('p1', '团队B')).resolves.toBe(false)
  })

  it('visibleProductIds 批量过滤：全部团队可见 + 命中指定团队，其余剔除', async () => {
    dataMocks.readProductTeamScopes.mockResolvedValue(
      new Map([
        ['p1', { mode: 'all', teams: [] }],
        ['p2', { mode: 'specified', teams: [{ teamKey: '团队a', teamName: '团队A' }] }],
        ['p3', { mode: 'specified', teams: [{ teamKey: '团队b', teamName: '团队B' }] }],
      ])
    )

    const visible = await productTeamScopeService.visibleProductIds(['p1', 'p2', 'p3'], '团队A')
    expect(Array.from(visible)).toEqual(['p1', 'p2'])
    expect(dataMocks.readProductTeamScopes).toHaveBeenCalledWith(['p1', 'p2', 'p3'])
  })

  it('visibleProductIds 对访客（无团队）只保留全部团队可见的产品', async () => {
    dataMocks.readProductTeamScopes.mockResolvedValue(
      new Map([
        ['p1', { mode: 'all', teams: [] }],
        ['p2', { mode: 'specified', teams: [{ teamKey: '团队a', teamName: '团队A' }] }],
      ])
    )

    const visible = await productTeamScopeService.visibleProductIds(['p1', 'p2'], '')
    expect(Array.from(visible)).toEqual(['p1'])
  })

  it('visibleProductIds 空入参不查库', async () => {
    const visible = await productTeamScopeService.visibleProductIds([], '团队A')
    expect(visible.size).toBe(0)
    expect(dataMocks.readProductTeamScopes).not.toHaveBeenCalled()
  })

  it('resolveActorTeamName 优先用令牌内团队，缺省回查用户表', async () => {
    await expect(
      productTeamScopeService.resolveActorTeamName({ id: 'u1', teamName: ' 团队A ' })
    ).resolves.toBe('团队A')
    expect(dataMocks.readUser).not.toHaveBeenCalled()

    dataMocks.readUser.mockResolvedValue({ teamName: '团队B' })
    await expect(productTeamScopeService.resolveActorTeamName({ id: 'u2' })).resolves.toBe('团队B')
  })

  it('resolveActorTeamName 访客返回空串，查询异常也不放大可见范围', async () => {
    await expect(productTeamScopeService.resolveActorTeamName(undefined)).resolves.toBe('')

    dataMocks.readUser.mockRejectedValue(new Error('db down'))
    await expect(productTeamScopeService.resolveActorTeamName({ id: 'u3' })).resolves.toBe('')
  })

  it('listTeamOptions 透传用户端团队去重结果', async () => {
    await expect(productTeamScopeService.listTeamOptions()).resolves.toEqual(['团队A', '团队B'])
  })
})
