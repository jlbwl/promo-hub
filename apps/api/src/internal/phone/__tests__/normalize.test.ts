import { describe, expect, it } from 'vitest'
import { normalizePhone } from '../normalize.js'
import { hashPhone } from '../hash.js'

/**
 * 表驱动用例与《ai-growth-normalizePhone-用例.md》逐条对应（28 条）。
 * 任一失败即阻断合并 —— 这是 promo / growth 两侧同一实现的唯一凭据。
 */
const CASES: Array<[unknown, string]> = [
  ['13800138000', '13800138000'],
  [' 13800138000 ', '13800138000'],
  ['138 0013 8000', '13800138000'],
  ['138-0013-8000', '13800138000'],
  ['138(0013)8000', '13800138000'],
  ['（138）00138000', '13800138000'],
  ['138.0013.8000', '13800138000'],
  ['138·0013·8000', '13800138000'],
  ['＋86 13800138000', '13800138000'],
  ['+8613800138000', '13800138000'],
  ['008613800138000', '13800138000'],
  ['8613800138000', '13800138000'],
  ['１３８００１３８０００', '13800138000'],
  ['＋８６１３８００１３８０００', '13800138000'],
  ['138\u200b0013\u200b8000', '13800138000'],
  ['\t13800138000\n', '13800138000'],
  ['138\u30000013\u30008000', '13800138000'],
  ['', 'empty'],
  ['   ', 'empty'],
  [null, 'empty'],
  ['138****8000', 'masked'],
  ['1380013800', 'length'],
  ['138001380001', 'length'],
  ['010-88886666', 'not_mobile'],
  ['12800138000', 'not_mobile'],
  ['1380013800a', 'non_digit'],
  ['+1 4155552671', 'non_cn'],
  ['861380013800', 'length'],
]

const KEY_B64 = Buffer.alloc(32, 7).toString('base64')

describe('normalizePhone（28 条表驱动）', () => {
  it.each(CASES)('输入 %j 期望 %s', (input, expected) => {
    const result = normalizePhone(input)
    expect(result.ok ? result.value : result.reason).toBe(expected)
  })

  it('同一号码的不同写法必须产出同一 hash', () => {
    const variants = [
      '13800138000',
      ' 13800138000 ',
      '138 0013 8000',
      '138-0013-8000',
      '+8613800138000',
      '008613800138000',
      '8613800138000',
      '１３８００１３８０００',
      '138\u200b0013\u200b8000',
      '＋86 13800138000',
    ]
    const hashes = new Set(
      variants.map((v) => {
        const n = normalizePhone(v)
        if (!n.ok) throw new Error(`规范化失败：${v} -> ${n.reason}`)
        return hashPhone(n.value, KEY_B64)
      })
    )
    expect(hashes.size).toBe(1)
    expect([...hashes][0]).toMatch(/^[a-f0-9]{64}$/)
  })

  it('掩码号与空号不产生哈希（必须 skipped）', () => {
    for (const input of ['138****8000', '', '   ', null]) {
      const n = normalizePhone(input)
      expect(n.ok).toBe(false)
    }
  })
})
