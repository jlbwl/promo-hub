/**
 * 富文本编辑器图片处理：设备自适应压缩配置、Canvas 压缩、服务器上传
 */
import { post } from '@promo/shared/utils/request'

/** 检测是否为移动设备 */
export const isMobile = /Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)

interface CompressConfig {
  maxWidth: number
  maxHeight: number
  quality: number
  maxFileSize: number
  mimeType: string
}

/**
 * 压缩配置 - 根据设备类型优化。
 * 只限制渲染宽度；高度上限给足，避免长截图（整页截图）被压成极窄的缩略条。
 */
const COMPRESS_CONFIG: Record<'desktop' | 'mobile', CompressConfig> = {
  desktop: {
    maxWidth: 1920,
    maxHeight: 16000,
    quality: 0.85,
    maxFileSize: 10 * 1024 * 1024,
    mimeType: 'image/jpeg'
  },
  mobile: {
    maxWidth: 1080,
    maxHeight: 16000,
    quality: 0.7,
    maxFileSize: 5 * 1024 * 1024,
    mimeType: 'image/jpeg'
  }
}

/** Canvas 单张位图总像素上限，兼顾 iOS Safari 约 1670 万像素的面积限制 */
const MAX_CANVAS_PIXELS = 16_000_000

export const compressConfig: CompressConfig = isMobile ? COMPRESS_CONFIG.mobile : COMPRESS_CONFIG.desktop

/** 图片压缩（Canvas 重绘，按设备配置限制尺寸与质量） */
export const compressImage = async (file: File, config: CompressConfig = compressConfig): Promise<Blob> => {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)

    img.onload = () => {
      URL.revokeObjectURL(url)

      // 宽、高、总像素三个上限共同决定缩放比例，保证长图完整且不超出 Canvas 能力
      const scale = Math.min(
        1,
        config.maxWidth / img.width,
        config.maxHeight / img.height,
        Math.sqrt(MAX_CANVAS_PIXELS / (img.width * img.height))
      )
      const width = Math.max(1, Math.round(img.width * scale))
      const height = Math.max(1, Math.round(img.height * scale))

      // 创建 canvas
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height

      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('Canvas 不支持'))
        return
      }

      // 使用平滑绘制
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'

      // 绘制图片
      ctx.drawImage(img, 0, 0, width, height)

      // 转换为 Blob
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob)
          } else {
            reject(new Error('图片压缩失败'))
          }
        },
        config.mimeType,
        config.quality
      )
    }

    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图片加载失败'))
    }

    img.src = url
  })
}

/**
 * 上传接口按应用部署路径区分（两端权限与落盘策略不同，不能统一）：
 * - admin（BASE_URL 以 /admin 开头）：宣传资料专用端点，最大宽 1200，不裁剪不放大
 * - manager：通用图片上传端点，仅经理/管理员可用
 */
export const resolveUploadEndpoint = (): string =>
  import.meta.env.BASE_URL.startsWith('/admin') ? '/upload/promo-image' : '/upload'

/** 上传图片到服务器，返回可访问 URL */
export const uploadToServer = async (file: File): Promise<string> => {
  const formData = new FormData()
  formData.append('file', file)

  const res = await post<{ url: string }>(resolveUploadEndpoint(), formData, {
    headers: {
      'Content-Type': 'multipart/form-data'
    }
  })

  return res.data.url
}
