import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  API_RELEASE_ROOT,
  assertPersistentStorageReady,
  checkPersistentStorage,
} from '../persistentStorage.js'

/**
 * 敏感文件持久目录：
 * - 生产环境缺变量必须启动失败（不能只告警后回退到 api 目录）；
 * - 非生产保留回退；
 * - 健康检查必须能识别「目录落在发布目录内 / 不可写」。
 */
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** 把四个目录变量都指向发布目录之外的临时目录 */
function configureExternalDirs(): string {
  const base = makeTempDir('promo-storage-')
  vi.stubEnv('SETTLEMENT_VOUCHER_DIR', join(base, 'vouchers'))
  vi.stubEnv('MANAGER_APPLICATION_DOC_DIR', join(base, 'docs'))
  vi.stubEnv('COMMISSION_AUDIT_DIR', join(base, 'audits'))
  vi.stubEnv('DATA_DIR', join(base, 'data'))
  return base
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

describe('checkPersistentStorage', () => {
  it('四个目录都指向发布目录之外且可写 -> ok=true', () => {
    configureExternalDirs()

    const check = checkPersistentStorage()

    expect(check.ok).toBe(true)
    expect(check.reasons).toEqual([])
    expect(check.dirs).toHaveLength(4)
    expect(check.dirs.every((item) => item.configured && item.exists && item.writable)).toBe(true)
    expect(check.dirs.every((item) => !item.insideRelease)).toBe(true)
  })

  it('目录落在发布目录内 -> ok=false 且给出 insideRelease 原因', () => {
    configureExternalDirs()
    vi.stubEnv('SETTLEMENT_VOUCHER_DIR', join(API_RELEASE_ROOT, 'data', 'settlement-vouchers'))

    const check = checkPersistentStorage()

    const target = check.dirs.find((item) => item.key === 'settlement-vouchers')
    expect(target?.insideRelease).toBe(true)
    expect(target?.ok).toBe(false)
    expect(check.ok).toBe(false)
    expect(check.reasons.join('\n')).toContain('发布目录')
  })

  it('缺少配置项时标出未配置的变量名', () => {
    configureExternalDirs()
    vi.stubEnv('COMMISSION_AUDIT_DIR', '')

    const check = checkPersistentStorage()

    const target = check.dirs.find((item) => item.key === 'commission-audits')
    expect(target?.configured).toBe(false)
    expect(target?.ok).toBe(false)
    expect(target?.reason).toContain('COMMISSION_AUDIT_DIR')
  })

  it('目录不可写 -> writable=false（root 下跳过，权限位对 root 无效）', () => {
    if (typeof process.getuid === 'function' && process.getuid() === 0) return
    configureExternalDirs()
    const readonly = makeTempDir('promo-storage-ro-')
    chmodSync(readonly, 0o500)
    vi.stubEnv('MANAGER_APPLICATION_DOC_DIR', readonly)

    const check = checkPersistentStorage()

    const target = check.dirs.find((item) => item.key === 'manager-application-docs')
    expect(target?.writable).toBe(false)
    expect(target?.ok).toBe(false)
    expect(check.reasons.join('\n')).toContain('不可写')
  })
})

describe('assertPersistentStorageReady', () => {
  it('生产环境缺 SETTLEMENT_VOUCHER_DIR -> 直接抛错（不再回退到 api 目录）', () => {
    configureExternalDirs()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('SETTLEMENT_VOUCHER_DIR', '')

    expect(() => assertPersistentStorageReady()).toThrow(/SETTLEMENT_VOUCHER_DIR/)
  })

  it('生产环境把目录配在发布目录内 -> 直接抛错', () => {
    configureExternalDirs()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('MANAGER_APPLICATION_DOC_DIR', join(API_RELEASE_ROOT, 'data', 'manager-application-docs'))

    expect(() => assertPersistentStorageReady()).toThrow(/MANAGER_APPLICATION_DOC_DIR/)
  })

  it('非生产环境缺变量保留回退，不阻断启动', () => {
    vi.stubEnv('SETTLEMENT_VOUCHER_DIR', '')
    vi.stubEnv('MANAGER_APPLICATION_DOC_DIR', '')
    vi.stubEnv('COMMISSION_AUDIT_DIR', '')
    vi.stubEnv('DATA_DIR', '')

    expect(() => assertPersistentStorageReady()).not.toThrow()
  })

  it('生产环境配置齐全 -> 不抛错', () => {
    configureExternalDirs()
    vi.stubEnv('NODE_ENV', 'production')

    expect(() => assertPersistentStorageReady()).not.toThrow()
  })
})
