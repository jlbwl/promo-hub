/**
 * useProductOrder 单元测试：做单 payload 组装、分享归因、跳转策略
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  beginShareVisit,
  endShareVisit,
  resolveSharerId,
  buildOrderPayload,
  buildOrderIdempotencySignature,
  resolveOrderIdempotencyKey,
  rotateOrderIdempotencyKey,
  jumpToUrl,
  normalizeJumpUrl,
  PRODUCT_REDIRECT_PENDING_MESSAGE,
  PRODUCT_UNAVAILABLE_MESSAGE,
} from '../useProductOrder'
import type { ProductOption } from '@promo/shared/types'

const baseInput = {
  productId: 'p_1',
  options: [] as ProductOption[],
  selectedOption: -1,
  userName: '张三',
  userPhone: '13800138000',
  userId: 'u_1',
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  endShareVisit()
  vi.unstubAllGlobals()
})

describe('分享访问归因生命周期', () => {
  it('首次归因生效：从分享链接进入即可归因', () => {
    beginShareVisit({ query: { sharerId: 'u_9' } }, 'p_1')
    expect(resolveSharerId('p_1')).toBe('u_9')
  })

  it('同页连续两单都归因到同一分享人', () => {
    beginShareVisit({ query: { sharerId: 'u_9' } }, 'p_1')

    const first = buildOrderPayload({ ...baseInput, sharerId: resolveSharerId('p_1') })
    const second = buildOrderPayload({ ...baseInput, sharerId: resolveSharerId('p_1') })

    expect(first.payload.sharerId).toBe('u_9')
    expect(second.payload.sharerId).toBe('u_9')
  })

  it('离开后再从非分享入口进入不归因', () => {
    beginShareVisit({ query: { sharerId: 'u_9' } }, 'p_1')
    endShareVisit()
    beginShareVisit({ query: {} }, 'p_1')
    expect(resolveSharerId('p_1')).toBe('')
  })

  it('换产品不归因', () => {
    beginShareVisit({ query: { sharerId: 'u_9' } }, 'p_1')
    expect(resolveSharerId('p_2')).toBe('')
    beginShareVisit({ query: {} }, 'p_2')
    expect(resolveSharerId('p_1')).toBe('')
  })

  it('URL 参数变化后按新分享人重新归因', () => {
    beginShareVisit({ query: { sharerId: 'u_1' } }, 'p_1')
    expect(resolveSharerId('p_1')).toBe('u_1')

    beginShareVisit({ query: { sharerId: 'u_2' } }, 'p_1')
    expect(resolveSharerId('p_1')).toBe('u_2')
  })

  it('刷新等重建访问时 URL 无参数则不归因', () => {
    beginShareVisit({ query: { sharerId: 'u_9' } }, 'p_1')
    endShareVisit()
    beginShareVisit({ query: {} }, 'p_1')
    expect(resolveSharerId('p_1')).toBe('')
    expect(sessionStorage.getItem('sharer_id')).toBeNull()
  })
})

describe('buildOrderPayload', () => {
  it('组装基础字段（无选项）', () => {
    const { payload, jumpUrl } = buildOrderPayload(baseInput)
    expect(payload).toEqual({ productId: 'p_1', userId: 'u_1', userName: '张三', userPhone: '13800138000' })
    expect(jumpUrl).toBe('')
  })

  it('选中选项时携带 optionLabel，redirectUrl 清理反引号并补 https 前缀', () => {
    const { payload, jumpUrl } = buildOrderPayload({
      ...baseInput,
      options: [{ label: 'A套餐', redirectUrl: '` example.com/path `' } as ProductOption],
      selectedOption: 0,
    })
    expect(payload.optionLabel).toBe('A套餐')
    expect(payload.redirectUrl).toBe('example.com/path')
    expect(jumpUrl).toBe('https://example.com/path')
  })

  it('redirectUrl 已带协议时不重复补前缀', () => {
    const { jumpUrl } = buildOrderPayload({
      ...baseInput,
      options: [{ label: 'B', redirectUrl: 'https://a.com' } as ProductOption],
      selectedOption: 0,
    })
    expect(jumpUrl).toBe('https://a.com')
  })

  it('携带分享归因 sharerId', () => {
    const { payload } = buildOrderPayload({ ...baseInput, sharerId: 'u_9' })
    expect(payload.sharerId).toBe('u_9')
  })

  it('配置了链接但地址非法时，标记 hasConfiguredRedirectUrl 且不生成 jumpUrl', () => {
    const { jumpUrl, hasConfiguredRedirectUrl } = buildOrderPayload({
      ...baseInput,
      options: [{ label: '坏链接', redirectUrl: 'javascript:alert(1)' } as ProductOption],
      selectedOption: 0,
    })
    expect(hasConfiguredRedirectUrl).toBe(true)
    expect(jumpUrl).toBe('')
  })

  it('未配置链接时不标记 hasConfiguredRedirectUrl', () => {
    const { jumpUrl, hasConfiguredRedirectUrl } = buildOrderPayload({
      ...baseInput,
      options: [{ label: '无链接' } as ProductOption],
      selectedOption: 0,
    })
    expect(hasConfiguredRedirectUrl).toBe(false)
    expect(jumpUrl).toBe('')
  })

  it('选项配了小程序码图时透出 scanImageUrl，payload 的 redirectUrl 仍为空串', () => {
    const { payload, jumpUrl, hasConfiguredRedirectUrl, scanImageUrl } = buildOrderPayload({
      ...baseInput,
      options: [{ label: '华兴二类户', scanImageUrl: '/uploads/docqrcodes/a.png' } as ProductOption],
      selectedOption: 0,
    })
    expect(scanImageUrl).toBe('/uploads/docqrcodes/a.png')
    expect(payload.redirectUrl).toBe('')
    expect(jumpUrl).toBe('')
    expect(hasConfiguredRedirectUrl).toBe(false)
  })
})

describe('normalizeJumpUrl', () => {
  it('接受 http(s) 与无协议域名，清理反引号和首尾空白', () => {
    expect(normalizeJumpUrl('` example.com/path `')).toBe('https://example.com/path')
    expect(normalizeJumpUrl('https://a.com/x?y=1')).toBe('https://a.com/x?y=1')
    expect(normalizeJumpUrl('http://a.com')).toBe('http://a.com')
    expect(normalizeJumpUrl('example.com:8080/path')).toBe('https://example.com:8080/path')
  })

  it('拒绝空值、非法协议与无法解析的地址', () => {
    expect(normalizeJumpUrl('')).toBe('')
    expect(normalizeJumpUrl('   ')).toBe('')
    expect(normalizeJumpUrl('javascript:alert(1)')).toBe('')
    expect(normalizeJumpUrl('data:text/html,hi')).toBe('')
    expect(normalizeJumpUrl('ftp://a.com/file')).toBe('')
    expect(normalizeJumpUrl('weixin://dl/business')).toBe('')
    expect(normalizeJumpUrl('https://')).toBe('')
  })

  it('统一提示文案固定，避免各页面各写一份', () => {
    expect(PRODUCT_UNAVAILABLE_MESSAGE).toBe('该产品暂时不可用，请重试或者联系群管理核实原因')
  })

  it('「提交后跳转」未配置的提示文案固定，不复用「做单成功」或泛化失败文案', () => {
    expect(PRODUCT_REDIRECT_PENDING_MESSAGE).toBe('产品经理正在上架产品，请稍后再试')
  })
})

describe('做单幂等键生命周期', () => {
  const payload = { productId: 'p_1', userId: 'u_1', userName: '张三', userPhone: '13800138000' }
  const signature = () => buildOrderIdempotencySignature(payload)

  it('场景1：成功拿到响应后轮换，下一次做单生成新键（第二单）', () => {
    const first = resolveOrderIdempotencyKey(signature())
    // 成功响应返回给前端后立即轮换
    rotateOrderIdempotencyKey(signature())
    const second = resolveOrderIdempotencyKey(signature())
    expect(second).not.toBe(first)
  })

  it('场景2：超时未拿到成功结果时保留键，重试仍命中同一键（同一订单）', () => {
    const first = resolveOrderIdempotencyKey(signature())
    expect(resolveOrderIdempotencyKey(signature())).toBe(first)
    expect(resolveOrderIdempotencyKey(signature())).toBe(first)
  })

  it('场景3：超时后放弃并重新填写同样信息，有效期内仍是同一键', () => {
    const first = resolveOrderIdempotencyKey(signature())
    const refilled = buildOrderIdempotencySignature({ ...payload })
    expect(resolveOrderIdempotencyKey(refilled)).toBe(first)
  })

  it('场景3 边界：键超过有效期后重新填写同样信息生成新键', () => {
    vi.useFakeTimers()
    try {
      const first = resolveOrderIdempotencyKey(signature())
      vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      expect(resolveOrderIdempotencyKey(signature())).not.toBe(first)
    } finally {
      vi.useRealTimers()
    }
  })

  it('场景4：拿不到响应反复点提交，键恒定只落一单', () => {
    const first = resolveOrderIdempotencyKey(signature())
    const keys = Array.from({ length: 5 }, () => resolveOrderIdempotencyKey(signature()))
    expect(new Set(keys).size).toBe(1)
    expect(keys[0]).toBe(first)
  })

  it('场景5：失败后修改客户信息重试，换新键，避免回放上一客户结果', () => {
    const first = resolveOrderIdempotencyKey(signature())
    // 首次提交超时/失败后，用户重开弹窗改成另一位客户再提交
    const retrySignature = buildOrderIdempotencySignature({
      ...payload,
      userName: '李四',
      userPhone: '13900139000',
    })
    expect(resolveOrderIdempotencyKey(retrySignature)).not.toBe(first)
  })

  it('签名要素变化（选项/归属人/客户）使用不同键', () => {
    const a = resolveOrderIdempotencyKey(buildOrderIdempotencySignature(payload))
    const withOption = resolveOrderIdempotencyKey(
      buildOrderIdempotencySignature({ ...payload, optionLabel: 'A套餐' })
    )
    const withSharer = resolveOrderIdempotencyKey(
      buildOrderIdempotencySignature({ ...payload, sharerId: 'u_9' })
    )
    const withCustomer = resolveOrderIdempotencyKey(
      buildOrderIdempotencySignature({ ...payload, userName: '李四', userPhone: '13900139000' })
    )
    expect(withOption).not.toBe(a)
    expect(withSharer).not.toBe(a)
    expect(withCustomer).not.toBe(a)
  })

  it('客户姓名首尾空白、手机号空格/连字符不影响签名', () => {
    const dirty = buildOrderIdempotencySignature({
      ...payload,
      userName: ' 张三 ',
      userPhone: '138-0013-8000',
    })
    expect(dirty).toBe(signature())
  })
})

describe('jumpToUrl', () => {
  const makeWindow = (openImpl?: (url: string) => unknown) => ({
    location: { href: '' },
    open: openImpl ?? vi.fn(() => ({})),
  })

  it('微信环境直接 location.href 跳转', () => {
    const fakeWindow = makeWindow()
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('navigator', { userAgent: 'MicroMessenger' })
    const result = jumpToUrl('https://a.com')
    expect(fakeWindow.location.href).toBe('https://a.com')
    expect(fakeWindow.open).not.toHaveBeenCalled()
    expect(result).toEqual({ ok: true, mode: 'same-tab' })
  })

  it('非微信环境优先 window.open 新窗口', () => {
    const fakeWindow = makeWindow()
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0' })
    const result = jumpToUrl('https://a.com')
    expect(fakeWindow.open).toHaveBeenCalledWith('https://a.com', '_blank')
    expect(fakeWindow.location.href).toBe('')
    expect(result).toEqual({ ok: true, mode: 'popup' })
  })

  it('window.open 被拦截（返回空）时降级 location.href', () => {
    const fakeWindow = makeWindow(() => null)
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0' })
    const result = jumpToUrl('https://a.com')
    expect(fakeWindow.location.href).toBe('https://a.com')
    expect(result).toEqual({ ok: true, mode: 'same-tab' })
  })

  it('地址非法时不发起任何跳转，返回 invalid-url', () => {
    const fakeWindow = makeWindow()
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0' })
    const result = jumpToUrl('javascript:alert(1)')
    expect(fakeWindow.open).not.toHaveBeenCalled()
    expect(fakeWindow.location.href).toBe('')
    expect(result).toEqual({ ok: false, reason: 'invalid-url' })
  })
})
