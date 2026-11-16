import { mkdirSync } from 'fs'
import { randomUUID } from 'crypto'
import { join } from 'path'
import multer from 'multer'
import { AppError, ErrorCode, HttpStatus } from '@promo/shared'
import { UPLOAD_DIR } from './imageProcessor.js'

/** 收款码原图目录：与封面分开存放，避免被封面裁剪流程影响 */
export const QRCODE_DIR = join(UPLOAD_DIR, 'qrcodes')

/** 收款码最大 5MB */
export const QRCODE_MAX_FILE_SIZE = 5 * 1024 * 1024

/** 只允许位图，杜绝上传 .html/.js/.svg 被静态目录当页面执行 */
const QRCODE_ALLOWED_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

/**
 * 确保收款码目录存在并返回目录路径。
 * 部署脚本会整体替换 api 目录，运行中进程的上传目录可能瞬时消失（ENOENT），
 * 因此上传前逐请求调用一次（mkdirSync 递归创建是幂等的）。
 */
export function ensureQrcodeDir(): string {
  mkdirSync(QRCODE_DIR, { recursive: true })
  return QRCODE_DIR
}

/**
 * 收款码文件名：UUID v4 随机串，不可枚举/猜测。
 * 保持 `qr_` 前缀与图片扩展名，公开地址与既有接口契约不变。
 */
export function buildQrcodeFileName(mimetype: string): string {
  const ext = QRCODE_ALLOWED_MIME[mimetype] || 'bin'
  return `qr_${randomUUID()}.${ext}`
}

/**
 * 收款码上传中间件工厂：保留原图、不裁剪（裁剪会破坏二维码）。
 * 管理端换码与用户端「我的 → 收款信息」共用同一套落盘规则。
 */
export function createQrcodeUpload(): multer.Multer {
  return multer({
    storage: multer.diskStorage({
      // 部署会整体替换 api 目录，运行中进程的上传目录可能瞬时消失；
      // 每次上传前递归重建，避免 ENOENT 直接变成 500
      destination: (_req, _file, cb) => {
        try {
          cb(null, ensureQrcodeDir())
        } catch (error) {
          cb(error as Error, '')
        }
      },
      filename: (_req, file, cb) => {
        cb(null, buildQrcodeFileName(file.mimetype))
      },
    }),
    limits: { fileSize: QRCODE_MAX_FILE_SIZE },
    fileFilter: (_req, file, cb) => {
      if (!QRCODE_ALLOWED_MIME[file.mimetype]) {
        cb(new AppError('仅支持 JPG/PNG/WEBP 格式图片', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST))
        return
      }
      cb(null, true)
    },
  })
}
