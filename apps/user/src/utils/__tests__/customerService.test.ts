/**
 * 企业微信客服：链接解析（环境变量优先）与环境判定（微信内 / 降级扫码）
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_CUSTOMER_SERVICE_URL,
  getCustomerServiceUrl,
  isWeChatBrowser,
  jumpToCustomerService,
  resolveCustomerServiceChannel,
} from '../customerService'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('getCustomerServiceUrl', () => {
  it('未配置环境变量时回退到代码内兜底链接', () => {
    vi.stubEnv('VITE_CUSTOMER_SERVICE_URL', '')
    expect(getCustomerServiceUrl()).toBe(DEFAULT_CUSTOMER_SERVICE_URL)
  })

  it('配置环境变量后优先使用环境变量', () => {
    vi.stubEnv('VITE_CUSTOMER_SERVICE_URL', 'https://work.weixin.qq.com/kfid/kfc_other')
    expect(getCustomerServiceUrl()).toBe('https://work.weixin.qq.com/kfid/kfc_other')
  })
})

describe('isWeChatBrowser', () => {
  it('微信内置浏览器 UA 判定为微信环境', () => {
    expect(
      isWeChatBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 MicroMessenger/8.0.49'
      )
    ).toBe(true)
  })

  it('iOS Safari 判定为非微信环境', () => {
    expect(
      isWeChatBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'
      )
    ).toBe(false)
  })

  it('Android Chrome 判定为非微信环境', () => {
    expect(
      isWeChatBrowser(
        'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36'
      )
    ).toBe(false)
  })
})

describe('resolveCustomerServiceChannel', () => {
  it('微信内直接跳转', () => {
    expect(resolveCustomerServiceChannel('MicroMessenger/8.0.49')).toBe('wechat')
  })

  it('非微信环境降级为扫码', () => {
    expect(resolveCustomerServiceChannel('Mozilla/5.0 (Macintosh) Safari/605.1.15')).toBe('qr')
  })
})

describe('jumpToCustomerService', () => {
  it('按传入链接在当前页跳转', () => {
    const fakeWindow = { location: { href: '' } }
    vi.stubGlobal('window', fakeWindow)

    jumpToCustomerService('https://work.weixin.qq.com/kfid/kfc_test')

    expect(fakeWindow.location.href).toBe('https://work.weixin.qq.com/kfid/kfc_test')
  })
})
