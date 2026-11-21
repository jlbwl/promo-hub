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

const multiManagerResult: DailyOrderResult = {
  date: '2026-11-17',
  timeField: 'createdAt',
  timeFieldLabel: '做单时间',
  groups: [
    {
      managerId: 'm_1',
      managerName: '经理甲',
      managerTeamName: '甲渠道',
      orderCount: 1,
      amount: 100,
      receivedCount: 1,
      prepayAmountCents: 3000,
      teams: [
        {
          teamName: '团队A',
          orderCount: 1,
          amount: 100,
          receivedCount: 1,
          prepayAmountCents: 3000,
          orders: [makeOrder({ id: 'a_1', received: true })],
        },
      ],
    },
    {
      managerId: 'm_2',
      managerName: '经理乙',
      managerTeamName: '乙渠道',
      orderCount: 1,
      amount: 50,
      receivedCount: 0,
      prepayAmountCents: 1500,
      teams: [
        {
          teamName: '团队A',
          orderCount: 1,
          amount: 50,
          receivedCount: 0,
          prepayAmountCents: 1500,
          orders: [makeOrder({ id: 'b_1', productName: '产品B', managerId: 'm_2' })],
        },
      ],
    },
  ],
  total: { orderCount: 2, amount: 150, receivedCount: 1, prepayAmountCents: 4500 },
}

const readRows = async (
  workbook: Awaited<ReturnType<typeof buildDailyOrdersWorkbook>>
): Promise<string[]> => {
  const worksheet = workbook.getWorksheet('每日收单')
  const rows: string[] = []
  worksheet?.eachRow((row) => {
    const values = (row.values as unknown[]) || []
    rows.push(values.map((value) => (value == null ? '' : String(value))).join('|'))
  })
  return rows
}

const readSheetText = async (): Promise<string[]> => readRows(await buildDailyOrdersWorkbook(result))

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

  it('预付模式：先团队后渠道，同名团队跨渠道合并并汇总应发预付款', async () => {
    const workbook = await buildDailyOrdersWorkbook(multiManagerResult, { mode: 'prepay' })
    const rows = await readRows(workbook)
    const text = rows.join('\n')

    expect(text).toContain('每日收单 2026-11-17 · 预付模式')
    expect(text).toContain('分组层级：团队 → 渠道经理')
    expect(text).toContain('团队小计（2 单）')
    expect(text).toContain('渠道小计（1 单）')
    // 团队合计：应发预付款 30 + 15 = 45 元，写在小计行最后一列
    const teamSubtotal = rows.find((row) => row.includes('团队小计（2 单）'))
    const teamSubtotalCells = teamSubtotal?.split('|') || []
    expect(teamSubtotalCells[teamSubtotalCells.length - 1]).toBe('45.00')

    // 团队A 下先出现经理甲、再出现经理乙
    expect(text.indexOf('经理甲')).toBeLessThan(text.indexOf('经理乙'))
  })

  it('导出跟随团队筛选：只保留匹配明细，表头注明筛选条件，小计仍按全部订单统计', async () => {
    const workbook = await buildDailyOrdersWorkbook(result, {
      mode: 'submit',
      filters: { 'submit:m_1::团队A': 'received' },
      filterLabel: '团队A：只看已收单',
      exportedAt: new Date('2026-11-17T10:30:00+08:00'),
    })
    const rows = await readRows(workbook)
    const text = rows.join('\n')

    expect(text).toContain('筛选：团队A：只看已收单')
    expect(text).toContain('小计按全部订单统计，不受筛选影响')
    expect(text).toContain('张三')
    expect(text).not.toContain('李四')
    expect(text).toContain('团队小计（2 单）（按全部订单统计）')
    // 小计金额仍取接口聚合值，不随行筛选变化
    const subtotalAmounts = rows
      .filter((row) => row.includes('小计（') || row.includes('总计（'))
      .map((row) => row.split('|')[9])
    expect(subtotalAmounts).toEqual(['150', '150', '150'])
  })

  it('预付模式下未收单筛选只保留对应渠道，空渠道分段不导出', async () => {
    const workbook = await buildDailyOrdersWorkbook(multiManagerResult, {
      mode: 'prepay',
      filters: { 'prepay:团队A': 'unreceived' },
      filterLabel: '团队A：只看未收单',
    })
    const rows = await readRows(workbook)
    const text = rows.join('\n')

    expect(text).toContain('筛选：团队A：只看未收单')
    expect(text).not.toContain('经理甲')
    expect(text).toContain('经理乙')
    expect(text).toContain('团队小计（2 单）（按全部订单统计）')
  })

  it('下载文件名带查询日期与排序视角；仅已收单时补充口径', async () => {
    vi.mocked(downloadWorkbook).mockResolvedValue(undefined)

    await downloadDailyOrdersExcel(result)
    expect(downloadWorkbook).toHaveBeenCalledTimes(1)
    expect(vi.mocked(downloadWorkbook).mock.calls[0][1]).toBe(
      '每日收单_2026-11-17_交单模式.xlsx'
    )

    await downloadDailyOrdersExcel(result, { mode: 'prepay' })
    expect(vi.mocked(downloadWorkbook).mock.calls[1][1]).toBe(
      '每日收单_2026-11-17_预付模式.xlsx'
    )

    await downloadDailyOrdersExcel(result, { scope: 'received' })
    expect(vi.mocked(downloadWorkbook).mock.calls[2][1]).toBe(
      '每日收单_2026-11-17_交单模式_仅已收单.xlsx'
    )
  })
})
