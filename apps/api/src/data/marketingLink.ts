import { query, queryOne } from '../db.js'

/**
 * 落地页推广链接登记表（`marketing_links`）。
 *
 * 只存「渠道 + 活动 + 有效期」这三件签名输入，**不存签名值与密钥**：
 * 签名每次按 `LEAD_PARAM_SIGNING_KEY` 现算，密钥轮换或有效期调整都不会留下过期副本。
 * `exp` 为 Unix 秒，0 表示长期有效（与 growth 手工脚本默认一致）。
 */

export interface MarketingLinkRow {
  id: string
  channel: string
  campaignId: string
  exp: number
  createdBy: string
  createdAt: string | Date
  updatedAt: string | Date
}

interface RawMarketingLinkRow {
  id: string
  channel: string
  campaignId: string
  exp: number | string | null
  createdBy: string | null
  createdAt: string | Date | null
  updatedAt: string | Date | null
}

const LINK_COLUMNS = 'id, channel, campaignId, exp, createdBy, createdAt, updatedAt'

function toRow(raw: RawMarketingLinkRow): MarketingLinkRow {
  return {
    id: raw.id,
    channel: raw.channel,
    campaignId: raw.campaignId,
    exp: Number(raw.exp) || 0,
    createdBy: raw.createdBy || '',
    createdAt: raw.createdAt || '',
    updatedAt: raw.updatedAt || '',
  }
}

/** 列表按创建时间正序：运营一眼能看到既有链接在前、新链接在后 */
export async function listMarketingLinks(): Promise<MarketingLinkRow[]> {
  const rows = (await query(
    `SELECT ${LINK_COLUMNS} FROM marketing_links ORDER BY createdAt ASC, id ASC`
  )) as RawMarketingLinkRow[]
  return rows.map(toRow)
}

export async function findMarketingLinkById(id: string): Promise<MarketingLinkRow | null> {
  const row = (await queryOne(
    `SELECT ${LINK_COLUMNS} FROM marketing_links WHERE id = ?`,
    [id]
  )) as RawMarketingLinkRow | null
  return row ? toRow(row) : null
}

/**
 * 同一「渠道 + 活动 + 有效期」只会得到同一个签名，重复登记没有意义。
 * exp 用 0 表示长期，避免 MySQL 唯一键对多个 NULL 不去重。
 */
export async function marketingLinkExists(
  channel: string,
  campaignId: string,
  exp: number
): Promise<boolean> {
  const row = (await queryOne(
    'SELECT id FROM marketing_links WHERE channel = ? AND campaignId = ? AND exp = ? LIMIT 1',
    [channel, campaignId, exp]
  )) as { id: string } | null
  return Boolean(row)
}

export interface MarketingLinkInput {
  id: string
  channel: string
  campaignId: string
  exp: number
  createdBy: string
}

export async function insertMarketingLink(input: MarketingLinkInput): Promise<void> {
  await query(
    `INSERT INTO marketing_links (id, channel, campaignId, exp, createdBy, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, NOW(), NOW())`,
    [input.id, input.channel, input.campaignId, input.exp, input.createdBy]
  )
}
