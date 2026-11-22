import { throwBadRequest, throwForbidden } from '@promo/shared'
import {
  listPayableLedger,
  listReceivableLedger,
  type LedgerQueryParams,
  type PayableLedgerRow,
  type ReceivableLedgerRow,
} from '../data/index.js'
import type { SettlementOperator } from './SettlementService.js'

/**
 * 平台资金台账 · 应收/应付/净额对账（只读汇总）
 *
 * 口径：
 * - 应收取 platform_receipts（应缴 / 已收 / 待收），日期列 = 应收审核期间；
 * - 应付取第一步的预付 + 尾款 mark_paid 聚合，日期列 = 实际打款日范围；
 * - 净额 = 应收应缴 − 应付合计，按经理 + 团队逐行计算；
 * - 不强行同日配对；页面顶部按应收/应付/净额三行分列，不合并成单一总额；
 * - 佣金核销页仍是按流水的唯一事实源，这里只做经营口径汇总。
 */

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export type LedgerOperator = SettlementOperator & { name?: string }

export interface LedgerQuery {
  managerId?: string
  keyword?: string
  startDate?: string
  endDate?: string
}

export type LedgerExportSource = 'receivable' | 'payable'

interface ReceivableSide {
  receiptCount: number
  periodStart: string
  periodEnd: string
  dueCents: number
  receivedCents: number
  pendingCents: number
}

interface PayableSide {
  itemCount: number
  amountCents: number
  prepayCents: number
  tailCents: number
  firstPayDate: string
  lastPayDate: string
}

export interface LedgerEntry {
  key: string
  managerId: string
  managerNameSnapshot: string
  teamName: string
  receivable: ReceivableSide | null
  payable: PayableSide | null
  /** 应收应缴 − 应付；仅一边有数据时按 0 参与计算 */
  netCents: number
}

export interface LedgerOverview {
  summary: {
    receivable: {
      receiptCount: number
      dueCents: number
      receivedCents: number
      pendingCents: number
    }
    payable: {
      itemCount: number
      amountCents: number
      prepayCents: number
      tailCents: number
    }
    /** 净额 = 应收应缴合计 − 应付合计 */
    netCents: number
  }
  entries: LedgerEntry[]
}

function assertAdmin(operator: LedgerOperator): void {
  if (operator.role !== 'admin') throwForbidden('仅平台管理员可查看净额对账')
}

function normalizeOptionalDate(value: string | undefined, label: string): string | undefined {
  const trimmed = String(value || '').trim().slice(0, 10)
  if (!trimmed) return undefined
  if (!DATE_PATTERN.test(trimmed)) throwBadRequest(`${label}格式应为 YYYY-MM-DD`)
  return trimmed
}

function toAmount(value: unknown): number {
  return Number(value) || 0
}

function entryKey(managerId: string, teamName: string): string {
  return `${managerId}|${teamName}`
}

function escapeCsv(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  return `"${text.replace(/"/g, '""')}"`
}

function centsToYuan(cents: number): string {
  return (cents / 100).toFixed(2)
}

function buildQuery(query: LedgerQuery): LedgerQueryParams {
  const startDate = normalizeOptionalDate(query.startDate, '开始日期')
  const endDate = normalizeOptionalDate(query.endDate, '结束日期')
  if (startDate && endDate && startDate > endDate) {
    throwBadRequest('开始日期不能晚于结束日期')
  }
  return {
    managerId: String(query.managerId || '').trim() || undefined,
    keyword: String(query.keyword || '').trim() || undefined,
    startDate,
    endDate,
  }
}

function mapReceivable(row: ReceivableLedgerRow): ReceivableSide {
  return {
    receiptCount: toAmount(row.receiptCount),
    periodStart: String(row.periodStart || ''),
    periodEnd: String(row.periodEnd || ''),
    dueCents: toAmount(row.dueCents),
    receivedCents: toAmount(row.receivedCents),
    pendingCents: toAmount(row.pendingCents),
  }
}

function mapPayable(row: PayableLedgerRow): PayableSide {
  return {
    itemCount: toAmount(row.itemCount),
    amountCents: toAmount(row.amountCents),
    prepayCents: toAmount(row.prepayCents),
    tailCents: toAmount(row.tailCents),
    firstPayDate: String(row.firstPayDate || ''),
    lastPayDate: String(row.lastPayDate || ''),
  }
}

export class PlatformLedgerService {
  /** 应收 / 应付 / 净额按经理 + 团队汇总，两边各保留自己的日期列 */
  async overview(query: LedgerQuery, operator: LedgerOperator): Promise<LedgerOverview> {
    assertAdmin(operator)
    const params = buildQuery(query)
    const [receivableRows, payableRows] = await Promise.all([
      listReceivableLedger(params),
      listPayableLedger(params),
    ])

    const entries = new Map<string, LedgerEntry>()
    for (const row of receivableRows) {
      const teamName = String(row.teamName || '')
      const key = entryKey(String(row.managerId || ''), teamName)
      entries.set(key, {
        key,
        managerId: String(row.managerId || ''),
        managerNameSnapshot: String(row.managerNameSnapshot || ''),
        teamName,
        receivable: mapReceivable(row),
        payable: null,
        netCents: 0,
      })
    }
    for (const row of payableRows) {
      const teamName = String(row.teamName || '')
      const managerId = String(row.managerId || '')
      const key = entryKey(managerId, teamName)
      const existing = entries.get(key)
      if (existing) {
        existing.payable = mapPayable(row)
        if (!existing.managerNameSnapshot) {
          existing.managerNameSnapshot = String(row.managerNameSnapshot || '')
        }
      } else {
        entries.set(key, {
          key,
          managerId,
          managerNameSnapshot: String(row.managerNameSnapshot || ''),
          teamName,
          receivable: null,
          payable: mapPayable(row),
          netCents: 0,
        })
      }
    }

    const list = [...entries.values()]
    for (const entry of list) {
      entry.netCents = (entry.receivable?.dueCents || 0) - (entry.payable?.amountCents || 0)
    }
    list.sort(
      (a, b) =>
        a.managerNameSnapshot.localeCompare(b.managerNameSnapshot, 'zh-CN') ||
        a.teamName.localeCompare(b.teamName, 'zh-CN')
    )

    const summary: LedgerOverview['summary'] = {
      receivable: { receiptCount: 0, dueCents: 0, receivedCents: 0, pendingCents: 0 },
      payable: { itemCount: 0, amountCents: 0, prepayCents: 0, tailCents: 0 },
      netCents: 0,
    }
    for (const entry of list) {
      if (entry.receivable) {
        summary.receivable.receiptCount += entry.receivable.receiptCount
        summary.receivable.dueCents += entry.receivable.dueCents
        summary.receivable.receivedCents += entry.receivable.receivedCents
        summary.receivable.pendingCents += entry.receivable.pendingCents
      }
      if (entry.payable) {
        summary.payable.itemCount += entry.payable.itemCount
        summary.payable.amountCents += entry.payable.amountCents
        summary.payable.prepayCents += entry.payable.prepayCents
        summary.payable.tailCents += entry.payable.tailCents
      }
    }
    summary.netCents = summary.receivable.dueCents - summary.payable.amountCents

    return { summary, entries: list }
  }

  /** 导出按来源拆分：应收、应付各一份，不混在一个文件里 */
  async exportCsv(
    query: LedgerQuery,
    source: LedgerExportSource,
    operator: LedgerOperator
  ): Promise<string> {
    assertAdmin(operator)
    const { entries } = await this.overview(query, operator)
    if (source === 'receivable') {
      const header = ['经理', '团队', '应收审核期间起', '应收审核期间止', '应收单数', '应缴(元)', '已收(元)', '待收(元)']
      const lines = entries
        .filter((entry) => entry.receivable)
        .map((entry) =>
          [
            entry.managerNameSnapshot,
            entry.teamName,
            entry.receivable!.periodStart,
            entry.receivable!.periodEnd,
            entry.receivable!.receiptCount,
            centsToYuan(entry.receivable!.dueCents),
            centsToYuan(entry.receivable!.receivedCents),
            centsToYuan(entry.receivable!.pendingCents),
          ]
            .map(escapeCsv)
            .join(',')
        )
      return `\uFEFF${header.map(escapeCsv).join(',')}\n${lines.join('\n')}\n`
    }
    const header = [
      '经理',
      '团队',
      '付款日范围起',
      '付款日范围止',
      '结算笔数',
      '预付(元)',
      '尾款(元)',
      '应付合计(元)',
    ]
    const lines = entries
      .filter((entry) => entry.payable)
      .map((entry) =>
        [
          entry.managerNameSnapshot,
          entry.teamName,
          entry.payable!.firstPayDate,
          entry.payable!.lastPayDate,
          entry.payable!.itemCount,
          centsToYuan(entry.payable!.prepayCents),
          centsToYuan(entry.payable!.tailCents),
          centsToYuan(entry.payable!.amountCents),
        ]
          .map(escapeCsv)
          .join(',')
      )
    return `\uFEFF${header.map(escapeCsv).join(',')}\n${lines.join('\n')}\n`
  }
}

export const platformLedgerService = new PlatformLedgerService()
