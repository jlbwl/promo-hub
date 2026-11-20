/**
 * autoLinkHtml 单元测试：裸网址转可点击链接，且不破坏原有结构与已有链接
 */
import { describe, it, expect } from 'vitest'
import { autoLinkHtml } from '../useAutoLink'

describe('autoLinkHtml', () => {
  it('把纯文本裸网址转成新窗口链接并带安全 rel', () => {
    const out = autoLinkHtml('<p>https://37kx0glgrwd29kllcq3.traesite.cn</p>')
    expect(out).toContain('href="https://37kx0glgrwd29kllcq3.traesite.cn"')
    expect(out).toContain('target="_blank"')
    expect(out).toContain('rel="noopener noreferrer"')
  })

  it('保留网址前后的中文文本与段落结构', () => {
    const out = autoLinkHtml('<p>详情见 https://a.cn/x 谢谢</p>')
    expect(out).toContain('<p>')
    expect(out).toContain('详情见')
    expect(out).toContain('谢谢')
    expect(out).toContain('href="https://a.cn/x"')
  })

  it('不把行尾中文标点算进链接', () => {
    const out = autoLinkHtml('<p>访问 https://a.cn/x，然后继续。</p>')
    expect(out).toContain('href="https://a.cn/x"')
    expect(out).not.toContain('href="https://a.cn/x，')
  })

  it('已有 <a> 内的网址不重复包裹', () => {
    const html = '<p><a href="https://a.cn" target="_blank">https://a.cn</a></p>'
    const out = autoLinkHtml(html)
    expect(out.match(/<a /g)?.length).toBe(1)
  })

  it('代码块内不处理', () => {
    const html = '<pre><code>https://a.cn/x</code></pre>'
    expect(autoLinkHtml(html)).not.toContain('<a ')
  })

  it('空内容返回空串', () => {
    expect(autoLinkHtml('')).toBe('')
  })

  it('非 http/https 文本保持不变', () => {
    const html = '<p>javascript:alert(1)</p>'
    expect(autoLinkHtml(html)).not.toContain('<a ')
  })
})
