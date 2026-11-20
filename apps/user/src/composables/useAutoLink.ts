/**
 * 富文本正文里的裸网址转可点击链接。
 *
 * 后台正文是纯 HTML，运营常直接粘贴 `https://...` 作为文本；
 * 移动端（尤其微信内）不会自动识别，用户只能复制到浏览器。
 * 这里在渲染前仅处理文本节点：把 http/https 裸网址替换为 <a>，
 * 已有 <a>、代码块内的文本保持原样，避免破坏原有排版与语义。
 */

/** 只匹配 ASCII 可见 URL 字符，遇到中文、空白、引号即结束 */
const URL_SOURCE = 'https?://[A-Za-z0-9\\-._~:/?#\\[\\]@!$&\'()*+,;=%]+'
/** 网址末尾常粘着的标点不属于链接本身 */
const TRAILING_PUNCTUATION = /[.,;:!?'"”’)\]}]+$/
/** 这些标签内的文本不做处理（已有链接、代码示例） */
const SKIP_TAGS = new Set(['A', 'PRE', 'CODE'])

export const autoLinkHtml = (html: string): string => {
  if (!html) return ''

  const template = document.createElement('template')
  template.innerHTML = html

  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
  const textNodes: Text[] = []
  let node = walker.nextNode()
  while (node) {
    const parent = (node as Text).parentElement
    const value = node.nodeValue || ''
    if (parent && !SKIP_TAGS.has(parent.tagName) && /https?:\/\//.test(value)) {
      textNodes.push(node as Text)
    }
    node = walker.nextNode()
  }

  textNodes.forEach((textNode) => {
    const text = textNode.nodeValue || ''
    const pattern = new RegExp(URL_SOURCE, 'g')
    const fragment = document.createDocumentFragment()
    let cursor = 0
    let match: RegExpExecArray | null

    while ((match = pattern.exec(text))) {
      const url = match[0].replace(TRAILING_PUNCTUATION, '')
      if (!url) continue

      if (match.index > cursor) {
        fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)))
      }

      const link = document.createElement('a')
      link.setAttribute('href', url)
      link.setAttribute('target', '_blank')
      link.setAttribute('rel', 'noopener noreferrer')
      link.textContent = url
      fragment.appendChild(link)

      cursor = match.index + url.length
    }

    if (cursor < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(cursor)))
    }
    textNode.parentNode?.replaceChild(fragment, textNode)
  })

  return template.innerHTML
}
