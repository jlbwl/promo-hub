import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

const FIXTURE_CANDIDATES = [
  resolve(process.cwd(), 'apps/api/src/utils/__tests__/fixtures/beijingDateCases.ts'),
  resolve(process.cwd(), 'src/utils/__tests__/fixtures/beijingDateCases.ts'),
]
const FIXTURE = FIXTURE_CANDIDATES.find(existsSync) ?? FIXTURE_CANDIDATES[0]
const ZONES = ['Asia/Shanghai', 'UTC', 'America/New_York']

function runWithTz(tz: string): string {
  return execFileSync(process.execPath, ['--import', 'tsx', FIXTURE], {
    env: { ...process.env, TZ: tz, DOTENV_CONFIG_QUIET: 'true' },
    encoding: 'utf8',
    timeout: 30000,
  }).trim()
}

describe('北京时间计算与进程 TZ 无关', () => {
  const outputs = new Map<string, string>()

  beforeAll(() => {
    for (const tz of ZONES) {
      outputs.set(tz, runWithTz(tz))
    }
  }, 120000)

  it('Asia/Shanghai、UTC、America/New_York 三种进程时区输出完全一致', () => {
    const distinct = new Set(outputs.values())
    expect(distinct.size).toBe(1)
  }, 30000)

  it('跨零点、跨年与提现批次日期都按北京时间计算', () => {
    const parsed = JSON.parse(outputs.get('America/New_York') ?? '[]')
    expect(parsed.map((item: { dateTime: string }) => item.dateTime)).toEqual([
      '2026-11-27 21:30:00',
      '2026-11-27 23:59:59',
      '2026-11-28 00:00:00',
      '2027-01-01 00:30:00',
    ])
    expect(parsed.map((item: { dateKey: string }) => item.dateKey)).toEqual([
      '2026-11-27',
      '2026-11-27',
      '2026-11-28',
      '2027-01-01',
    ])
    expect(parsed.map((item: { compact: string }) => item.compact)).toEqual([
      '20261127213000',
      '20261127235959',
      '20261128000000',
      '20270101003000',
    ])
    expect(parsed.map((item: { mysql: string }) => item.mysql)).toEqual([
      '2026-11-27 21:30:00',
      '2026-11-27 23:59:59',
      '2026-11-28 00:00:00',
      '2027-01-01 00:30:00',
    ])
    expect(parsed.map((item: { nextBatch: string }) => item.nextBatch)).toEqual([
      '2026-12-10',
      '2026-12-10',
      '2026-12-10',
      '2027-01-10',
    ])
  }, 30000)
})
