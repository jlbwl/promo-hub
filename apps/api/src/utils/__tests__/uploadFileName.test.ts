/**
 * multipart 文件名解码回归测试
 *
 * 用例来自线上真实乱码：截图中的产品标题显示为「12.24-è´¢é€šä¸é™å•...」，
 * 即 UTF-8 字节被 busboy 按 latin1 解码（其中 0x80/0x9A 等 C1 控制字符在页面上不可见，
 * 因此这里用 Buffer 构造同一字节序列，避免直接抄写渲染后的近似字符）。
 */
import { describe, expect, it } from 'vitest'
import { decodeMultipartFileName } from '../uploadFileName.js'

describe('decodeMultipartFileName', () => {
  it('还原 busboy 按 latin1 解码的中文文件名', () => {
    const original = '12.24-财通不限三任意卡-数据-12299.docx'
    const mangled = Buffer.from(original, 'utf8').toString('latin1')
    // 乱码串确实含有 latin1 高位/控制字符，且与原文不同
    expect(mangled).not.toBe(original)
    expect(mangled).toMatch(/[\u0080-\u009f]/)
    expect(decodeMultipartFileName(mangled)).toBe(original)
  })

  it('用真实 UTF-8 字节构造的乱码同样可还原', () => {
    const original = '12.24-中泰基金户任意卡-数据-12184.docx'
    const mangled = Buffer.from(original, 'utf8').toString('latin1')
    expect(mangled).not.toBe(original)
    expect(decodeMultipartFileName(mangled)).toBe(original)
  })

  it('ASCII 文件名保持原样', () => {
    expect(decodeMultipartFileName('poster-01.png')).toBe('poster-01.png')
  })

  it('已正确解码的中文文件名不会被二次破坏', () => {
    expect(decodeMultipartFileName('12.24-财通不限三任意卡-数据-12299.docx')).toBe(
      '12.24-财通不限三任意卡-数据-12299.docx'
    )
  })

  it('本来就是 Latin-1 的文件名（非法 UTF-8 字节序列）保持原样', () => {
    expect(decodeMultipartFileName('café.docx')).toBe('café.docx')
  })

  it('空值安全', () => {
    expect(decodeMultipartFileName('')).toBe('')
  })
})
