import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock 数据库连接层：productTeamScope.ts 直接依赖 ../db.js
vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

import { query, queryOne, withTransaction } from '../../db.js'
import {
  hasProductTeamScopeColumn,
  resetProductTeamScopeColumnCache,
  readProductScopeModes,
  readProductScopeEntries,
  readProductTeamScopes,
  replaceProductTeamScope,
  readDistinctUserTeamNames,
  renameProductTeamScope,
} from '../productTeamScope.js'

const mockQuery = vi.mocked(query)
const mockQueryOne = vi.mocked(queryOne)
const mockWithTransaction = vi.mocked(withTransaction)

/** 让 columnExists 探测返回「列已迁移」 */
function mockColumnExists(exists = true): void {
  mockQueryOne.mockImplementation(async (sql: string) => {
    if (sql.includes('INFORMATION_SCHEMA')) return exists ? { COLUMN_NAME: 'teamScope' } : null
    return null
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  resetProductTeamScopeColumnCache()
})

describe('hasProductTeamScopeColumn', () => {
  it('列存在只探测一次（进程内缓存）', async () => {
    mockColumnExists(true)
    expect(await hasProductTeamScopeColumn()).toBe(true)
    expect(await hasProductTeamScopeColumn()).toBe(true)
    expect(mockQueryOne).toHaveBeenCalledTimes(1)
  })

  it('探测异常时按未迁移处理，不抛错', async () => {
    mockQueryOne.mockRejectedValue(new Error('db down'))
    expect(await hasProductTeamScopeColumn()).toBe(false)
  })
})

describe('readProductScopeModes', () => {
  it('未迁移时所有产品按 all 处理', async () => {
    mockColumnExists(false)
    const modes = await readProductScopeModes(['p1', 'p2'])
    expect(modes.get('p1')).toBe('all')
    expect(modes.get('p2')).toBe('all')
  })

  it('按库中 teamScope 解析，查不到的产品兜底为 all', async () => {
    mockColumnExists(true)
    mockQuery.mockResolvedValue([
      { id: 'p1', teamScope: 'specified' },
      { id: 'p2', teamScope: null },
    ])

    const modes = await readProductScopeModes(['p1', 'p2', 'p3'])
    expect(modes.get('p1')).toBe('specified')
    expect(modes.get('p2')).toBe('all')
    expect(modes.get('p3')).toBe('all')
  })

  it('空入参不查库', async () => {
    const modes = await readProductScopeModes([])
    expect(modes.size).toBe(0)
    expect(mockQuery).not.toHaveBeenCalled()
  })
})

describe('readProductScopeEntries / readProductTeamScopes', () => {
  it('按产品聚合指定团队明细', async () => {
    mockQuery.mockResolvedValue([
      { productId: 'p1', teamKey: 'teama', teamName: '团队A' },
      { productId: 'p1', teamKey: 'teamb', teamName: '团队B' },
    ])

    const entries = await readProductScopeEntries(['p1'])
    expect(entries.get('p1')).toEqual([
      { teamKey: 'teama', teamName: '团队A' },
      { teamKey: 'teamb', teamName: '团队B' },
    ])
  })

  it('合并模式与明细，未配置的产品返回 all + 空明细', async () => {
    mockColumnExists(true)
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('teamScope')) {
        return [{ id: 'p1', teamScope: 'specified' }]
      }
      return [{ productId: 'p1', teamKey: 'teama', teamName: '团队A' }]
    })

    const scopes = await readProductTeamScopes(['p1', 'p2'])
    expect(scopes.get('p1')).toEqual({ mode: 'specified', teams: [{ teamKey: 'teama', teamName: '团队A' }] })
    expect(scopes.get('p2')).toEqual({ mode: 'all', teams: [] })
  })

  it('关联表未迁移时按「无指定团队」降级，不抛错', async () => {
    mockColumnExists(true)
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('teamScope')) return [{ id: 'p1', teamScope: 'specified' }]
      throw Object.assign(new Error("Table 'promo_db.product_team_scopes' doesn't exist"), {
        code: 'ER_NO_SUCH_TABLE',
        errno: 1146,
      })
    })

    const scopes = await readProductTeamScopes(['p1'])
    expect(scopes.get('p1')).toEqual({ mode: 'specified', teams: [] })
  })

  it('其它数据库错误照常抛出，不静默吞掉', async () => {
    mockColumnExists(true)
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('teamScope')) return [{ id: 'p1', teamScope: 'all' }]
      throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' })
    })

    await expect(readProductTeamScopes(['p1'])).rejects.toThrow('connect ETIMEDOUT')
  })
})

describe('replaceProductTeamScope', () => {
  const connQuery = vi.fn()

  beforeEach(() => {
    connQuery.mockResolvedValue([{ affectedRows: 1 }])
    mockWithTransaction.mockImplementation(async (fn: never) => {
      return (fn as unknown as (c: unknown) => Promise<unknown>)({ query: connQuery })
    })
  })

  it('指定团队：同一事务写模式、清空旧明细并插入新明细', async () => {
    mockColumnExists(true)

    await replaceProductTeamScope('p1', 'specified', [
      { teamKey: 'teama', teamName: '团队A' },
    ])

    const sqls = connQuery.mock.calls.map((call) => String(call[0]))
    expect(sqls[0]).toContain('UPDATE products SET teamScope')
    expect(sqls[1]).toContain('DELETE FROM product_team_scopes')
    expect(sqls[2]).toContain('INSERT INTO product_team_scopes')
    expect(connQuery.mock.calls[2][1]).toEqual([[['p1', 'teama', '团队A']]])
  })

  it('全部团队：只改模式，不写明细', async () => {
    mockColumnExists(true)

    await replaceProductTeamScope('p1', 'all', [])

    const sqls = connQuery.mock.calls.map((call) => String(call[0]))
    expect(sqls.some((sql) => sql.includes('INSERT INTO product_team_scopes'))).toBe(false)
  })
})

describe('readDistinctUserTeamNames', () => {
  it('只返回非空团队名', async () => {
    mockQuery.mockResolvedValue([{ teamName: '团队A' }, { teamName: '' }])
    expect(await readDistinctUserTeamNames()).toEqual(['团队A'])
  })
})

describe('renameProductTeamScope', () => {
  const connQuery = vi.fn()

  beforeEach(() => {
    connQuery.mockReset()
    connQuery.mockResolvedValue([])
  })

  it('团队改名时同步比较键与展示名', async () => {
    await renameProductTeamScope({ query: connQuery } as never, 'old name', 'new name', 'New Name')

    const sqls = connQuery.mock.calls.map((call) => String(call[0]))
    expect(sqls[0]).toContain('DELETE FROM product_team_scopes WHERE teamKey')
    expect(sqls[1]).toContain('UPDATE product_team_scopes SET teamKey')
    expect(connQuery.mock.calls[1][1]).toEqual(['new name', 'New Name', 'old name'])
  })

  it('名称未变化时不做任何更新', async () => {
    await renameProductTeamScope({ query: connQuery } as never, 'same', 'same', 'Same')
    expect(connQuery).not.toHaveBeenCalled()
  })
})
