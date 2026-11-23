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
