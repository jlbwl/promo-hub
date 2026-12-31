import { queryOne } from '../db.js'
import { columnExists } from './utils.js'

/**
 * 放单者（经理账号子类型）读取口径。
 *
 * 背景：放单者复用 managers 行 + JWT role=manager，仅用 managers.accountType 区分；
 * 详细方案见 docs/用户端我要放单_实现方案与分析.md §3.3。
 */

export type ManagerAccountType = 'manager' | 'publisher'

/** 放单者默认名额：与 publisher_profiles.quota 默认值保持一致 */
const DEFAULT_PUBLISHER_QUOTA = 1

/**
 * 读取经理账号子类型。
 *
 * accountType 列由迁移 20261231120000 新增；列不存在（未迁移环境）时一律按普通经理处理，
 * 保证上线顺序无关、也不会因为缺列让建品链路报 SQL 错误。
 */
export async function readManagerAccountType(managerId: string): Promise<ManagerAccountType> {
  if (!managerId) return 'manager'
  if (!(await columnExists('managers', 'accountType'))) return 'manager'

  const row = await queryOne<{ accountType?: string | null }>(
    'SELECT accountType FROM managers WHERE id = ?',
    [managerId]
  )
  return row?.accountType === 'publisher' ? 'publisher' : 'manager'
}

/**
 * 读取放单者名额（publisher_profiles.quota）。
 * 档案行缺失时按默认值 1 处理：P0 阶段放单档案由运营开通，代码不依赖档案存在性。
 */
export async function readPublisherQuota(managerId: string): Promise<number> {
  const row = await queryOne<{ quota?: number | string | null }>(
    'SELECT quota FROM publisher_profiles WHERE managerId = ?',
    [managerId]
  )
  const quota = Number(row?.quota ?? DEFAULT_PUBLISHER_QUOTA)
  return Number.isFinite(quota) && quota > 0 ? Math.floor(quota) : DEFAULT_PUBLISHER_QUOTA
}

/**
 * 统计经理名下产品数（占额口径：行存在即占额，删除才释放）。
 * 产品删除是物理删除，因此这里不需要过滤软删标记。
 */
export async function countManagerProducts(managerId: string): Promise<number> {
  const row = await queryOne<{ total?: number | string | null }>(
    'SELECT COUNT(*) AS total FROM products WHERE managerId = ?',
    [managerId]
  )
  return Number(row?.total ?? 0)
}
