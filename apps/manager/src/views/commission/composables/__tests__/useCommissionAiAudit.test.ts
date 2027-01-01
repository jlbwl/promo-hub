/**
 * AI 一键审单：勾选规则单测
 *
 * 关键约束：只有「唯一命中」默认勾选；多条命中/字段冲突/低置信必须人工勾选；
 * 未命中/已审核/重复数据不可勾选（服务端同样会拒绝）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { post } from '@promo/shared/utils/request'
import { useCommissionAiAudit, type AiAuditAnalyzeResult, type AiAuditRow } from '../useCommissionAiAudit'

vi.mock('@promo/shared/utils/request', () => ({
  post: vi.fn(),
}))

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

function rowOf(overrides: Partial<AiAuditRow>): AiAuditRow {
  return {
    rowKey: '0-0',
    imageIndex: 0,
    rowIndex: 0,
    seqNo: '1',
    brokerName: '国投证券股份有限公司',
    brokerKey: '国投证券',
    branchName: '',
    customerName: '鲁*锋',
    bankCardNo: '62170012900****3664',
    marginAccount: '88881050****4904',
    openDate: '20261127',
    salespersonCode: '78578519',
    amount: null,
    lowConfidenceFields: [],
    warnings: [],
    rawText: '',
    status: 'matched',
    orderId: 'o_1',
    matchedFields: ['券商名称', '客户名称'],
    reason: '唯一命中',
    candidates: [
      {
        orderId: 'o_1',
        productName: '建行三方-数据z',
        optionLabel: '国投证券',
        userName: '鲁权锋',
        fundAccount: '',
        amount: 8,
        status: 'pending',
        createdAt: '2026-11-27 12:00:00',
      },
    ],
    fallback: false,
    ...overrides,
  }
}

function previewOf(rows: AiAuditRow[]): AiAuditAnalyzeResult {
  return {
    batchToken: 'batch-1',
    expiresAt: Date.now() + 1000,
    summary: {
      total: rows.length,
      matched: rows.filter((row) => row.status === 'matched').length,
      suggested: 0,
      ambiguous: 0,
      conflict: 0,
      notFound: 0,
      alreadyReviewed: 0,
      duplicate: 0,
      reject: rows.filter((row) => row.status === 'reject').length,
    },
    rows,
    images: [],
    headerImageIndex: 0,
    warnings: [],
    poolTruncated: false,
    pool: { limit: 2000, total: rows.length, poolTruncated: false, supplemented: 0, supplementTruncated: false },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useCommissionAiAudit 勾选规则', () => {
  it('只默认勾选唯一命中，其余行必须人工勾选', async () => {
    const rows = [
      rowOf({ rowKey: '0-0' }),
      rowOf({ rowKey: '0-1', status: 'ambiguous', orderId: null, candidates: [rowOf({}).candidates[0]!] }),
      rowOf({ rowKey: '0-2', status: 'not_found', orderId: null, candidates: [] }),
      rowOf({ rowKey: '0-3', status: 'already_reviewed', orderId: null }),
    ]
    vi.mocked(post).mockResolvedValue({ data: previewOf(rows) } as never)

    const api = useCommissionAiAudit()
    api.addFiles([new File(['x'], 'a.png', { type: 'image/png' })])
    await api.analyze()

    expect(api.selected.value['0-0']).toBe(true)
    expect(api.selected.value['0-1']).toBe(false)
    expect(api.selected.value['0-3']).toBe(false)
    expect(api.canSelect(rows[2])).toBe(false)
    expect(api.selectedPayload.value).toEqual([{ rowKey: '0-0', orderId: 'o_1' }])
  })

  it('多条命中时人工指定订单后才会进入审核清单', async () => {
    const row = rowOf({ rowKey: '0-0', status: 'ambiguous', orderId: null })
    row.candidates = [
      rowOf({}).candidates[0]!,
      { ...rowOf({}).candidates[0]!, orderId: 'o_2', userName: '吴春晓' },
    ]
    vi.mocked(post).mockResolvedValue({ data: previewOf([row]) } as never)

    const api = useCommissionAiAudit()
    api.addFiles([new File(['x'], 'a.png', { type: 'image/png' })])
    await api.analyze()
    expect(api.selectedPayload.value).toEqual([])

    api.pickOrder(row, 'o_2')
    expect(api.selectedPayload.value).toEqual([{ rowKey: '0-0', orderId: 'o_2' }])
  })

  it('提交只带勾选行，成功后清空预览并通知刷新', async () => {
    vi.mocked(post)
      .mockResolvedValueOnce({ data: previewOf([rowOf({})]) } as never)
      .mockResolvedValueOnce({ data: { results: [], summary: { success: 1, failed: 0 } } } as never)

    const api = useCommissionAiAudit()
    api.addFiles([new File(['x'], 'a.png', { type: 'image/png' })])
    await api.analyze()
    const result = await api.commit()

    expect(post).toHaveBeenLastCalledWith(
      '/commission-audit/commit',
      { batchToken: 'batch-1', rows: [{ rowKey: '0-0', orderId: 'o_1' }] },
      expect.objectContaining({ timeout: expect.any(Number) })
    )
    expect(result?.summary.success).toBe(1)
    expect(api.preview.value).toBeNull()
  })

  it('「待驳回」行默认可勾选，并随命中行一起提交', async () => {
    const api = useCommissionAiAudit()
    const rejectRow = rowOf({ rowKey: '0-1', status: 'reject', orderId: 'o_reject', rejectReason: '无数据' })
    vi.mocked(post).mockResolvedValueOnce({ data: previewOf([rowOf({ rowKey: '0-0' }), rejectRow]) } as never)

    api.files.value = [new File(['x'], 'a.png', { type: 'image/png' })]
    await api.analyze()

    expect(api.canSelect(rejectRow)).toBe(true)
    expect(api.selected.value['0-1']).toBe(true)
    expect(api.selectedPayload.value).toEqual([
      { rowKey: '0-0', orderId: 'o_1' },
      { rowKey: '0-1', orderId: 'o_reject' },
    ])
  })

  it('同一张图重复选择不会重复入列，超过 5 张时截断', () => {
    const api = useCommissionAiAudit()
    const file = new File(['x'], 'a.png', { type: 'image/png' })
    api.addFiles([file])
    api.addFiles([file])
    expect(api.files.value).toHaveLength(1)

    for (let index = 0; index < 8; index += 1) {
      api.addFiles([new File(['x'], `b${index}.png`, { type: 'image/png' })])
    }
    expect(api.files.value).toHaveLength(5)
  })

  it('粘贴导入走 /commission-audit/import，预览与勾选规则和截图一致', async () => {
    vi.mocked(post).mockResolvedValueOnce({
      data: previewOf([rowOf({ source: 'paste' }), rowOf({ rowKey: '0-1', status: 'ambiguous', orderId: null })]),
    } as never)

    const api = useCommissionAiAudit()
    api.importText.value = '证券名称\t姓名\t号码\n中泰\t柯紫钰\t135-7621'
    await api.runImport()

    expect(post).toHaveBeenCalledWith(
      '/commission-audit/import',
      { text: api.importText.value },
      expect.objectContaining({ timeout: expect.any(Number) })
    )
    expect(api.preview.value?.rows).toHaveLength(2)
    // 只有唯一命中默认勾选
    expect(api.selected.value).toEqual({ '0-0': true, '0-1': false })
    expect(api.preview.value?.rows[0].source).toBe('paste')
  })

  it('导入内容为空时不发请求', async () => {
    vi.mocked(post).mockClear()
    const api = useCommissionAiAudit()
    await api.runImport()
    expect(post).not.toHaveBeenCalled()
  })
})
