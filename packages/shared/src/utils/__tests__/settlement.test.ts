import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../request', () => ({
  getBlob: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}))

vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}))

import { ElMessage } from 'element-plus'
import { getBlob, post, put } from '../request'
import {
  downloadVoucher,
  registerFunding,
  resolveSettlementError,
  showSettlementError,
  uploadVoucher,
} from '../settlement'

describe('settlement shared utils', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('downloadVoucher 走鉴权 blob 接口', async () => {
    const blob = new Blob(['x'])
    vi.mocked(getBlob).mockResolvedValue(blob)

    await expect(downloadVoucher('v1')).resolves.toBe(blob)
    expect(getBlob).toHaveBeenCalledWith('/settlement/vouchers/v1/download')
  })

  it('uploadVoucher 按 scope/itemId 组装表单', async () => {
    vi.mocked(post).mockResolvedValue({
      data: { id: 'v2', fileName: 'a.png' },
    } as never)
    const file = new File(['x'], 'a.png', { type: 'image/png' })

    const voucher = await uploadVoucher('b1', file, 'item_payout', 'i1')

    expect(voucher.id).toBe('v2')
    const [url, form] = vi.mocked(post).mock.calls[0]
    expect(url).toBe('/settlement/batches/b1/vouchers')
    expect((form as FormData).get('scope')).toBe('item_payout')
    expect((form as FormData).get('itemId')).toBe('i1')
  })

  it('uploadVoucher 无 itemId 时不写空参数', async () => {
    vi.mocked(post).mockResolvedValue({ data: { id: 'v3', fileName: 'b.png' } } as never)
    const file = new File(['x'], 'b.png', { type: 'image/png' })

    await uploadVoucher('b1', file, 'batch_funding')

    const [, form] = vi.mocked(post).mock.calls[0]
    expect((form as FormData).has('itemId')).toBe(false)
  })

  it('registerFunding 调用批次付款登记接口', async () => {
    vi.mocked(put).mockResolvedValue({ data: { batch: { id: 'b1' } } } as never)

    await registerFunding('b1', { amountCents: 100, fundingAccount: '招行' })

    expect(put).toHaveBeenCalledWith('/settlement/batches/b1/funding', {
      amountCents: 100,
      fundingAccount: '招行',
    })
  })

  it('resolveSettlementError 优先用 reason 映射文案，其次用动作级文案', () => {
    expect(
      resolveSettlementError({ data: { reason: 'OVERPAY' } }, '兜底')
    ).toContain('打款金额超过该笔剩余应付金额')
    expect(
      resolveSettlementError(
        { data: { reason: 'TEAM_SETTLEMENT_PAID' } },
        '兜底',
        'voucher'
      )
    ).toBe('已打款的结算单不能继续上传凭证')
  })

  it('resolveSettlementError 无 reason 时回退错误信息与兜底文案', () => {
    expect(resolveSettlementError(new Error('网络异常'), '兜底')).toBe('网络异常')
    expect(resolveSettlementError({}, '兜底')).toBe('兜底')
  })

  it('showSettlementError 弹出统一错误提示并返回文案', () => {
    const message = showSettlementError({ data: { reason: 'OVERPAY' } }, '兜底')

    expect(ElMessage.error).toHaveBeenCalledWith(message)
    expect(message).toContain('打款金额超过该笔剩余应付金额')
  })
})
