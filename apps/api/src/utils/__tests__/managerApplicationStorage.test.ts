import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  getManagerApplicationDocDir,
  resolveManagerApplicationDocPath,
} from '../managerApplicationStorage.js'

/**
 * 证照访问权限的存储侧约束：
 * - 目录必须落在公开静态目录 /uploads 之外，不能被静态服务直出；
 * - storageKey 只允许纯文件名，目录穿越一律拒绝。
 */
describe('managerApplicationStorage', () => {
  const tempDirs: string[] = []

  afterAll(() => {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })

  it('默认目录不在 /uploads 公开静态目录下', () => {
    const dir = getManagerApplicationDocDir()

    expect(dir).not.toContain(`${sep}uploads${sep}`)
    expect(dir.endsWith(join('data', 'manager-application-docs'))).toBe(true)
  })

  it('支持通过 MANAGER_APPLICATION_DOC_DIR 指向发布目录之外的持久化路径', () => {
    const custom = mkdtempSync(join(tmpdir(), 'ma-docs-'))
    tempDirs.push(custom)
    vi.stubEnv('MANAGER_APPLICATION_DOC_DIR', custom)

    expect(getManagerApplicationDocDir()).toBe(custom)
  })

  it('拒绝对路径穿越与多级路径的 storageKey', () => {
    expect(resolveManagerApplicationDocPath('')).toBeNull()
    expect(resolveManagerApplicationDocPath('../secret.jpg')).toBeNull()
    expect(resolveManagerApplicationDocPath('..')).toBeNull()
    expect(resolveManagerApplicationDocPath('a/b.jpg')).toBeNull()
    expect(resolveManagerApplicationDocPath('/etc/passwd')).toBeNull()
  })

  it('纯文件名解析到私有目录内', () => {
    const resolved = resolveManagerApplicationDocPath('stored_1.jpg')

    expect(resolved).toBe(join(getManagerApplicationDocDir(), 'stored_1.jpg'))
    expect(resolved).not.toContain(`${sep}uploads${sep}`)
  })
})
