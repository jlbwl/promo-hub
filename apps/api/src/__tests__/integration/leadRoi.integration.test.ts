/**
 * AI 获客渠道 ROI 聚合的真实库校验。
 *
 * 默认跳过；启用方式：
 *   RUN_DB_INTEGRATION=1 npx vitest run apps/api/src/__tests__/integration/leadRoi.integration.test.ts
 *
 * 连接只指向本地独立测试库（TEST_DB_HOST/PORT/USER/PASSWORD/NAME），
 * 测试开始重建库并跑全量迁移，结束后删除库，不触碰任何生产连接。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql, { type Pool } from 'mysql2/promise'
import type { LeadRoiScope } from '../../data/leadRoi.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..', '..', '..')
const API_DIR = join(ROOT, 'apps', 'api')

const ENABLED = process.env.RUN_DB_INTEGRATION === '1'
const describeDb = ENABLED ? describe : describe.skip

const DB_NAME = process.env.TEST_DB_NAME || 'promo_hub_lead_roi_test'
if (!/^[a-z0-9_]+$/.test(DB_NAME)) {
  throw new Error(`TEST_DB_NAME 只允许小写字母、数字和下划线：${DB_NAME}`)
}

const DB_CONFIG = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 3306),
  user: process.env.TEST_DB_USER || 'root',
  password: process.env.TEST_DB_PASSWORD || '',
}

type LeadRoiModule = typeof import('../../data/leadRoi.js')

let pool: Pool
let roi: LeadRoiModule

async function recreateDatabase(): Promise<void> {
  const conn = await mysql.createConnection(DB_CONFIG)
  await conn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``)
  await conn.query(
    `CREATE DATABASE \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  )
  await conn.end()
}

function runMigrations(): void {
  const knexBin = join(API_DIR, 'node_modules', '.bin', 'knex')
  const result = spawnSync(knexBin, ['migrate:latest'], {
    cwd: API_DIR,
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'development',
      DB_HOST: DB_CONFIG.host,
      DB_PORT: String(DB_CONFIG.port),
      DB_USER: DB_CONFIG.user,
      DB_PASSWORD: DB_CONFIG.password,
      DB_NAME,
    },
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `knex migrate:latest 失败（exit=${result.status}）\n${result.stdout || ''}\n${result.stderr || ''}`
    )
  }
}

interface LeadFixture {
  leadId: string
  channel: string
  campaignId: string
  firstTouch: boolean
  promoUserId: string | null
  revoked?: boolean
  createdAt: string
}

const FIXTURES: LeadFixture[] = [
  // 抖音 · cmp-1：2 条有效（其中 1 条首触且已注册）+ 1 条已撤回
  { leadId: 'lead-douyin-1', channel: 'douyin', campaignId: 'cmp-1', firstTouch: true, promoUserId: 'u_1', createdAt: '2026-12-05 10:00:00' },
  { leadId: 'lead-douyin-2', channel: 'douyin', campaignId: 'cmp-1', firstTouch: false, promoUserId: null, createdAt: '2026-12-05 11:00:00' },
  { leadId: 'lead-douyin-3', channel: 'douyin', campaignId: 'cmp-1', firstTouch: false, promoUserId: null, revoked: true, createdAt: '2026-12-06 09:00:00' },
  // 小红书 · cmp-2：1 条有效首触未注册
  { leadId: 'lead-xhs-1', channel: 'xiaohongshu', campaignId: 'cmp-2', firstTouch: true, promoUserId: null, createdAt: '2026-12-07 09:00:00' },
  // 区间外：不应进入 12-01 ~ 12-10 的聚合
  { leadId: 'lead-old-1', channel: 'douyin', campaignId: 'cmp-1', firstTouch: true, promoUserId: 'u_2', createdAt: '2026-10-01 09:00:00' },
]

async function insertLead(fixture: LeadFixture): Promise<void> {
  await pool.query(
    `INSERT INTO lead_source
       (leadId, phoneHash, phoneHashKeyId, phoneTail, channel, campaignId, status, firstTouch,
        promoUserId, consentVersion, consentTextHash, consentSource, consentAt,
        consentIp, consentUserAgent, consentRevokedAt, createdAt, updatedAt)
     VALUES (?, NULL, 'h1', ?, ?, ?, ?, ?, ?, 'v1', 'hash', 'h5_form', ?, '', '', ?, ?, ?)`,
    [
      fixture.leadId,
      fixture.revoked ? '' : '1234',
      fixture.channel,
      fixture.campaignId,
      fixture.revoked ? 'revoked' : 'verified',
      fixture.firstTouch ? 1 : 0,
      fixture.promoUserId,
      fixture.createdAt,
      fixture.revoked ? fixture.createdAt : null,
      fixture.createdAt,
      fixture.createdAt,
    ]
  )
}

const SCOPE: LeadRoiScope = { from: '2026-12-01', to: '2026-12-10' }

describeDb('AI 获客渠道 ROI 聚合（真实库）', () => {
  beforeAll(async () => {
    await recreateDatabase()
    runMigrations()

    // 先固定 DB_*，再动态加载依赖 db 单例的模块，确保连接指向测试库
    process.env.DB_HOST = DB_CONFIG.host
    process.env.DB_PORT = String(DB_CONFIG.port)
    process.env.DB_USER = DB_CONFIG.user
    process.env.DB_PASSWORD = DB_CONFIG.password
    process.env.DB_NAME = DB_NAME
    process.env.NODE_ENV = 'test'

    const dbModule = await import('../../db.js')
    pool = dbModule.default
    roi = await import('../../data/leadRoi.js')

    for (const fixture of FIXTURES) {
      await insertLead(fixture)
    }
  }, 180_000)

  afterAll(async () => {
    if (pool) await pool.end()
    const conn = await mysql.createConnection(DB_CONFIG)
    await conn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``)
    await conn.end()
  })

  it('迁移已建立 ROI 聚合覆盖索引', async () => {
    const [rows] = await pool.query('SHOW INDEX FROM lead_source WHERE Key_name = ?', [
      'idx_lead_source_roi_time',
    ])
    expect((rows as unknown[]).length).toBeGreaterThan(0)
  })

  it('按渠道聚合：留资/首触/注册/撤回口径正确，区间外不计入', async () => {
    const buckets = await roi.aggregateLeadsByChannel(SCOPE)
    const byChannel = new Map(buckets.map((bucket) => [bucket.channel, bucket]))

    expect(byChannel.get('douyin')).toEqual({
      channel: 'douyin',
      campaignId: '',
      leads: 2,
      firstTouchLeads: 1,
      registered: 1,
      revoked: 1,
    })
    expect(byChannel.get('xiaohongshu')).toEqual({
      channel: 'xiaohongshu',
      campaignId: '',
      leads: 1,
      firstTouchLeads: 1,
      registered: 0,
      revoked: 0,
    })
    // 区间外的 lead-old-1 不在结果里
    expect(buckets.reduce((sum, bucket) => sum + bucket.leads, 0)).toBe(3)
  })

  it('按渠道 × 活动聚合：campaignId 维度正确', async () => {
    const buckets = await roi.aggregateLeadsByCampaign(SCOPE)

    expect(buckets).toEqual([
      { channel: 'douyin', campaignId: 'cmp-1', leads: 2, firstTouchLeads: 1, registered: 1, revoked: 1 },
      { channel: 'xiaohongshu', campaignId: 'cmp-2', leads: 1, firstTouchLeads: 1, registered: 0, revoked: 0 },
    ])
  })

  it('渠道筛选生效', async () => {
    const buckets = await roi.aggregateLeadsByCampaign({ ...SCOPE, channel: 'xiaohongshu' })

    expect(buckets).toHaveLength(1)
    expect(buckets[0]).toMatchObject({ channel: 'xiaohongshu', campaignId: 'cmp-2', leads: 1 })
  })

  it('按日聚合：日期与撤回分列', async () => {
    const daily = await roi.aggregateLeadsDaily(SCOPE)
    const key = (date: string, channel: string) => `${date}|${channel}`

    const map = new Map(daily.map((row) => [key(row.date, row.channel), row]))
    expect(map.get(key('2026-12-05', 'douyin'))).toMatchObject({
      leads: 2,
      firstTouchLeads: 1,
      registered: 1,
      revoked: 0,
    })
    expect(map.get(key('2026-12-06', 'douyin'))).toMatchObject({ leads: 0, revoked: 1 })
  })

  it('最近线索排除已撤回，且只返回脱敏所需列', async () => {
    const { list, total } = await roi.listRecentLeads({ ...SCOPE, page: 1, pageSize: 20 })

    expect(total).toBe(3)
    expect(list.map((lead) => lead.leadId)).not.toContain('lead-douyin-3')
    expect(list[0]).toHaveProperty('phoneTail')
    expect(list[0]).not.toHaveProperty('phoneHash')
    expect(list[0]).not.toHaveProperty('phoneEnc')
  })
})
