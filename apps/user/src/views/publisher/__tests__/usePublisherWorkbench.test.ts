import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 「我要放单」入口三态与票据进入工作台：
 * - 三态来自 GET /publishers/me，接口失败不隐藏入口；
 * - 票据一次性，跳转地址走 /manager/login?publisherTicket=...（票据不进 localStorage）。
 */

const apiMock = vi.hoisted(() => ({
  fetchPublisherSelf: vi.fn(),
  createWorkbenchTicket: vi.fn(),
}))

vi.mock('../api', () => apiMock)

import { usePublisherWorkbench as useWorkbench } from '../composables/usePublisherWorkbench'

const selfOf = (status: 'none' | 'active' | 'disabled') => ({
  status,
  accountType: 'publisher' as const,
  managerId: status === 'none' ? '' : 'm_pub',
  quota: 1,
  productCount: status === 'active' ? 1 : 0,
  product: status === 'active' ? { id: 'p1', title: '放单品', status: 'published' } : null,
  enabledAt: null,
  disabledAt: null,
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('usePublisherWorkbench · 三态', () => {
  it.each(['none', 'active', 'disabled'] as const)('status=%s 原样落到入口状态', async (status) => {
    apiMock.fetchPublisherSelf.mockResolvedValue(selfOf(status))
    const workbench = useWorkbench({ navigate: vi.fn() })

    await workbench.loadStatus()

    expect(workbench.status.value).toBe(status)
    expect(workbench.loading.value).toBe(false)
  })

  it('接口失败：状态保持未开通，入口不消失', async () => {
    apiMock.fetchPublisherSelf.mockRejectedValue(new Error('network down'))
    const workbench = useWorkbench({ navigate: vi.fn() })

    await workbench.loadStatus()

    expect(workbench.status.value).toBe('none')
    expect(workbench.loading.value).toBe(false)
  })
})

describe('usePublisherWorkbench · 进入工作台', () => {
  it('签发成功后跳到经理端登录页并带上一次性票据', async () => {
    apiMock.createWorkbenchTicket.mockResolvedValue({ ticket: 'tk-123', expiresIn: 60 })
    const navigate = vi.fn()
    const workbench = useWorkbench({ navigate })

    const ok = await workbench.enterWorkbench()

    expect(ok).toBe(true)
    expect(navigate).toHaveBeenCalledTimes(1)
    const url = new URL(String(navigate.mock.calls[0][0]))
    expect(url.pathname).toBe('/manager/login')
    expect(url.searchParams.get('publisherTicket')).toBe('tk-123')
    expect(workbench.entering.value).toBe(false)
  })

  it('票据签发失败（资格被停用等）：抛出可读文案且不跳转', async () => {
    apiMock.createWorkbenchTicket.mockRejectedValue(
      new Error('放单资格未开通或已停用，暂无法进入放单工作台')
    )
    const navigate = vi.fn()
    const workbench = useWorkbench({ navigate })

    await expect(workbench.enterWorkbench()).rejects.toThrow('放单资格未开通或已停用')
    expect(navigate).not.toHaveBeenCalled()
    expect(workbench.entering.value).toBe(false)
  })

  it('并发点击只签发一次票据', async () => {
    let release: (value: { ticket: string; expiresIn: number }) => void = () => {}
    apiMock.createWorkbenchTicket.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const navigate = vi.fn()
    const workbench = useWorkbench({ navigate })

    const first = workbench.enterWorkbench()
    const second = workbench.enterWorkbench()
    release({ ticket: 'tk-once', expiresIn: 60 })
    await Promise.all([first, second])

    expect(apiMock.createWorkbenchTicket).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledTimes(1)
  })
})
