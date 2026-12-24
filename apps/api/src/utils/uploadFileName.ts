/**
 * multipart 文件名解码
 *
 * 背景（实测复现）：multer 1.4.5-lts.2 构造 busboy 时未传 `defParamCharset`
 * （见 node_modules/multer/lib/make-middleware.js: `Busboy({ headers, limits, preservePath })`），
 * busboy 1.6.0 因此按 multipart 规范默认使用 latin1 解码 filename 参数。
 * 浏览器上传的中文文件名是 UTF-8 字节，被 latin1 逐字节转成字符串后即出现乱码：
 *   12.24-财通不限三任意卡-数据-12299.docx
 *   → 12.24-è´¢é€šä¸é™å•ä¸‰ä»»æ„å¡-æ•°æ®-12299.docx
 * 该字符串再被当作标题/编号来源，就会把乱码落到产品标题与描述里。
 *
 * 修复方式：把 latin1 字符串按字节还原为 UTF-8。只在「确实含 latin1 高位字符且不含真正
 * 的多字节字符」时还原；还原出现替换符（非法 UTF-8 序列）时保持原值，避免破坏本来就是
 * Latin-1 的合法文件名。
 */
export function decodeMultipartFileName(raw: string): string {
  const name = String(raw ?? '')
  if (!name) return name
  // 纯 ASCII：无需处理
  if (!/[\u0080-\u00ff]/.test(name)) return name
  // 已包含真正的多字节字符（如中文）：说明已正确解码，不能再按 latin1 截断
  if (/[^\u0000-\u00ff]/.test(name)) return name

  const decoded = Buffer.from(name, 'latin1').toString('utf8')
  if (!decoded || decoded.includes('\uFFFD')) return name
  return decoded
}
