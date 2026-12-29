import { mkdirSync } from 'fs'
import { createHash, randomUUID } from 'crypto'
import { promises as fsp } from 'fs'
import { join } from 'path'
import multer from 'multer'
import sharp from 'sharp'
import { AppError, ErrorCode, HttpStatus } from '@promo/shared'
import { UPLOAD_DIR } from './imageProcessor.js'
import logger from './logger.js'

/** 收款码原图目录：与封面分开存放，避免被封面裁剪流程影响 */
export const QRCODE_DIR = join(UPLOAD_DIR, 'qrcodes')

/**
 * AI 工作台从资料里识别出的「开户小程序码」原图目录。
 * 与收款码分开：收款码有独立的换码/清理链路，混放会被误清理。
 */
export const DOC_QRCODE_DIR = join(UPLOAD_DIR, 'docqrcodes')

/** 小程序码落地图片的最大边长（只缩小不放大，避免把原图糊掉） */
const DOC_QRCODE_MAX_SIDE = 480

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

/**
 * 把资料里识别出的开户小程序码原图落盘，返回可写进产品描述的地址。
 *
 * - 文件名 = 图片内容哈希：同一份资料重复识别、多个经理导入同一份资料都只落一份，
 *   不会重复上传；产品更新时旧图保留（描述里换掉引用即可，不做删除，避免误删在用图）；
 * - 统一转 PNG 并限制边长，既洗掉原图元数据，也避免超大图撑破描述排版；
 * - 任何失败都返回 null（调用方降级为纯文字说明），绝不因为一张图阻断建品/上架。
 */
export async function saveDocQrcodeImage(buffer: Buffer): Promise<{ url: string } | null> {
  if (!buffer || buffer.length === 0) return null
  try {
    const png = await sharp(buffer)
      .resize({ width: DOC_QRCODE_MAX_SIDE, height: DOC_QRCODE_MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer()
    const hash = createHash('sha256').update(png).digest('hex').slice(0, 16)
    const fileName = `docqr_${hash}.png`
    mkdirSync(DOC_QRCODE_DIR, { recursive: true })
    const target = join(DOC_QRCODE_DIR, fileName)
    try {
      await fsp.access(target)
    } catch {
      await fsp.writeFile(target, png)
    }
    return { url: `/uploads/docqrcodes/${fileName}` }
  } catch (error) {
    logger.warn('[AI 工作台] 小程序码图片落盘失败，改用文字说明', {
      error: (error as Error)?.message
    })
    return null
  }
}
