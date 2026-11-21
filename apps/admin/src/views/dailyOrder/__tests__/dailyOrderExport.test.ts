import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Order } from '@promo/shared/types'

vi.mock('../../customer/utils', () => ({
  downloadWorkbook: vi.fn(),
}))

import { downloadWorkbook } from '../../customer/utils'
import { buildDailyOrdersWorkbook, downloadDailyOrdersExcel } from '../utils'
import type { DailyOrderResult } from '../types'

const makeOrder = (overrides: Partial<Order> = {}): Order =>
  ({
    id: 'o_1',
    productId: 'p_1',
    userId: 'u_1',
    managerId: 'm_1',
    productName: '产品A',
    productPrice: 100,
    status: 'approved',
    createdAt: '2026-11-17T01:00:00.000Z',
    userName: '张三',
    userPhone: '13800138000',
    ...overrides,
  }) as Order

const result: DailyOrderResult = {
  date: '2026-11-17',
  timeField: 'createdAt',
  timeFieldLabel: '做单时间',
  groups: [
    {
      managerId: 'm_1',
      managerName: '经理甲',
      managerTeamName: '甲渠道',
      orderCount: 2,
      amount: 150,
      receivedCount: 1,
      prepayAmountCents: 3000,
      teams: [
        {
          teamName: '团队A',
          orderCount: 2,
          amount: 150,
          receivedCount: 1,
          prepayAmountCents: 3000,
          orders: [
            makeOrder({ received: true, receivedByName: '管理员甲' }),
            makeOrder({
              id: 'o_2',
              productName: '产品B',
              productPrice: 50,
              status: 'rejected',
              userName: '李四',
              userPhone: '13900139000',
              createdAt: '2026-11-17T02:00:00.000Z',
            }),
          ],
        },
      ],
    },
  ],
  total: { orderCount: 2, amount: 150, receivedCount: 1, prepayAmountCents: 3000 },
}

const readSheetText = async (): Promise<string[]> => {
  const workbook = await buildDailyOrdersWorkbook(result)
  const worksheet = workbook.getWorksheet('每日收单')
  const rows: string[] = []
  worksheet?.eachRow((row) => {
    const values = (row.values as unknown[]) || []
    rows.push(values.map((value) => (value == null ? '' : String(value))).join('|'))
  })
  return rows
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('每日收单导出', () => {
  it('导出行与当前分组结果一致，包含团队小计、经理小计与当日总计', async () => {
    const rows = await readSheetText()
    const text = rows.join('\n')

    expect(text).toContain('每日收单 2026-11-17')
    expect(text).toContain('统计口径：做单时间（createdAt')
    expect(text).toContain('张三')
    expect(text).toContain('李四')
    expect(text).toContain('团队小计（2 单）')
    expect(text).toContain('渠道经理小计（2 单）')
    expect(text).toContain('当日总计（2 单）')

    // 金额只写入小计行：团队、经理、当日均为 150（驳回单按 0，与查询结果一致）
    const subtotalAmounts = rows
      .filter((row) => row.includes('小计') || row.includes('总计'))
      .map((row) => row.split('|')[9])
    expect(subtotalAmounts).toEqual(['150', '150', '150'])
  })

  it('仅已收单：只导出已标记明细，小计与总计按筛选后数据重算', async () => {
    const workbook = await buildDailyOrdersWorkbook(result, {
      scope: 'received',
      exportedAt: new Date('2026-11-17T10:30:00+08:00'),
    })
    const worksheet = workbook.getWorksheet('每日收单')
    const rows: string[] = []
    worksheet?.eachRow((row) => {
      const values = (row.values as unknown[]) || []
      rows.push(values.map((value) => (value == null ? '' : String(value))).join('|'))
    })
    const text = rows.join('\n')

    expect(text).toContain('导出范围：仅已收单')
    expect(text).toContain('导出时间：2026-11-17 10:30')
    expect(text).toContain('张三')
    // 未标记的驳回单不进入导出
    expect(text).not.toContain('李四')
    expect(text).toContain('团队小计（1 单）')
    expect(text).toContain('渠道经理小计（1 单）')
    expect(text).toContain('当日总计（1 单）')

    const subtotalAmounts = rows
      .filter((row) => row.includes('小计') || row.includes('总计'))
      .map((row) => row.split('|')[9])
    expect(subtotalAmounts).toEqual(['100', '100', '100'])
  })

  it('仅已收单且无标记数据时导出空明细与 0 总计', async () => {
    const noReceived: DailyOrderResult = {
      ...result,
      groups: result.groups.map((group) => ({
        ...group,
        receivedCount: 0,
        teams: group.teams.map((team) => ({
          ...team,
          receivedCount: 0,
          orders: team.orders.map((order) => ({ ...order, received: false })),
        })),
      })),
      total: { ...result.total, receivedCount: 0 },
    }

    const workbook = await buildDailyOrdersWorkbook(noReceived, { scope: 'received' })
    const worksheet = workbook.getWorksheet('每日收单')
    const rows: string[] = []
    worksheet?.eachRow((row) => {
      const values = (row.values as unknown[]) || []
      rows.push(values.map((value) => (value == null ? '' : String(value))).join('|'))
    })
    const text = rows.join('\n')

    expect(text).toContain('导出范围：仅已收单')
    expect(text).toContain('当日总计（0 单）')
    expect(text).not.toContain('张三')
    expect(text).not.toContain('团队小计')
  })

  it('下载文件名带查询日期；仅已收单时文件名标注筛选口径', async () => {
    vi.mocked(downloadWorkbook).mockResolvedValue(undefined)

    await downloadDailyOrdersExcel(result)
    expect(downloadWorkbook).toHaveBeenCalledTimes(1)
    expect(vi.mocked(downloadWorkbook).mock.calls[0][1]).toBe('每日收单_2026-11-17.xlsx')

    await downloadDailyOrdersExcel(result, { scope: 'received' })
    expect(vi.mocked(downloadWorkbook).mock.calls[1][1]).toBe('每日收单_2026-11-17_仅已收单.xlsx')
  })
})
