/**
 * 交单中心导出：必须覆盖当前筛选下的全部记录（循环分页），而不只是当前页。
 * 日期筛选只有一个维度（待收单=交单日期、已收单=收单日期），支持单日与自定义区间。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Order } from '@promo/shared/types'
import { get } from '@promo/shared/utils/request'
import { saveBlob } from '@promo/shared/utils/download'
import {
  EMPTY_SUBMISSION_DATE_RANGE,
  buildSubmissionListParams,
  buildSubmissionWorkbook,
  exportSubmissionOrders,
  fetchAllFilteredOrders,
  formatSubmissionDateRange,
} from '../exportOrders'

vi.mock('@promo/shared/utils/request', () => ({ get: vi.fn() }))
vi.mock('@promo/shared/utils/download', () => ({ saveBlob: vi.fn() }))

const mockGet = vi.mocked(get)
const mockSaveBlob = vi.mocked(saveBlob)

const makeOrder = (index: number): Order =>
  ({
    id: `o_${index}`,
    productName: '产品A',
    productPrice: 100 + index,
    status: 'pending',
    userName: '张三',
    userPhone: '13800138000',
    createdAt: '2026-12-06 10:00:00',
    submittedAt: '2026-12-06 09:00:00',
    receivedAt: '2026-12-06 11:00:00',
  }) as Order

beforeEach(() => {
  vi.clearAllMocks()
})

describe('formatSubmissionDateRange', () => {
  it('全部日期 / 单日 / 区间三种文案', () => {
    expect(formatSubmissionDateRange(EMPTY_SUBMISSION_DATE_RANGE)).toBe('全部日期')
    expect(formatSubmissionDateRange({ start: '2026-12-05', end: '2026-12-05' })).toBe('2026-12-05')
    expect(formatSubmissionDateRange({ start: '2026-12-05', end: '' })).toBe('2026-12-05')
    expect(formatSubmissionDateRange({ start: '2026-12-01', end: '2026-12-05' })).toBe(
      '2026-12-01 至 2026-12-05'
    )
  })
})

describe('buildSubmissionListParams', () => {
  it('待收单带 submitted=1/received=0，单日筛选只带交单日期、不再强制交单时间排序', () => {
    expect(
      buildSubmissionListParams('pendingReceipt', { start: '2026-12-05', end: '2026-12-05' }, 1, 100)
    ).toEqual({
      page: 1,
      pageSize: 100,
      submitted: 1,
      received: 0,
      submittedStartDate: '2026-12-05',
      submittedEndDate: '2026-12-05',
    })
  })

  it('已收单只带 received=1，全部日期时不带日期参数', () => {
    expect(buildSubmissionListParams('received', EMPTY_SUBMISSION_DATE_RANGE, 2, 100)).toEqual({
      page: 2,
      pageSize: 100,
      received: 1,
      // 导出顺序与已收单页签一致：按收单时间倒序（与按天折叠的归日口径同源）
      orderBy: 'receivedAt',
    })
  })

  it('已收单单日筛选按收单日期下发，与日历角标归日口径一致', () => {
    expect(
      buildSubmissionListParams('received', { start: '2026-12-05', end: '2026-12-05' }, 1, 10)
    ).toEqual({
      page: 1,
      pageSize: 10,
      received: 1,
      orderBy: 'receivedAt',
      receivedStartDate: '2026-12-05',
      receivedEndDate: '2026-12-05',
    })
  })

  it('已收单自定义区间按收单日期起止下发', () => {
    expect(
      buildSubmissionListParams('received', { start: '2026-12-01', end: '2026-12-05' }, 1, 10)
    ).toEqual({
      page: 1,
      pageSize: 10,
      received: 1,
      orderBy: 'receivedAt',
      receivedStartDate: '2026-12-01',
      receivedEndDate: '2026-12-05',
    })
  })

  it('筛选面板只带结算状态 / 交单状态，不再下发做单日期', () => {
    const params = buildSubmissionListParams(
      'received',
      EMPTY_SUBMISSION_DATE_RANGE,
      1,
      10,
      '',
      { status: 'settled', submitted: 'submitted' }
    )
    expect(params).toEqual(
      expect.objectContaining({ status: 'settled', submitted: 1 })
    )
    expect(params).not.toHaveProperty('createdStartDate')
    expect(params).not.toHaveProperty('createdEndDate')
  })

  it('已收单关键词去空格后带 keyword；待收单不带搜索词', () => {
    expect(
      buildSubmissionListParams('received', EMPTY_SUBMISSION_DATE_RANGE, 1, 10, ' 张三 ')
    ).toEqual(expect.objectContaining({ keyword: '张三' }))
    expect(
      buildSubmissionListParams('received', EMPTY_SUBMISSION_DATE_RANGE, 1, 10, '   ')
    ).not.toHaveProperty('keyword')
    expect(
      buildSubmissionListParams('pendingReceipt', EMPTY_SUBMISSION_DATE_RANGE, 1, 10, '张三')
    ).not.toHaveProperty('keyword')
  })
})

describe('fetchAllFilteredOrders', () => {
  it('按页循环拉取直到覆盖 total，导出范围大于当前页', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => makeOrder(i))
    const page2 = Array.from({ length: 20 }, (_, i) => makeOrder(100 + i))
    mockGet
      .mockResolvedValueOnce({ code: 0, message: 'ok', data: { list: page1, total: 120 } } as never)
      .mockResolvedValueOnce({ code: 0, message: 'ok', data: { list: page2, total: 120 } } as never)

    const orders = await fetchAllFilteredOrders('received', { start: '2026-12-05', end: '2026-12-05' })

    expect(orders).toHaveLength(120)
    expect(mockGet).toHaveBeenCalledTimes(2)
    expect(mockGet.mock.calls[1][1]).toEqual(
      expect.objectContaining({ page: 2, pageSize: 100, received: 1 })
    )
  })

  it('已收单导出把搜索词带进请求参数', async () => {
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { list: [makeOrder(1)], total: 1 },
    } as never)

    await fetchAllFilteredOrders('received', EMPTY_SUBMISSION_DATE_RANGE, '1380000')

    expect(mockGet.mock.calls[0][1]).toEqual(
      expect.objectContaining({ received: 1, keyword: '1380000' })
    )
  })

  it('跨页重复 id 只保留一条', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => makeOrder(i + 1))
    // 第 2 页重复返回 o_100，再补一条新单 o_101
    const page2 = [makeOrder(100), makeOrder(101)]
    mockGet
      .mockResolvedValueOnce({
        code: 0,
        message: 'ok',
        data: { list: page1, total: 101 },
      } as never)
      .mockResolvedValueOnce({
        code: 0,
        message: 'ok',
        data: { list: page2, total: 101 },
      } as never)

    const orders = await fetchAllFilteredOrders('received', EMPTY_SUBMISSION_DATE_RANGE)

    expect(orders).toHaveLength(101)
    expect(new Set(orders.map((order) => order.id)).size).toBe(101)
    expect(orders.map((order) => order.id)).toContain('o_101')
  })
})

describe('buildSubmissionWorkbook', () => {
  it('表头与行数据对齐，交单时间为空时标记未知', async () => {
    const order = { ...makeOrder(1), submittedAt: '' } as Order
    const workbook = await buildSubmissionWorkbook(
      'received',
      [order],
      { start: '2026-12-05', end: '2026-12-05' },
      new Date('2026-12-06T10:00:00+08:00')
    )
    const worksheet = workbook.getWorksheet('已收单')

    expect(worksheet?.getRow(1).getCell(1).value).toContain('已收单 · 2026-12-05')
    expect(worksheet?.getRow(3).getCell(10).value).toBe('交单时间')
    expect(worksheet?.getRow(4).getCell(2).value).toBe('o_1')
    expect(worksheet?.getRow(4).getCell(10).value).toBe('交单时间未知')
    expect(worksheet?.getRow(4).getCell(11).value).toBe('2026-12-06 11:00')
  })

  it('区间筛选的表头文案展示起止', async () => {
    const workbook = await buildSubmissionWorkbook(
      'received',
      [makeOrder(1)],
      { start: '2026-12-01', end: '2026-12-05' },
      new Date('2026-12-06T10:00:00+08:00')
    )
    const worksheet = workbook.getWorksheet('已收单')
    expect(worksheet?.getRow(1).getCell(1).value).toContain('2026-12-01 至 2026-12-05')
  })
})

describe('exportSubmissionOrders', () => {
  it('有数据时生成 xlsx 并触发下载，文件名带页签与日期', async () => {
    mockGet.mockResolvedValueOnce({
      code: 0,
      message: 'ok',
      data: { list: [makeOrder(1), makeOrder(2)], total: 2 },
    } as never)

    const result = await exportSubmissionOrders(
      'received',
      { start: '2026-12-05', end: '2026-12-05' },
      new Date('2026-12-06T10:00:00+08:00')
    )

    expect(result.count).toBe(2)
    expect(result.fileName).toBe('交单中心_已收单_2026-12-05_2026-12-06_100000.xlsx')
    expect(mockSaveBlob).toHaveBeenCalledTimes(1)
    const [blob, fileName] = mockSaveBlob.mock.calls[0]
    expect(blob).toBeInstanceOf(Blob)
    expect(fileName).toBe(result.fileName)
  })

  it('区间筛选的文件名带起止', async () => {
    mockGet.mockResolvedValueOnce({
      code: 0,
      message: 'ok',
      data: { list: [makeOrder(1)], total: 1 },
    } as never)

    const result = await exportSubmissionOrders(
      'received',
      { start: '2026-12-01', end: '2026-12-05' },
      new Date('2026-12-06T10:00:00+08:00')
    )

    expect(result.fileName).toBe('交单中心_已收单_2026-12-01_至_2026-12-05_2026-12-06_100000.xlsx')
  })

  it('筛选结果为空时不生成文件', async () => {
    mockGet.mockResolvedValueOnce({
      code: 0,
      message: 'ok',
      data: { list: [], total: 0 },
    } as never)

    const result = await exportSubmissionOrders('pendingReceipt', EMPTY_SUBMISSION_DATE_RANGE)

    expect(result).toEqual({ count: 0, fileName: '' })
    expect(mockSaveBlob).not.toHaveBeenCalled()
  })
})
