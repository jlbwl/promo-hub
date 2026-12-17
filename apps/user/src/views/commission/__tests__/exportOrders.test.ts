/**
 * 佣金导出：必须严格按当前检索条件取全量结果（不是当前页），
 * 且表头、金额、状态文案、时间归日与页面一致。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Order } from '@promo/shared/types'
import { get } from '@promo/shared/utils/request'
import { saveBlob } from '@promo/shared/utils/download'
import {
  buildCommissionWorkbook,
  exportCommissionOrders,
  fetchAllFilteredCommissionOrders,
} from '../exportOrders'
import { createEmptyCommissionFilters, type CommissionFilters } from '../query'

vi.mock('@promo/shared/utils/request', () => ({ get: vi.fn() }))
vi.mock('@promo/shared/utils/download', () => ({ saveBlob: vi.fn() }))

const mockGet = vi.mocked(get)
const mockSaveBlob = vi.mocked(saveBlob)

const filters = (overrides: Partial<CommissionFilters> = {}): CommissionFilters => ({
  ...createEmptyCommissionFilters(),
  ...overrides,
})

const makeOrder = (index: number, overrides: Partial<Order> = {}): Order =>
  ({
    id: `o_${index}`,
    productName: '产品A',
    optionLabel: '规格A',
    productPrice: 100 + index,
    status: 'approved',
    userName: '张三',
    userPhone: '13800138000',
    createdAt: '2026-12-06 10:00:00',
    submitted: true,
    submittedAt: '2026-12-06 09:00:00',
    received: false,
    commission: {
      prepayRatio: 30,
      prepay: { settlementId: 'cs_1', amountCents: 3000, status: 'paid' },
      tail: null,
      settled: false,
    },
    ...overrides,
  }) as unknown as Order

const pageResponse = (list: Order[], total: number) =>
  ({ code: 0, message: 'ok', data: { list, total } }) as never

beforeEach(() => {
  // reset 而非 clear：清掉上个用例遗留的 mockResolvedValueOnce 队列
  vi.resetAllMocks()
})

describe('fetchAllFilteredCommissionOrders', () => {
  it('每一次分页请求都带当前检索条件（与列表同源）', async () => {
    mockGet.mockResolvedValue(pageResponse([makeOrder(1)], 1))
    const current = filters({
      keyword: '1380000',
      status: 'settled',
      createdStartDate: '2026-12-01',
      createdEndDate: '2026-12-18',
      submitted: 'submitted',
    })

    await fetchAllFilteredCommissionOrders(current)

    expect(mockGet).toHaveBeenCalledWith('/orders', {
      page: 1,
      pageSize: 100,
      keyword: '1380000',
      status: 'settled',
      createdStartDate: '2026-12-01',
      createdEndDate: '2026-12-18',
      submitted: 1,
    })
  })

  it('按页循环拉取直到覆盖 total，导出全量而非当前页', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => makeOrder(i))
    const page2 = Array.from({ length: 20 }, (_, i) => makeOrder(100 + i))
    mockGet
      .mockResolvedValueOnce(pageResponse(page1, 120))
      .mockResolvedValueOnce(pageResponse(page2, 120))

    const orders = await fetchAllFilteredCommissionOrders(filters({ status: 'approved' }))

    expect(orders).toHaveLength(120)
    expect(mockGet).toHaveBeenCalledTimes(2)
    expect(mockGet.mock.calls[1][1]).toEqual(
      expect.objectContaining({ page: 2, pageSize: 100, status: 'approved' })
    )
  })

  it('跨页重复 id 只保留一条', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => makeOrder(i + 1))
    // 第 2 页重复返回 o_100，再补一条新单 o_101
    mockGet
      .mockResolvedValueOnce(pageResponse(page1, 101))
      .mockResolvedValueOnce(pageResponse([makeOrder(100), makeOrder(101)], 101))

    const orders = await fetchAllFilteredCommissionOrders(filters())

    expect(orders).toHaveLength(101)
    expect(new Set(orders.map((order) => order.id)).size).toBe(101)
    expect(orders.map((order) => order.id)).toContain('o_101')
  })

  it('首页 total 超上限时立即终止并提示缩小范围', async () => {
    mockGet.mockResolvedValueOnce(pageResponse([makeOrder(1)], 10001))

    await expect(fetchAllFilteredCommissionOrders(filters())).rejects.toThrow(
      '导出数据量超过 10000 条，请按做单日期缩小范围后再试'
    )
    // 不在超限后继续翻页
    expect(mockGet).toHaveBeenCalledTimes(1)
  })
})

describe('buildCommissionWorkbook', () => {
  it('表头、金额、状态文案与页面一致', async () => {
    const order = makeOrder(1, {
      status: 'pending_payment',
      submitted: false,
      received: true,
      commission: {
        prepayRatio: 30,
        prepay: { settlementId: 'cs_1', amountCents: 3000, status: 'pending' },
        tail: null,
        settled: false,
      },
    })
    const workbook = await buildCommissionWorkbook(
      filters({ status: 'pending_payment', createdStartDate: '2026-12-01' }),
      [order],
      new Date('2026-12-18T10:00:00+08:00')
    )
    const worksheet = workbook.getWorksheet('佣金信息')

    expect(worksheet?.getRow(1).getCell(1).value).toContain('结算状态：待发放')
    expect(worksheet?.getRow(1).getCell(1).value).toContain('做单日期：2026-12-01')
    expect(worksheet?.getRow(3).getCell(5).value).toBe('结算状态')
    expect(worksheet?.getRow(3).getCell(6).value).toBe('交单状态')

    // 金额为数值且保留两位小数格式，状态文案与卡片同源
    expect(worksheet?.getRow(4).getCell(10).value).toBe(101)
    expect(worksheet?.getColumn(10).numFmt).toBe('#,##0.00')
    expect(worksheet?.getRow(4).getCell(5).value).toBe('待发放')
    expect(worksheet?.getRow(4).getCell(6).value).toBe('未交单')
    expect(worksheet?.getRow(4).getCell(7).value).toBe('已收单')
    // 手机号脱敏，与页面展示一致
    expect(worksheet?.getRow(4).getCell(9).value).toBe('138****8000')
    // 预付：比例 / 金额 / 文案与卡片口径一致
    expect(worksheet?.getRow(4).getCell(11).value).toBe('30%')
    expect(worksheet?.getRow(4).getCell(12).value).toBe(30)
    expect(worksheet?.getRow(4).getCell(13).value).toBe('预付待打款')
  })

  it('时间按北京时间输出（带时区的时间戳不会串日）', async () => {
    const order = makeOrder(1, {
      // UTC 22:30 = 北京时间次日 06:30
      createdAt: '2026-12-06T22:30:00Z',
      submittedAt: '2026-12-06T22:30:00Z',
    })
    const workbook = await buildCommissionWorkbook(filters(), [order])
    const worksheet = workbook.getWorksheet('佣金信息')

    expect(worksheet?.getRow(4).getCell(14).value).toBe('2026-12-07 06:30')
    expect(worksheet?.getRow(4).getCell(15).value).toBe('2026-12-07 06:30')
  })

  it('未交单时交单时间标记未知，空备注/驳回原因保持空串', async () => {
    const order = makeOrder(1, { submitted: false, submittedAt: '', remark: '', rejectReason: '' })
    const workbook = await buildCommissionWorkbook(filters(), [order])
    const worksheet = workbook.getWorksheet('佣金信息')

    expect(worksheet?.getRow(4).getCell(15).value).toBe('交单时间未知')
    expect(worksheet?.getRow(4).getCell(16).value).toBe('')
    expect(worksheet?.getRow(4).getCell(17).value).toBe('')
  })
})

describe('exportCommissionOrders', () => {
  it('有数据时生成 xlsx 并触发下载，文件名带筛选范围', async () => {
    mockGet.mockResolvedValueOnce(pageResponse([makeOrder(1), makeOrder(2)], 2))

    const result = await exportCommissionOrders(
      filters({ status: 'settled', createdStartDate: '2026-12-01', createdEndDate: '2026-12-18' }),
      new Date('2026-12-18T10:00:00+08:00')
    )

    expect(result.count).toBe(2)
    expect(result.fileName).toBe(
      '佣金信息_已发放_2026-12-01_至_2026-12-18_全部交单状态_2026-12-18_100000.xlsx'
    )
    expect(mockSaveBlob).toHaveBeenCalledTimes(1)
    const [blob, fileName] = mockSaveBlob.mock.calls[0]
    expect(blob).toBeInstanceOf(Blob)
    expect(fileName).toBe(result.fileName)
  })

  it('无结果时不生成文件，由页面提示', async () => {
    mockGet.mockResolvedValueOnce(pageResponse([], 0))

    const result = await exportCommissionOrders(filters({ keyword: '不存在' }))

    expect(result).toEqual({ count: 0, fileName: '' })
    expect(mockSaveBlob).not.toHaveBeenCalled()
  })
})
