/**
 * 触发浏览器下载 Blob。
 *
 * Safari 在 click 后立即 revoke ObjectURL 可能中断下载，因此统一延迟释放，
 * 避免各端各自实现导致行为漂移。
 */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
