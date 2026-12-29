/**
 * 复制文本：优先 Clipboard API，非安全上下文或权限被拒时退回 execCommand，
 * 返回是否复制成功，由调用方决定提示文案。
 */
export async function copyWithFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 继续走 execCommand 兜底
  }

  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const copied = document.execCommand ? document.execCommand('copy') : false
    document.body.removeChild(textarea)
    return copied
  } catch {
    return false
  }
}
