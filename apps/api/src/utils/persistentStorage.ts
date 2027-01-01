/**
 * 敏感 / 持久文件目录的统一校验（启动期 fail-fast + 健康检查）
 *
 * 背景：结算凭证、经理入驻证照、佣金审单截图都放在发布目录之外（发布时会整体替换 api 目录），
 * 正常发布由 deploy-remote.sh 强制写入外部持久目录。但绕过脚本手工启动时，
 * 生产环境缺变量只会打一条告警并回退到 api 目录，文件会随下一次发布消失，
 * 而且健康检查完全看不出来。这里把「目录怎么配」收敛成一处：
 *
 * - 启动期（仅生产）：缺变量 / 目录落在发布目录内 / 目录不可写 -> 直接抛错，进程起不来；
 * - 健康检查：逐目录输出「是否配置、是否在发布目录外、是否存在、是否可写」，
 *   任一项不满足即 degraded（200 + 明确原因），不把配置问题放大成整站 503。
 *
 * 注意：目录位置判断按 realpath 比较，避免 `current` 符号链接把「发布目录」判错。
 */
import { accessSync, constants, mkdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_COMMISSION_AUDIT_DIR,
  getCommissionAuditDir,
} from './commissionAuditStorage.js'
import {
  DEFAULT_MANAGER_APPLICATION_DOC_DIR,
  getManagerApplicationDocDir,
} from './managerApplicationStorage.js'
import {
  DEFAULT_SETTLEMENT_VOUCHER_DIR,
  getSettlementVoucherDir,
} from './settlementVoucherStorage.js'
import logger from './logger.js'

/** 发布目录根（= apps/api，发布时整体替换）：编译前后都是本文件的上两级 */
export const API_RELEASE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** 数据根目录未配置时的默认值（发布目录内，仅非生产可用） */
export const DEFAULT_DATA_DIR = resolve(API_RELEASE_ROOT, 'data')

export interface PersistentDirSpec {
  key: string
  envName: string
  label: string
  /** 未配置时的回退目录（落在发布目录内，仅非生产可用） */
  defaultDir: string
}

export function getPersistentDirSpecs(): PersistentDirSpec[] {
  return [
    {
      key: 'settlement-vouchers',
      envName: 'SETTLEMENT_VOUCHER_DIR',
      label: '结算凭证',
      defaultDir: DEFAULT_SETTLEMENT_VOUCHER_DIR,
    },
    {
      key: 'manager-application-docs',
      envName: 'MANAGER_APPLICATION_DOC_DIR',
      label: '经理入驻证照',
      defaultDir: DEFAULT_MANAGER_APPLICATION_DOC_DIR,
    },
    {
      key: 'commission-audits',
      envName: 'COMMISSION_AUDIT_DIR',
      label: '佣金审单截图',
      defaultDir: DEFAULT_COMMISSION_AUDIT_DIR,
    },
    {
      key: 'data-dir',
      envName: 'DATA_DIR',
      label: '数据目录（图片/收款码/AI 工作台小程序码）',
      defaultDir: DEFAULT_DATA_DIR,
    },
  ]
}

export interface PersistentDirState {
  key: string
  envName: string
  label: string
  dir: string
  /** 是否显式配置了环境变量 */
  configured: boolean
  /** 目录是否落在发布目录内（发布整体替换 api 时会丢文件） */
  insideRelease: boolean
  exists: boolean
  writable: boolean
  ok: boolean
  /** 不满足项的具体原因（ok=true 时为空） */
  reason?: string
}

function realOrResolved(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/** 目录是否在发布目录内（含发布目录本身） */
function isInsideReleaseDir(dir: string): boolean {
  const target = realOrResolved(dir)
  const root = realOrResolved(API_RELEASE_ROOT)
  return target === root || target.startsWith(root + sep)
}

/** 真实写一个探针文件：root 用户下 access(W_OK) 恒为真，只有实际写入才能发现只读挂载 */
function isWritableDir(dir: string): boolean {
  const probe = resolve(dir, `.health-write-probe-${process.pid}-${Date.now()}`)
  try {
    accessSync(dir, constants.W_OK)
    writeFileSync(probe, 'ok')
    unlinkSync(probe)
    return true
  } catch {
    try {
      unlinkSync(probe)
    } catch {
      // 清理失败不影响判定
    }
    return false
  }
}

function inspectDir(spec: PersistentDirSpec): PersistentDirState {
  const configured = (process.env[spec.envName] || '').trim()
  const dir = configured || spec.defaultDir
  const insideRelease = isInsideReleaseDir(dir)
  let exists = false
  let writable = false
  try {
    mkdirSync(dir, { recursive: true })
    exists = statSync(dir).isDirectory()
    writable = exists ? isWritableDir(dir) : false
  } catch {
    exists = false
    writable = false
  }

  const reasons: string[] = []
  if (!configured) reasons.push(`未配置 ${spec.envName}`)
  if (insideRelease) reasons.push(`目录在发布目录内（${dir}），发布替换后会丢失文件`)
  if (!exists) reasons.push(`目录不存在且无法创建（${dir}）`)
  else if (!writable) reasons.push(`目录不可写（${dir}）`)

  return {
    key: spec.key,
    envName: spec.envName,
    label: spec.label,
    dir,
    configured: Boolean(configured),
    insideRelease,
    exists,
    writable,
    ok: reasons.length === 0,
    ...(reasons.length > 0 ? { reason: reasons.join('；') } : {}),
  }
}

export interface PersistentStorageCheck {
  ok: boolean
  dirs: PersistentDirState[]
  /** 供 /api/health 的 degradedReasons 直接展示 */
  reasons: string[]
}

/** 健康检查用：不抛错，逐目录给出结论 */
export function checkPersistentStorage(): PersistentStorageCheck {
  const dirs = getPersistentDirSpecs().map(inspectDir)
  const reasons = dirs
    .filter((item) => !item.ok)
    .map((item) => `storage ${item.key}: ${item.reason ?? 'unavailable'}`)
  return { ok: reasons.length === 0, dirs, reasons }
}

/**
 * 启动期校验。
 *
 * 生产：任一项不满足直接抛错（fail-fast），避免进程起来后把敏感文件写进发布目录；
 * 非生产：只告警并保留回退目录，本地开发不需要额外配置。
 */
export function assertPersistentStorageReady(): void {
  const check = checkPersistentStorage()
  if (check.ok) {
    logger.info('[storage] 持久目录校验通过', {
      dirs: check.dirs.map((item) => `${item.key}=${item.dir}`),
    })
    return
  }

  const production = process.env.NODE_ENV === 'production'
  if (production) {
    const detail = check.dirs
      .filter((item) => !item.ok)
      .map((item) => ` - ${item.envName}（${item.label}）：${item.reason ?? '不可用'}`)
      .join('\n')
    throw new Error(
      `敏感文件持久目录配置不合法，生产环境拒绝启动：\n${detail}\n` +
        '请把这些变量指向发布目录之外的持久化路径（可参考 apps/api/.env.example）'
    )
  }

  for (const reason of check.reasons) {
    logger.warn(`[storage] ${reason}（非生产环境，保留回退目录）`)
  }
}

/** 三个私有目录的 getter：生产缺变量时由各模块自身抛错，这里集中触发一次便于 fail-fast */
export function resolvePrivateStorageDirs(): string[] {
  return [getSettlementVoucherDir(), getManagerApplicationDocDir(), getCommissionAuditDir()]
}
