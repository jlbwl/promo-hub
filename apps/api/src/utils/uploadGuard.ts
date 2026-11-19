/**
 * 公共上传目录访问白名单（P3-7）
 *
 * UPLOAD_DIR 只存放封面图与收款码，全部是位图。静态服务只暴露图片扩展名，
 * 其余扩展名（pdf/csv/txt/html/js/svg 等）一律按不存在处理，
 * 避免运营误放敏感文件后通过 /uploads 公开可读。
 */
import { extname } from 'path'

const PUBLIC_UPLOAD_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp'])

/** 判断 /uploads 下的请求路径是否允许对外提供（无扩展名的路径交给静态服务自行 404） */
export function isPublicUploadPathAllowed(requestPath: string): boolean {
  const ext = extname(requestPath).toLowerCase()
  if (!ext) return true
  return PUBLIC_UPLOAD_EXTENSIONS.has(ext)
}
