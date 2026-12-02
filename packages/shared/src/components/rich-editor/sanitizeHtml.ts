/**
 * 客户端 HTML 兜底净化：服务端已做白名单过滤，前端在渲染/粘贴时再做一次纵深防御
 */
import DOMPurify from 'dompurify'

/**
 * 协议白名单：http/https/mailto，同时允许相对地址与页内锚点。
 * data:、javascript:、vbscript: 等协议一律被移除（含 img src）。
 */
const ALLOWED_URI_REGEXP = /^(?:(?:https?|mailto):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i

const PURIFY_CONFIG = {
  ALLOWED_URI_REGEXP,
  FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'link', 'meta'],
  FORBID_ATTR: ['srcdoc'],
}

const ALLOWED_SCHEME_REGEXP = /^(?:https?:|mailto:)/i
const HAS_SCHEME_REGEXP = /^[a-z][a-z0-9+.-]*:/i

/**
 * DOMPurify 默认对 img 等标签放行 data: URI，且不受 ALLOWED_URI_REGEXP 约束；
 * 这里在净化后统一复核 href/src，只保留 http/https/mailto 与相对地址。
 */
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  const el = node as Element
  if (typeof el.getAttribute !== 'function') return
  for (const attr of ['href', 'src', 'xlink:href']) {
    const value = el.getAttribute(attr)?.trim()
    if (!value) continue
    const isProtocolRelative = value.startsWith('//')
    const hasScheme = HAS_SCHEME_REGEXP.test(value)
    if (isProtocolRelative || (hasScheme && !ALLOWED_SCHEME_REGEXP.test(value))) {
      el.removeAttribute(attr)
    }
  }
})

/**
 * 清理粘贴/输入的 HTML：移除脚本、样式、内联事件与非白名单协议
 */
export const sanitizeHtml = (html: string): string => {
  return DOMPurify.sanitize(html, PURIFY_CONFIG)
}

/**
 * 剥离粘贴内容的格式：保留段落/列表/表格等结构与图片，
 * 移除颜色、背景色、加粗等样式与格式化标签，使粘贴结果默认为普通文本样式
 */
export const stripFormatting = (html: string): string => {
  const div = document.createElement('div')
  div.innerHTML = sanitizeHtml(html)

  // 移除无内容意义的标签（Word/网页剪贴板常携带）
  div.querySelectorAll('script, style, meta, link, title').forEach(el => el.remove())

  // 解包格式化标签：保留内部文本，去掉加粗/斜体/颜色/链接等样式载体
  div.querySelectorAll('b, strong, i, em, u, s, del, strike, span, font, mark, h1, h2, h3, h4, h5, h6, a').forEach(el => {
    el.replaceWith(...Array.from(el.childNodes))
  })

  // 清空剩余元素的所有属性（style/class/bgcolor/on* 等），
  // 图片仅保留 src 并统一限宽样式，避免外链大图撑破布局
  div.querySelectorAll('*').forEach(el => {
    const isImg = el.tagName === 'IMG'
    const src = isImg ? el.getAttribute('src') : null
    Array.from(el.attributes).forEach(attr => el.removeAttribute(attr.name))
    if (isImg && src) {
      el.setAttribute('src', src)
      el.setAttribute('style', 'max-width:100%;height:auto;margin:12px 0;border-radius:4px;display:block;')
    }
  })

  return div.innerHTML
}
