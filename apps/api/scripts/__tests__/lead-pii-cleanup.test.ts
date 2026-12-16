import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * lead_source PII 清理（`scripts/lead-pii-cleanup.ts`）的三条规则与运维约束。
 *
 * 用一个最小的内存假库替身执行脚本发出的 SQL（与 upsertLead.test 的做法一致）：
 * 只实现脚本真正用到的语句形状，断言落在"行变成什么样"上，而不是 SQL 文本上。
 */

type LeadRow = {
  leadId: string
  phoneHash: string | null
  phoneTail: string
  phoneEnc: string | null
  channel: string
  campaignId: string
  status: string
  promoUserId: string | null
  consentIp: string
  consentUserAgent: string
  consentRevokedAt: string | null
  createdAt: string
}

type RunRow = {
  runDate: string
  scanned: number
  encryptedCleared: number
  rowsDeleted: number
  status: string
  errorSample: string
  startedAt: string
  finishedAt: string | null
}

const NOW = new Date('2026-12-16T04:00:00+08:00')
const DAY_MS = 24 * 60 * 60 * 1000

const beijing = (date: Date): string =>
  new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().replace('T', ' ').substring(0, 19)

const daysAgo = (days: number): string => beijing(new Date(NOW.getTime() - days * DAY_MS))

const HASH_REGISTERED = '1'.repeat(64)
const HASH_EXPIRED = '2'.repeat(64)
const HASH_KEPT = '3'.repeat(64)
const HASH_REVOKED = '4'.repeat(64)

const lead = (overrides: Partial<LeadRow> & { leadId: string }): LeadRow => ({
  phoneHash: '9'.repeat(64),
  phoneTail: '0000',
  phoneEnc: null,
  channel: 'douyin',
  campaignId: 'c1',
  status: 'unverified',
  promoUserId: null,
  consentIp: '',
  consentUserAgent: '',
  consentRevokedAt: null,
  createdAt: daysAgo(10),
  ...overrides,
})

/**
 * 内存假库：按语句特征分派，语义与脚本的 WHERE 条件一致。
 * `failOn` 用于注入失败（验证 errorSample 落库）。
 */
function createFakePool(options: { leads: LeadRow[]; failOn?: string; now?: Date }) {
  const leads = options.leads
  const runs: RunRow[] = []
  const now = options.now ?? NOW
  const queries: string[] = []

  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim()
    queries.push(s)
    if (options.failOn && s.startsWith(options.failOn)) {
      // 故意把手机号塞进错误信息：验证 errorSample 会擦除
      throw new Error('模拟失败：Duplicate entry for phone 13800001111')
    }
    const limitMatch = s.match(/LIMIT (\d+)$/)
    const limit = limitMatch ? Number(limitMatch[1]) : 0

    // ---- lead_pii_cleanup_run ----
    if (s.includes('FROM lead_pii_cleanup_run')) {
      if (s.startsWith('SELECT runDate, status FROM')) {
        const hit = runs.find((run) => run.runDate === params[0])
        return [hit ? [{ runDate: hit.runDate, status: hit.status }] : [], []]
      }
      const sorted = [...runs].sort((a, b) => (a.runDate < b.runDate ? 1 : -1))
      return [sorted.slice(0, limit || sorted.length), []]
    }
    if (s.startsWith('INSERT INTO lead_pii_cleanup_run')) {
      runs.push({
        runDate: String(params[0]),
        scanned: 0,
        encryptedCleared: 0,
        rowsDeleted: 0,
        status: 'running',
        errorSample: '',
        startedAt: beijing(now),
        finishedAt: null,
      })
      return [{ affectedRows: 1 }, []]
    }
    if (s.startsWith('UPDATE lead_pii_cleanup_run')) {
      const run = runs.find((row) => row.runDate === params[params.length - 1])
      if (!run) return [{ affectedRows: 0 }, []]
      if (s.includes('startedAt = NOW(3)')) {
        run.scanned = 0
        run.encryptedCleared = 0
        run.rowsDeleted = 0
        run.status = 'running'
        run.errorSample = ''
        run.startedAt = beijing(now)
        run.finishedAt = null
      } else {
        run.status = String(params[0])
        run.scanned = Number(params[1])
        run.encryptedCleared = Number(params[2])
        run.rowsDeleted = Number(params[3])
        run.errorSample = String(params[4])
        run.finishedAt = beijing(now)
      }
      return [{ affectedRows: 1 }, []]
    }

    // ---- 规则 2：整行删除 ----
    if (s.startsWith('DELETE FROM lead_source')) {
      const cutoff = String(params[0])
      const ids = params.slice(1) as string[]
      const doomed = leads.filter(
        (row) =>
          row.createdAt < cutoff &&
          row.promoUserId === null &&
          row.consentRevokedAt === null &&
          ids.includes(row.leadId)
      )
      for (const row of doomed) leads.splice(leads.indexOf(row), 1)
      return [{ affectedRows: doomed.length }, []]
    }

    // ---- 规则 1 / 规则 3：更新 ----
    if (s.startsWith('UPDATE lead_source')) {
      const ids = params as string[]
      const targets = leads.filter((row) => ids.includes(row.leadId))
      if (s.includes('phoneTail')) {
        const hit = targets.filter(
          (row) =>
            row.consentRevokedAt !== null &&
            (row.phoneEnc !== null ||
              row.phoneHash !== null ||
              row.phoneTail !== '' ||
              row.consentIp !== '' ||
              row.consentUserAgent !== '')
        )
        for (const row of hit) {
          row.phoneEnc = null
          row.phoneHash = null
          row.phoneTail = ''
          row.consentIp = ''
          row.consentUserAgent = ''
        }
        return [{ affectedRows: hit.length }, []]
      }
      const hit = targets.filter((row) => row.promoUserId !== null && row.phoneEnc !== null)
      for (const row of hit) row.phoneEnc = null
      return [{ affectedRows: hit.length }, []]
    }

    // ---- 规则 3：已撤回候选 ----
    if (s.startsWith('SELECT leadId, phoneEnc FROM lead_source')) {
      const hit = leads
        .filter(
          (row) =>
            row.consentRevokedAt !== null &&
            (row.phoneEnc !== null ||
              row.phoneHash !== null ||
              row.phoneTail !== '' ||
              row.consentIp !== '' ||
              row.consentUserAgent !== '')
        )
        .sort((a, b) => (a.createdAt === b.createdAt ? (a.leadId < b.leadId ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1))
      return [hit.slice(0, limit).map((row) => ({ leadId: row.leadId, phoneEnc: row.phoneEnc })), []]
    }

    // ---- 规则 1 / 规则 2：候选与探针 ----
    if (s.startsWith('SELECT leadId FROM lead_source')) {
      if (s.includes('consentRevokedAt IS NOT NULL')) {
        const hit = leads.filter(
          (row) =>
            row.consentRevokedAt !== null &&
            (row.phoneEnc !== null ||
              row.phoneHash !== null ||
              row.phoneTail !== '' ||
              row.consentIp !== '' ||
              row.consentUserAgent !== '')
        )
        return [hit.slice(0, limit).map((row) => ({ leadId: row.leadId })), []]
      }
      if (s.includes('createdAt <')) {
        const cutoff = String(params[0])
        const hit = leads
          .filter(
            (row) =>
              row.createdAt < cutoff && row.promoUserId === null && row.consentRevokedAt === null
          )
          .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt === b.createdAt ? 0 : 1))
        return [hit.slice(0, limit).map((row) => ({ leadId: row.leadId })), []]
      }
      const hit = leads.filter((row) => row.promoUserId !== null && row.phoneEnc !== null)
      return [hit.slice(0, limit).map((row) => ({ leadId: row.leadId })), []]
    }

    throw new Error(`假库未覆盖的语句：${s}`)
  })

  return { query, leads, runs, queries }
}

const { runLeadPiiCleanup, runCleanupCli, redactErrorSample, evaluateAlerts, retentionCutoff } =
  await import('../lead-pii-cleanup.js')

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('rule 1：已注册清空 phoneEnc', () => {
  it('清空密文但保留 phoneHash / phoneTail', async () => {
    const registered = lead({
      leadId: 'lead_reg',
      phoneHash: HASH_REGISTERED,
      phoneTail: '0004',
      phoneEnc: 'v1:registered-cipher',
      promoUserId: 'u_1',
      status: 'registered',
    })
    const pool = createFakePool({ leads: [registered] })

    const summary = await runLeadPiiCleanup({ pool, now: NOW })

    expect(summary.skipped).toBe(false)
    expect(summary.scanned).toBe(1)
    expect(summary.encryptedCleared).toBe(1)
    expect(summary.rowsDeleted).toBe(0)
    expect(registered.phoneEnc).toBeNull()
    // hash 是账号侧去重锚点，必须保留
    expect(registered.phoneHash).toBe(HASH_REGISTERED)
    expect(registered.phoneTail).toBe('0004')
    expect(pool.runs[0]).toMatchObject({
      runDate: '2026-12-16',
      status: 'done',
      scanned: 1,
      encryptedCleared: 1,
      rowsDeleted: 0,
    })
  })
})

describe('rule 2：未注册满 180 天整行删除', () => {
  it('181 天前的未注册行整行消失（连 hash 都不留）', async () => {
    const expired = lead({ leadId: 'lead_expired', phoneHash: HASH_EXPIRED, phoneEnc: 'v1:x', createdAt: daysAgo(181) })
    const pool = createFakePool({ leads: [expired] })

    const summary = await runLeadPiiCleanup({ pool, now: NOW })

    expect(summary.rowsDeleted).toBe(1)
    expect(summary.encryptedCleared).toBe(0)
    expect(pool.leads).toHaveLength(0)
  })

  it('边界：179 天保留、181 天删除', async () => {
    const kept = lead({ leadId: 'lead_179', phoneHash: HASH_KEPT, createdAt: daysAgo(179) })
    const expired = lead({ leadId: 'lead_181', phoneHash: HASH_EXPIRED, createdAt: daysAgo(181) })
    const pool = createFakePool({ leads: [kept, expired] })

    const summary = await runLeadPiiCleanup({ pool, now: NOW })

    expect(summary.rowsDeleted).toBe(1)
    expect(pool.leads.map((row) => row.leadId)).toEqual(['lead_179'])
  })

  it('已注册行即使超过 180 天也不删（只清密文）', async () => {
    const registered = lead({
      leadId: 'lead_reg_old',
      phoneEnc: 'v1:old',
      promoUserId: 'u_1',
      status: 'registered',
      createdAt: daysAgo(400),
    })
    const pool = createFakePool({ leads: [registered] })

    const summary = await runLeadPiiCleanup({ pool, now: NOW })

    expect(summary.rowsDeleted).toBe(0)
    expect(summary.encryptedCleared).toBe(1)
    expect(pool.leads).toHaveLength(1)
  })

  it('保留截止线是 createdAt + 180 天（单一 时钟，不用 expireAt）', () => {
    expect(retentionCutoff(NOW)).toBe('2026-06-19 04:00:00')
  })
})

describe('rule 3：已撤回清空 PII 但保留骨架行', () => {
  it('清空全部 PII 列，保留 leadId + revoked 标记', async () => {
    const revoked = lead({
      leadId: 'lead_revoked',
      phoneHash: HASH_REVOKED,
      phoneTail: '1111',
      phoneEnc: 'v1:revoked',
      consentIp: '1.2.3.4',
      consentUserAgent: 'Mozilla/5.0',
      consentRevokedAt: '2026-12-15 10:00:00',
      status: 'revoked',
    })
    const pool = createFakePool({ leads: [revoked] })

    const summary = await runLeadPiiCleanup({ pool, now: NOW })

    expect(summary.encryptedCleared).toBe(1)
    expect(summary.rowsDeleted).toBe(0)
    expect(pool.leads).toHaveLength(1)
    const row = pool.leads[0]
    expect(row.leadId).toBe('lead_revoked')
    expect(row.consentRevokedAt).toBe('2026-12-15 10:00:00')
    expect(row.phoneEnc).toBeNull()
    expect(row.phoneHash).toBeNull()
    expect(row.phoneTail).toBe('')
    expect(row.consentIp).toBe('')
    expect(row.consentUserAgent).toBe('')
  })

  it('已撤回且超过 180 天也不整行删除（骨架行不得消失）', async () => {
    const revoked = lead({
      leadId: 'lead_revoked_old',
      phoneEnc: 'v1:old',
      consentRevokedAt: '2026-06-01 00:00:00',
      status: 'revoked',
      createdAt: daysAgo(400),
    })
    const pool = createFakePool({ leads: [revoked] })

    const summary = await runLeadPiiCleanup({ pool, now: NOW })

    expect(summary.rowsDeleted).toBe(0)
    expect(pool.leads).toHaveLength(1)
    expect(pool.leads[0].phoneEnc).toBeNull()
  })
})

describe('幂等与锁', () => {
  it('同日重复运行默认跳过，计数不重复累加', async () => {
    const registered = lead({ leadId: 'lead_reg', phoneEnc: 'v1:a', promoUserId: 'u_1', status: 'registered' })
    const pool = createFakePool({ leads: [registered] })

    const first = await runLeadPiiCleanup({ pool, now: NOW })
    const second = await runLeadPiiCleanup({ pool, now: NOW })

    expect(first.encryptedCleared).toBe(1)
    expect(second.skipped).toBe(true)
    expect(second.skipReason).toBe('already-done')
    expect(pool.runs).toHaveLength(1)
    expect(pool.runs[0]).toMatchObject({ scanned: 1, encryptedCleared: 1, rowsDeleted: 0 })
  })

  it('--rerun 强行重跑：计数清零、不重复计已清理的行', async () => {
    const registered = lead({ leadId: 'lead_reg', phoneEnc: 'v1:a', promoUserId: 'u_1', status: 'registered' })
    const pool = createFakePool({ leads: [registered] })

    await runLeadPiiCleanup({ pool, now: NOW })
    const rerun = await runLeadPiiCleanup({ pool, now: NOW, rerun: true })

    expect(rerun.skipped).toBe(false)
    expect(rerun.scanned).toBe(0)
    expect(rerun.encryptedCleared).toBe(0)
    expect(pool.runs[0]).toMatchObject({ status: 'done', scanned: 0, encryptedCleared: 0 })
  })

  it('拿不到 Redis 锁直接退出，不碰任何数据', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const pool = createFakePool({ leads: [lead({ leadId: 'lead_reg', phoneEnc: 'v1:a', promoUserId: 'u_1' })] })
    const redis = {
      set: vi.fn(async () => null),
      eval: vi.fn(async () => 0),
    }

    const result = await runCleanupCli({ pool, redis, now: NOW })

    expect(result.exitCode).toBe(0)
    expect(result.summary).toBeUndefined()
    expect(pool.query).not.toHaveBeenCalled()
    expect(warn.mock.calls.some((call) => String(call[0]).includes('未抢到锁'))).toBe(true)
  })

  it('抢到锁后正常执行并释放锁', async () => {
    const pool = createFakePool({ leads: [] })
    const redis = {
      set: vi.fn(async () => 'OK'),
      eval: vi.fn(async () => 1),
    }

    const result = await runCleanupCli({ pool, redis, now: NOW })

    expect(result.exitCode).toBe(0)
    expect(redis.set).toHaveBeenCalledTimes(1)
    expect(String(redis.set.mock.calls[0][0])).toContain('2026-12-16')
    expect(redis.eval).toHaveBeenCalledTimes(1)
  })

  it('Redis 不可用时不清理（退出码 2），--force 才放行', async () => {
    const pool = createFakePool({ leads: [] })

    const blocked = await runCleanupCli({ pool, redis: null, now: NOW })
    expect(blocked.exitCode).toBe(2)
    expect(pool.query).not.toHaveBeenCalled()

    const forced = await runCleanupCli({ pool, redis: null, now: NOW, force: true })
    expect(forced.exitCode).toBe(0)
    expect(pool.runs).toHaveLength(1)
  })
})

describe('失败与告警', () => {
  it('失败时写 status=failed 与脱敏后的 errorSample（不含手机号明文）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const pool = createFakePool({
      leads: [lead({ leadId: 'lead_expired', createdAt: daysAgo(181) })],
      failOn: 'DELETE FROM lead_source',
    })

    const result = await runCleanupCli({ pool, redis: null, force: true, now: NOW })

    expect(result.exitCode).toBe(1)
    expect(pool.runs[0].status).toBe('failed')
    expect(pool.runs[0].errorSample).toContain('[phone]')
    expect(pool.runs[0].errorSample).not.toContain('13800001111')
    expect(pool.runs[0].finishedAt).not.toBeNull()
  })

  it('redactErrorSample 同时擦除密文与 64 位哈希', () => {
    const sample = redactErrorSample(
      new Error(`写入失败 v1:AAAbbbCCC=== 手机 13900001111 hash ${'a'.repeat(64)}`)
    )
    expect(sample).toContain('[cipher]')
    expect(sample).toContain('[phone]')
    expect(sample).toContain('[hash]')
    expect(sample).not.toContain('13900001111')
    expect(sample.length).toBeLessThanOrEqual(255)
  })

  it('连续两次失败触发告警', () => {
    const runs = [
      { runDate: '2026-12-16', scanned: 0, encryptedCleared: 0, rowsDeleted: 0, status: 'failed', errorSample: '', finishedAt: '2026-12-16 04:00:00' },
      { runDate: '2026-12-15', scanned: 0, encryptedCleared: 0, rowsDeleted: 0, status: 'failed', errorSample: '', finishedAt: '2026-12-15 04:00:00' },
    ]
    expect(evaluateAlerts(runs, NOW).some((alert) => alert.includes('连续 2 次清理失败'))).toBe(true)
  })

  it('最近一次成功超过 26 小时触发告警，25 小时内不告警', () => {
    const run = (finishedAt: string) => [
      { runDate: '2026-12-15', scanned: 0, encryptedCleared: 0, rowsDeleted: 0, status: 'done', errorSample: '', finishedAt },
    ]
    expect(evaluateAlerts(run('2026-12-15 01:00:00'), NOW).some((alert) => alert.includes('超过 26 小时'))).toBe(true)
    expect(evaluateAlerts(run('2026-12-15 03:00:00'), NOW)).toEqual([])
  })

  it('从未成功过时也告警', () => {
    expect(evaluateAlerts([], NOW).some((alert) => alert.includes('尚无成功运行记录'))).toBe(true)
  })

  it('mysql2 返回 Date 形态的 runDate/finishedAt 不会误报（线上实测过的坑）', () => {
    const finishedAt = new Date(NOW.getTime() - 1 * 60 * 60 * 1000)
    const runs = [
      {
        // DATE 列经 mysql2 + timezone:'+08:00' 转换后的形态
        runDate: new Date('2026-12-16T16:00:00.000Z'),
        scanned: 3,
        encryptedCleared: 2,
        rowsDeleted: 1,
        status: 'done',
        errorSample: '',
        finishedAt,
      },
    ]
    expect(evaluateAlerts(runs, NOW)).toEqual([])
  })

  it('Date 形态且超期时文案仍是 YYYY-MM-DD', () => {
    const runs = [
      {
        runDate: new Date('2026-12-14T16:00:00.000Z'),
        scanned: 0,
        encryptedCleared: 0,
        rowsDeleted: 0,
        status: 'done',
        errorSample: '',
        finishedAt: new Date(NOW.getTime() - 30 * 60 * 60 * 1000),
      },
    ]
    const alerts = evaluateAlerts(runs, NOW)
    expect(alerts.some((alert) => alert.includes('runDate=2026-12-15'))).toBe(true)
    expect(alerts.some((alert) => alert.includes('超过 26 小时'))).toBe(true)
  })
})

describe('分批上限', () => {
  it('单批 500 行、触达安全上限标出 truncated', async () => {
    const leads = Array.from({ length: 3 }, (_, index) =>
      lead({ leadId: `lead_${index}`, phoneEnc: `v1:${index}`, promoUserId: `u_${index}`, status: 'registered' })
    )
    const pool = createFakePool({ leads })

    const summary = await runLeadPiiCleanup({ pool, now: NOW, batchSize: 2, maxBatches: 1 })

    expect(summary.batches).toBe(1)
    expect(summary.encryptedCleared).toBe(2)
    expect(summary.truncated).toBe(true)
    expect(pool.leads.filter((row) => row.phoneEnc !== null)).toHaveLength(1)
  })
})
