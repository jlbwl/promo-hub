import { describe, it, expect } from 'vitest'
import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  MAX_UPLOAD_SIZE,
  ACCEPTED_IMAGE_TYPES,
  VOUCHER_UPLOAD,
  PAYMENT_IMAGE_UPLOAD,
  PHONE_PATTERN,
  MERGED_ORDER_TAG_TEXT,
  MERGED_ORDER_ONLY_MASTER_TEXT,
  isMergedOrder,
  formatMergedOrderRoleLabel,
  formatMergedOrderSourceLabel,
  formatMergedOrderSummary,
  formatMergedOrderTag,
  SETTLEMENT_ERROR_MESSAGES,
  resolveSettlementErrorMessage,
  type SettlementErrorAction,
} from '../constants'

describe('constants', () => {
  describe('pagination constants', () => {
    it('should have correct default page size', () => {
      expect(DEFAULT_PAGE_SIZE).toBe(10)
    })

    it('should have valid page size options', () => {
      expect(PAGE_SIZE_OPTIONS).toEqual([10, 20, 50, 100])
      expect(PAGE_SIZE_OPTIONS).toContain(DEFAULT_PAGE_SIZE)
      expect(PAGE_SIZE_OPTIONS.length).toBe(4)
    })

    it('should have page size options in ascending order', () => {
      const sorted = [...PAGE_SIZE_OPTIONS].sort((a, b) => a - b)
      expect(PAGE_SIZE_OPTIONS).toEqual(sorted)
    })
  })

  describe('upload constants', () => {
    it('should have correct max upload size', () => {
      expect(MAX_UPLOAD_SIZE).toBe(5)
      expect(typeof MAX_UPLOAD_SIZE).toBe('number')
      expect(MAX_UPLOAD_SIZE).toBeGreaterThan(0)
    })

    it('should have valid accepted image types', () => {
      expect(ACCEPTED_IMAGE_TYPES).toContain('image/jpeg')
      expect(ACCEPTED_IMAGE_TYPES).toContain('image/png')
      expect(ACCEPTED_IMAGE_TYPES).toContain('image/webp')
      expect(ACCEPTED_IMAGE_TYPES).toContain('image/gif')
    })

    it('should only contain valid MIME types', () => {
      ACCEPTED_IMAGE_TYPES.forEach((type) => {
        expect(type).toMatch(/^image\/\w+$/)
      })
    })

    it('should not contain duplicate MIME types', () => {
      const uniqueTypes = new Set(ACCEPTED_IMAGE_TYPES)
      expect(uniqueTypes.size).toBe(ACCEPTED_IMAGE_TYPES.length)
    })

    it('结算凭证上传限制与后端 10MB 口径一致，支持 PDF', () => {
      expect(VOUCHER_UPLOAD.maxSize).toBe(10 * 1024 * 1024)
      expect(VOUCHER_UPLOAD.accept).toBe('image/jpeg,image/png,image/webp,application/pdf')
      expect(VOUCHER_UPLOAD.mimeTypes).toContain('application/pdf')
      expect(VOUCHER_UPLOAD.accept.split(',')).toEqual([...VOUCHER_UPLOAD.mimeTypes])
    })

    it('收款码上传限制与后端 5MB 口径一致，仅图片', () => {
      expect(PAYMENT_IMAGE_UPLOAD.maxSize).toBe(5 * 1024 * 1024)
      expect(PAYMENT_IMAGE_UPLOAD.accept).toBe('image/png,image/jpeg,image/webp')
      expect(PAYMENT_IMAGE_UPLOAD.mimeTypes).not.toContain('application/pdf')
      expect(PAYMENT_IMAGE_UPLOAD.accept.split(',')).toEqual([...PAYMENT_IMAGE_UPLOAD.mimeTypes])
    })

    it('手机号正则与现有三端口径一致', () => {
      expect(PHONE_PATTERN.source).toBe('^1[3-9]\\d{9}$')
      expect(PHONE_PATTERN.test('13800138000')).toBe(true)
      expect(PHONE_PATTERN.test('12800138000')).toBe(false)
      expect(PHONE_PATTERN.test('1380013800')).toBe(false)
    })
  })

  describe('merge dedupe constants', () => {
    it('三端统一文案为「已合并去重」', () => {
      expect(MERGED_ORDER_TAG_TEXT).toBe('已合并去重')
    })

    it('mergedCount > 0 才视为合并过的主记录', () => {
      expect(isMergedOrder({ mergedCount: 2 })).toBe(true)
      expect(isMergedOrder({ mergedCount: 1 })).toBe(true)
      expect(isMergedOrder({ mergedCount: 0 })).toBe(false)
      expect(isMergedOrder({})).toBe(false)
      expect(isMergedOrder(null)).toBe(false)
    })

    it('有合并条数时文案追加「 · N 条」', () => {
      expect(formatMergedOrderTag(2)).toBe('已合并去重 · 2 条')
      expect(formatMergedOrderTag(1)).toBe('已合并去重 · 1 条')
      expect(formatMergedOrderTag(0)).toBe('已合并去重')
    })

    it('合并明细来源文案三端统一，未知值回退用户端下单', () => {
      expect(formatMergedOrderSourceLabel('user')).toBe('用户端下单')
      expect(formatMergedOrderSourceLabel('manager')).toBe('经理端代下单')
      expect(formatMergedOrderSourceLabel(undefined)).toBe('用户端下单')
      expect(formatMergedOrderSourceLabel('unknown')).toBe('用户端下单')
    })

    it('合并底账角色文案：主记录保留、其余已合并', () => {
      expect(formatMergedOrderRoleLabel('master')).toBe('保留')
      expect(formatMergedOrderRoleLabel('merged')).toBe('已合并')
      expect(formatMergedOrderRoleLabel(undefined)).toBe('已合并')
    })

    it('汇总文案明确写出原始提交条数与合并结果，不出现「共合并 1 条」', () => {
      expect(formatMergedOrderSummary(2, 1)).toBe('原始提交 2 条 → 合并为 1 条（保留 1 条，已合并 1 条）')
      expect(formatMergedOrderSummary(3, 2)).toBe('原始提交 3 条 → 合并为 1 条（保留 1 条，已合并 2 条）')
      expect(formatMergedOrderSummary(4, 3)).toBe('原始提交 4 条 → 合并为 1 条（保留 1 条，已合并 3 条）')
      expect(formatMergedOrderSummary(2, 1)).not.toContain('共合并')
    })

    it('仅主记录（无重复合并）时给出明确文案', () => {
      expect(formatMergedOrderSummary(1, 0)).toBe(MERGED_ORDER_ONLY_MASTER_TEXT)
      expect(formatMergedOrderSummary(0, 0)).toBe(MERGED_ORDER_ONLY_MASTER_TEXT)
    })
  })

  describe('settlement error messages', () => {
    it('批次创建重试耗尽时给出与后端 409 一致的运营可读文案', () => {
      expect(SETTLEMENT_ERROR_MESSAGES.BATCH_RETRY_EXHAUSTED).toBe('批次创建繁忙，请稍后重试')
    })

    it('结算域其余后端错误码均按后端 message 覆盖', () => {
      const expected: Record<string, string> = {
        INVALID_ORDER_PRICE: '存在价格非法的订单，无法生成结算金额',
        BATCH_NOT_COMPLETED: '仅复核通过的批次可查看团队尾款预览',
        TEAM_NOT_FOUND_IN_PREVIEW: '该团队在当前批次中已无成员，无法重算',
        TEAM_SETTLEMENT_NOT_DRAFT: '仅 draft 状态的团队尾款结算单可重算',
        TEAM_SETTLEMENT_PAID: '该结算单已打款，不能再次确认',
        TEAM_SETTLEMENT_DEDUCTION_CONFLICT: '驳回扣减对应的应退任务已被其他结算单结案',
        TEAM_SETTLEMENT_ORDER_CONFLICT: '订单已在其他已确认/已打款的团队结算单中',
        TEAM_SETTLEMENT_CONFIRM_FAILED: '确认团队尾款结算单失败，请稍后重试',
        TEAM_SETTLEMENT_NOT_CONFIRMED: '请先确认快照后再打款',
        TEAM_SETTLEMENT_NO_PAYMENT: '净额为 0，确认后已直接结案，无需打款',
        TEAM_SETTLEMENT_CARRYOVER: '净额为负的结算单走挂账，不允许打款',
        TEAM_SETTLEMENT_AMOUNT_MISMATCH: '打款金额必须等于快照净额，不支持部分打款',
        TEAM_SETTLEMENT_SNAPSHOT_INVALID: '快照明细与当前佣金数据不一致，请人工核对',
        TEAM_SETTLEMENT_TAIL_PAID: '逐单尾款已打款但快照未扣减，请先核对后重新生成',
        TEAM_SETTLEMENT_TAIL_STATE: '尾款流水状态不支持团队打款',
        TEAM_SETTLEMENT_ORDER_NOT_PAYABLE: '订单已删除或不存在，无法打款',
        TEAM_SETTLEMENT_PAY_FAILED: '团队尾款打款登记失败，请稍后重试',
        TEAM_SETTLEMENT_NOT_REOPENABLE: '仅已确认或无需打款的结算单可退回 draft',
        TEAM_SETTLEMENT_ALREADY_CARRIED_IN:
          '该单的挂账已被下一期结算单抵扣，不能退回 draft；请先处理下一期结算单',
        TEAM_SETTLEMENT_REOPEN_FAILED: '退回 draft 失败，请稍后重试',
        TEAM_SETTLEMENT_NOT_ADJUSTABLE: '已打款或已结案的结算单不允许调整',
        TEAM_SETTLEMENT_ADJUST_FAILED: '调整失败，请稍后重试',
        TEAM_SNAPSHOT_STALE: '快照与当前数据不一致，请先重算后再确认',
        RECEIPT_NO_CONFLICT: '收款单号生成冲突，请重试',
        RECEIPT_EXISTS: '该经理周期已存在应收单',
        RECEIPT_NOT_UNREGISTERED: '仅「应缴未登记」的应收单可以调整金额',
        INVALID_RECEIPT_STATUS: '应收单状态已变化，请刷新后重试',
        RECEIPT_ALREADY_CONFIRMED: '该应收单已确认到账，不能重复登记',
      }
      for (const [code, message] of Object.entries(expected)) {
        expect(SETTLEMENT_ERROR_MESSAGES[code]).toBe(message)
      }
    })

    it('同码多文案按动作返回后端原文', () => {
      const cases: Array<[string, SettlementErrorAction, string]> = [
        ['TEAM_NOT_FOUND_IN_PREVIEW', 'recompute', '该团队在当前批次中已无成员，无法重算'],
        ['TEAM_NOT_FOUND_IN_PREVIEW', 'confirm', '该团队在当前批次中已无成员，无法确认'],
        ['TEAM_SETTLEMENT_NOT_DRAFT', 'recompute', '仅 draft 状态的团队尾款结算单可重算'],
        ['TEAM_SETTLEMENT_NOT_DRAFT', 'confirm', '仅 draft 状态的团队尾款结算单可确认'],
        ['TEAM_SETTLEMENT_PAID', 'confirm', '该结算单已打款，不能再次确认'],
        ['TEAM_SETTLEMENT_PAID', 'voucher', '已打款的结算单不能继续上传凭证'],
        ['TEAM_SETTLEMENT_NO_PAYMENT', 'pay', '净额为 0，确认后已直接结案，无需打款'],
        ['TEAM_SETTLEMENT_NO_PAYMENT', 'voucher', '净额为 0 的结算单无需打款凭证'],
        ['RECEIPT_NOT_UNREGISTERED', 'adjust', '仅「应缴未登记」的应收单可以调整金额'],
        ['RECEIPT_NOT_UNREGISTERED', 'recompute', '仅「应缴未登记」的应收单可以重算金额'],
        ['INVALID_RECEIPT_STATUS', 'register', '该应收单已登记付款，等待平台确认'],
        ['INVALID_RECEIPT_STATUS', 'review', '仅「已登记待确认」的应收单可以复核'],
        ['INVALID_RECEIPT_STATUS', 'voucher', '该应收单已确认到账，不能再上传凭证'],
      ]
      for (const [code, action, message] of cases) {
        expect(resolveSettlementErrorMessage(code, action)).toBe(message)
      }
    })

    it('动作未命中时回退单值文案，未知码返回 undefined', () => {
      expect(resolveSettlementErrorMessage('TEAM_SETTLEMENT_PAID', 'recompute')).toBe(
        SETTLEMENT_ERROR_MESSAGES.TEAM_SETTLEMENT_PAID
      )
      expect(resolveSettlementErrorMessage('INVALID_RECEIPT_STATUS')).toBe(
        '应收单状态已变化，请刷新后重试'
      )
      expect(resolveSettlementErrorMessage('RECEIPT_NOT_UNREGISTERED', 'pay')).toBe(
        SETTLEMENT_ERROR_MESSAGES.RECEIPT_NOT_UNREGISTERED
      )
      expect(resolveSettlementErrorMessage('NOT_MAPPED_CODE', 'pay')).toBeUndefined()
    })
  })

  describe('constant usage scenarios', () => {
    it('should support pagination with default size', () => {
      const totalItems = 95
      const totalPages = Math.ceil(totalItems / DEFAULT_PAGE_SIZE)
      expect(totalPages).toBe(10)
    })

    it('should validate image file type correctly', () => {
      const validFiles = ['image/jpeg', 'image/png', 'image/webp']
      const invalidFiles = ['application/pdf', 'text/plain', 'video/mp4']

      validFiles.forEach((fileType) => {
        expect(ACCEPTED_IMAGE_TYPES.includes(fileType)).toBe(true)
      })

      invalidFiles.forEach((fileType) => {
        expect(ACCEPTED_IMAGE_TYPES.includes(fileType)).toBe(false)
      })
    })

    it('should calculate upload size in bytes correctly', () => {
      const maxSizeInBytes = MAX_UPLOAD_SIZE * 1024 * 1024
      expect(maxSizeInBytes).toBe(5 * 1024 * 1024)
      expect(maxSizeInBytes).toBe(5242880)
    })
  })
})
