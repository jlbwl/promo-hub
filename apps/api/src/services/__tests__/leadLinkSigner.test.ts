import { describe, expect, it } from 'vitest'
import {
  buildLeadLink,
  buildLeadLinkCanonical,
  normalizeLeadLinkPart,
  resolveLeadLinkExpiry,
  signLeadLink,
} from '../leadLinkSigner.js'

/**
 * 签名正确性以 growth 侧 Python 实现（app/core/signing.py）为基准：
 * 下面的固定向量由 `sign_params()` 实际算出并写死在这里，
 * 任何一端改算法/规范化规则都会让这些用例失败（跨语言交叉验证）。
 */
const GROWTH_TEST_KEY = 'test-signing-key-please-change'

describe('leadLinkSigner 与 growth 侧签名口径一致', () => {
  it('固定向量：test-e2e/douyin/长期', () => {
    expect(signLeadLink(GROWTH_TEST_KEY, 'test-e2e', 'douyin')).toBe(
      '9db1ce73d50850cec5c2b3b23a175414'
    )
  })

  it('固定向量：带 exp 时 exp 参与签名', () => {
    expect(signLeadLink(GROWTH_TEST_KEY, 'recruit-2026-12', 'xiaohongshu', '1790000000')).toBe(
      '73066ae6937ea2e67a3c4ad584cc1102'
    )
  })

  it('campaignId / channel 先 trim + 小写，大小写不改变归属', () => {
    expect(buildLeadLinkCanonical(' Test-E2E ', ' DouYin ', '')).toBe('v1|test-e2e|douyin|')
    expect(signLeadLink(GROWTH_TEST_KEY, ' Test-E2E ', ' DouYin ')).toBe(
      '9db1ce73d50850cec5c2b3b23a175414'
    )
  })

  it('签名固定 32 位小写 hex，且不含密钥', () => {
    const sig = signLeadLink(GROWTH_TEST_KEY, 'test-e2e', 'douyin')
    expect(sig).toMatch(/^[0-9a-f]{32}$/)
    expect(sig).not.toContain(GROWTH_TEST_KEY)
  })

  it('密钥为空时显式失败，不返回半成品签名', () => {
    expect(() => signLeadLink('', 'test-e2e', 'douyin')).toThrow(/LEAD_PARAM_SIGNING_KEY/)
  })

  it('归一化只去首尾空白并小写，不改中间字符', () => {
    expect(normalizeLeadLinkPart('  DouYin ')).toBe('douyin')
  })
})

describe('buildLeadLink 链接形状', () => {
  it('长期有效：不带 exp，参数顺序与 growth 脚本一致', () => {
    expect(
      buildLeadLink({
        baseUrl: 'https://www.jlbtg.cn/growth-api',
        campaignId: 'test-e2e',
        channel: 'douyin',
        key: GROWTH_TEST_KEY,
      })
    ).toBe(
      'https://www.jlbtg.cn/growth-api/p/test-e2e?sig=9db1ce73d50850cec5c2b3b23a175414&ch=douyin'
    )
  })

  it('带有效期：链接里带 exp，且签名与 exp 绑定', () => {
    const link = buildLeadLink({
      baseUrl: 'https://www.jlbtg.cn/growth-api/',
      campaignId: 'recruit-2026-12',
      channel: 'xiaohongshu',
      exp: 1790000000,
      key: GROWTH_TEST_KEY,
    })
    expect(link).toBe(
      'https://www.jlbtg.cn/growth-api/p/recruit-2026-12?sig=73066ae6937ea2e67a3c4ad584cc1102&exp=1790000000&ch=xiaohongshu'
    )
  })

  it('链接内不出现密钥', () => {
    const link = buildLeadLink({
      baseUrl: 'https://www.jlbtg.cn/growth-api',
      campaignId: 'test-e2e',
      channel: 'douyin',
      key: GROWTH_TEST_KEY,
    })
    expect(link).not.toContain(GROWTH_TEST_KEY)
  })
})

describe('resolveLeadLinkExpiry', () => {
  const now = Date.UTC(2026, 11, 17, 0, 0, 0)
  const seconds = (days: number) => Math.floor((now + days * 24 * 60 * 60 * 1000) / 1000)

  it('0 / 空表示长期有效', () => {
    expect(resolveLeadLinkExpiry(0, now)).toEqual({ status: 'never', daysLeft: null })
    expect(resolveLeadLinkExpiry(null, now)).toEqual({ status: 'never', daysLeft: null })
  })

  it('已过期返回 expired，剩余天数为 0', () => {
    expect(resolveLeadLinkExpiry(seconds(-1), now)).toEqual({ status: 'expired', daysLeft: 0 })
  })

  it('7 天内提示即将过期，并给出剩余天数', () => {
    expect(resolveLeadLinkExpiry(seconds(3), now, 7)).toEqual({ status: 'expiring', daysLeft: 3 })
    expect(resolveLeadLinkExpiry(seconds(7), now, 7).status).toBe('expiring')
  })

  it('超过阈值按有效处理', () => {
    expect(resolveLeadLinkExpiry(seconds(30), now, 7)).toEqual({ status: 'active', daysLeft: 30 })
  })
})
