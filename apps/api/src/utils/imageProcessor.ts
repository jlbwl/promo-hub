import sharp from 'sharp'
import { existsSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import logger from './logger.js'

/**
 * Multer 文件对象接口
 */
interface MulterFile {
  fieldname: string
  originalname: string
  encoding: string
  mimetype: string
  size: number
  destination: string
  filename: string
  path: string
  buffer: Buffer
}

const __dirname = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || join(__dirname, '..', '..', 'data')
const UPLOAD_DIR = join(DATA_DIR, 'uploads')
const COVER_DIR = join(DATA_DIR, 'uploads', 'covers')
// 宣传资料图片单独目录，便于二期做「未被引用图片」清理
const PROMO_DIR = join(DATA_DIR, 'uploads', 'promo')

// 确保目录存在
if (!existsSync(UPLOAD_DIR)) mkdirSync(UPLOAD_DIR, { recursive: true })
if (!existsSync(COVER_DIR)) mkdirSync(COVER_DIR, { recursive: true })
if (!existsSync(PROMO_DIR)) mkdirSync(PROMO_DIR, { recursive: true })

/**
 * 封面图片配置
 */
export const COVER_IMAGE_CONFIG = {
  // 目标尺寸（2:1 横图）
  targetWidth: 800,
  targetHeight: 400,
  // 质量设置 (0-100)
  quality: 85,
  // 支持的格式
  supportedFormats: ['jpeg', 'jpg', 'png', 'webp'],
  // 支持的 MIME 类型（白名单校验）
  supportedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
  // 最大文件大小（5MB）
  maxFileSize: 5 * 1024 * 1024,
}

/**
 * 压缩并处理封面图片
 * @param inputPath 原始图片路径
 * @param outputFilename 输出文件名
 * @returns 处理后的文件路径和信息
 */
export async function processCoverImage(
  inputPath: string,
  outputFilename: string
): Promise<{
  path: string
  filename: string
  url: string
  size: number
  width: number
  height: number
}> {
  try {
    const outputPath = join(COVER_DIR, outputFilename)

    // 使用 sharp 处理图片
    const image = sharp(inputPath)
    const metadata = await image.metadata()

    // 调整尺寸、压缩质量、统一格式
    const processed = image
      .resize(COVER_IMAGE_CONFIG.targetWidth, COVER_IMAGE_CONFIG.targetHeight, {
        fit: 'cover',
        position: 'center',
      })
      .jpeg({
        quality: COVER_IMAGE_CONFIG.quality,
        mozjpeg: true,
      })

    await processed.toFile(outputPath)

    // 获取处理后的文件信息
    const processedMetadata = await sharp(outputPath).metadata()
    const fsPromises = (await import('fs/promises')).default
    const stats = await fsPromises.stat(outputPath)

    logger.info('[ImageProcessor] 封面图片处理成功', {
      original: { width: metadata.width, height: metadata.height },
      processed: { width: processedMetadata.width, height: processedMetadata.height },
    })

    return {
      path: outputPath,
      filename: outputFilename,
      url: `/uploads/covers/${outputFilename}`,
      size: stats?.size || 0,
      width: processedMetadata.width || COVER_IMAGE_CONFIG.targetWidth,
      height: processedMetadata.height || COVER_IMAGE_CONFIG.targetHeight,
    }
  } catch (error) {
    logger.error('[ImageProcessor] 封面图片处理失败', { error })
    throw new Error('图片处理失败')
  }
}

/**
 * 宣传资料图片配置。
 * 与产品封面（800×400 强制裁剪）分开：攻略正文里的竖图/长图不能被裁，
 * 轮播图则需要更高的 1200×600，否则桌面端 3:1 展示会发虚。
 */
export const PROMO_IMAGE_CONFIG = {
  /** 轮播 / 攻略封面：2:1 裁切 */
  bannerWidth: 1200,
  bannerHeight: 600,
  /** 正文图：只限最大宽高，保持比例、不放大 */
  contentMaxWidth: 1200,
  contentMaxHeight: 6000,
  quality: 82,
}

export type PromoImageKind = 'banner' | 'content'

/**
 * 处理宣传资料图片
 * - banner：1200×600 居中裁切（fit: cover）
 * - content：最大宽 1200、最大高 6000，等比缩放不裁剪、不放大
 */
export async function processPromoImage(
  kind: PromoImageKind,
  inputPath: string,
  outputFilename: string
): Promise<{
  path: string
  filename: string
  url: string
  size: number
  width: number
  height: number
}> {
  try {
    const outputPath = join(PROMO_DIR, outputFilename)
    const image = sharp(inputPath)

    const pipeline =
      kind === 'banner'
        ? image.resize(PROMO_IMAGE_CONFIG.bannerWidth, PROMO_IMAGE_CONFIG.bannerHeight, {
            fit: 'cover',
            position: 'center',
          })
        : image.resize({
            width: PROMO_IMAGE_CONFIG.contentMaxWidth,
            height: PROMO_IMAGE_CONFIG.contentMaxHeight,
            fit: 'inside',
            withoutEnlargement: true,
          })

    await pipeline.jpeg({ quality: PROMO_IMAGE_CONFIG.quality, mozjpeg: true }).toFile(outputPath)

    const processedMetadata = await sharp(outputPath).metadata()
    const fsPromises = (await import('fs/promises')).default
    const stats = await fsPromises.stat(outputPath)

    logger.info('[ImageProcessor] 宣传图片处理成功', {
      kind,
      processed: { width: processedMetadata.width, height: processedMetadata.height },
    })

    return {
      path: outputPath,
      filename: outputFilename,
      url: `/uploads/promo/${outputFilename}`,
      size: stats?.size || 0,
      width: processedMetadata.width || 0,
      height: processedMetadata.height || 0,
    }
  } catch (error) {
    logger.error('[ImageProcessor] 宣传图片处理失败', { kind, error })
    throw new Error('图片处理失败')
  }
}

/**
 * 正文内容图片配置（富文本编辑器插入的产品描述图片）
 * 不能用封面的 800×400 居中裁剪，否则长截图上下会被裁掉；
 * 只限制最大宽高，等比缩放、不裁剪、不放大。
 */
export const CONTENT_IMAGE_CONFIG = {
  maxWidth: 1200,
  maxHeight: 20000,
  quality: 85,
}

/**
 * 处理正文内容图片：按最大宽高等比缩放，完整保留长图
 * @param inputPath 原始图片路径
 * @param outputFilename 输出文件名
 */
export async function processContentImage(
  inputPath: string,
  outputFilename: string
): Promise<{
  path: string
  filename: string
  url: string
  size: number
  width: number
  height: number
}> {
  try {
    const outputPath = join(UPLOAD_DIR, outputFilename)

    await sharp(inputPath)
      .resize({
        width: CONTENT_IMAGE_CONFIG.maxWidth,
        height: CONTENT_IMAGE_CONFIG.maxHeight,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: CONTENT_IMAGE_CONFIG.quality, mozjpeg: true })
      .toFile(outputPath)

    const processedMetadata = await sharp(outputPath).metadata()
    const fsPromises = (await import('fs/promises')).default
    const stats = await fsPromises.stat(outputPath)

    logger.info('[ImageProcessor] 正文图片处理成功', {
      processed: { width: processedMetadata.width, height: processedMetadata.height },
    })

    return {
      path: outputPath,
      filename: outputFilename,
      url: `/uploads/${outputFilename}`,
      size: stats?.size || 0,
      width: processedMetadata.width || 0,
      height: processedMetadata.height || 0,
    }
  } catch (error) {
    logger.error('[ImageProcessor] 正文图片处理失败', { error })
    throw new Error('图片处理失败')
  }
}

/**
 * 验证图片文件
 * @param file Multer 文件对象
 * @returns 是否有效
 */
export function validateImageFile(file: MulterFile): {
  valid: boolean
  error?: string
  /** 机器可读的失败原因，便于接口层返回可定位的错误语义 */
  reason?: 'FILE_TOO_LARGE' | 'UNSUPPORTED_TYPE'
} {
  // 检查文件大小
  if (file.size > COVER_IMAGE_CONFIG.maxFileSize) {
    return {
      valid: false,
      error: `文件大小不能超过 ${COVER_IMAGE_CONFIG.maxFileSize / 1024 / 1024}MB`,
      reason: 'FILE_TOO_LARGE',
    }
  }

  // 检查文件类型（白名单校验）
  const mimeType = file.mimetype.toLowerCase()
  if (!COVER_IMAGE_CONFIG.supportedMimeTypes.includes(mimeType)) {
    return {
      valid: false,
      error: '只支持 JPEG/PNG/WebP 格式',
      reason: 'UNSUPPORTED_TYPE',
    }
  }

  const ext = file.originalname.split('.').pop()?.toLowerCase()
  if (!ext || !COVER_IMAGE_CONFIG.supportedFormats.includes(ext)) {
    return {
      valid: false,
      error: `只支持以下格式: ${COVER_IMAGE_CONFIG.supportedFormats.join(', ')}`,
      reason: 'UNSUPPORTED_TYPE',
    }
  }

  return { valid: true }
}

export { COVER_DIR, UPLOAD_DIR, PROMO_DIR }
