/**
 * 佣金管理「一键导出」单元测试：服务端 CSV 下载、文件名与异常提示
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { get, getBlob, saveBlob, msgSuccess, msgError } = vi.hoisted(() => ({
  get: vi.fn(),
  getBlob: vi.fn(),
  saveBlob: vi.fn(),
  msgSuccess: vi.fn(),
  msgError: vi.fn(),
}))

vi.mock('@promo/shared/utils/request', () => ({ get, getBlob, put: vi.fn(), del: vi.fn() }))
vi.mock('@promo/shared/utils/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('element-plus', () => ({
  ElMessage: { success: msgSuccess, error: msgError, info: vi.fn(), warning: vi.fn() },
}))
vi.mock('../utils', () => ({ saveBlob }))

import { useCommissionAdmin } from '../composables/useCommissionAdmin'

describe('useCommissionAdmin 一键导出', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('调用服务端全量导出接口并保存带日期的 CSV 文件', async () => {
    const blob = new Blob(['a,b'], { type: 'text/csv' })
    getBlob.mockResolvedValue(blob)

    const { exportAll, exporting } = useCommissionAdmin()
    await exportAll()

    expect(getBlob).toHaveBeenCalledWith('/admin/orders/export', undefined, { timeout: 120000 })
    expect(saveBlob).toHaveBeenCalledTimes(1)
    const [savedBlob, fileName] = saveBlob.mock.calls[0]
    expect(savedBlob).toBe(blob)
    expect(fileName).toMatch(/^佣金数据备份_\d{4}-\d{2}-\d{2}_\d{6}\.csv$/)
    expect(msgSuccess).toHaveBeenCalledWith('导出完成')
    expect(msgError).not.toHaveBeenCalled()
    expect(exporting.value).toBe(false)
  })

  it('导出失败时提示错误且不触发下载', async () => {
    getBlob.mockRejectedValue(new Error('网络异常'))

    const { exportAll, exporting } = useCommissionAdmin()
    await exportAll()

    expect(saveBlob).not.toHaveBeenCalled()
    expect(msgError).toHaveBeenCalledWith('网络异常')
    expect(msgSuccess).not.toHaveBeenCalled()
    expect(exporting.value).toBe(false)
  })
})
