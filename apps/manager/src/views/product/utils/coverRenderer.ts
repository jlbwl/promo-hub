import { post } from '@promo/shared/utils/request'
import type { ProductCategory } from '@promo/shared/types'
import type { CoverTemplate } from './coverTemplate'
import { buildCoverTemplate } from './coverTemplate'

/** 与后端 /upload/cover 的封面规格保持一致 */
const COVER_WIDTH = 800
const COVER_HEIGHT = 400
/** 浅色封面装饰线与点：用深暖灰保证在浅底上可见 */
const ORNAMENT_STROKE = 'rgba(74, 58, 40, 0.18)'
const ORNAMENT_FILL = 'rgba(74, 58, 40, 0.14)'

export interface CoverUploadResult {
  url: string
  width: number
  height: number
  size: number
}

const drawOrnaments = (ctx: CanvasRenderingContext2D, template: CoverTemplate) => {
  // 只作用于右侧装饰区
  ctx.save()
  ctx.beginPath()
  ctx.rect(430, 0, COVER_WIDTH - 430, COVER_HEIGHT)
  ctx.clip()

  // 顶部右侧柔光，增加层次
  const glow = ctx.createRadialGradient(760, 0, 0, 760, 0, 420)
  glow.addColorStop(0, 'rgba(181, 140, 80, 0.16)')
  glow.addColorStop(1, 'rgba(181, 140, 80, 0)')
  ctx.fillStyle = glow
  ctx.fillRect(430, 0, COVER_WIDTH - 430, COVER_HEIGHT)

  ctx.strokeStyle = ORNAMENT_STROKE
  ctx.fillStyle = ORNAMENT_FILL

  if (template.ornament === 0) {
    // 同心圆
    ctx.lineWidth = 2
    for (let radius = 46; radius <= 230; radius += 46) {
      ctx.beginPath()
      ctx.arc(700, 200, radius, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.arc(700, 200, 18, 0, Math.PI * 2)
    ctx.fill()
  } else if (template.ornament === 1) {
    // 斜线
    ctx.lineWidth = 2
    for (let x = 380; x < COVER_WIDTH + 160; x += 26) {
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x - 140, COVER_HEIGHT)
      ctx.stroke()
    }
  } else if (template.ornament === 2) {
    // 左下偏移的弧线
    ctx.lineWidth = 3
    for (let radius = 120; radius <= 360; radius += 50) {
      ctx.beginPath()
      ctx.arc(860, 430, radius, Math.PI, 0)
      ctx.stroke()
    }
  } else {
    // 点阵
    for (let x = 460; x <= COVER_WIDTH - 20; x += 34) {
      for (let y = 26; y <= COVER_HEIGHT - 10; y += 34) {
        ctx.beginPath()
        ctx.arc(x, y, 2, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }

  ctx.restore()
}

export const renderCoverBlob = (template: CoverTemplate): Promise<Blob> =>
  new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas')
    canvas.width = COVER_WIDTH
    canvas.height = COVER_HEIGHT
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      reject(new Error('当前环境不支持封面绘制'))
      return
    }

    const background = ctx.createLinearGradient(0, 0, COVER_WIDTH, COVER_HEIGHT)
    background.addColorStop(0, template.fromColor)
    background.addColorStop(0.6, template.midColor)
    background.addColorStop(1, template.toColor)
    ctx.fillStyle = background
    ctx.fillRect(0, 0, COVER_WIDTH, COVER_HEIGHT)

    drawOrnaments(ctx, template)

    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob)
      } else {
        reject(new Error('封面生成失败'))
      }
    }, 'image/png')
  })

/**
 * 按分类模板生成本地 PNG，并复用现有封面上传接口保存
 */
export const generateAutoCover = async (
  category: ProductCategory
): Promise<CoverUploadResult> => {
  const blob = await renderCoverBlob(buildCoverTemplate(category))
  const fileName = `cover-${Date.now()}.png`
  const formData = new FormData()
  formData.append('cover', new File([blob], fileName, { type: 'image/png' }))

  const result = await post<CoverUploadResult>('/upload/cover', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  if (result.code !== 0 || !result.data) {
    throw new Error(result.message || '封面自动生成失败')
  }
  return result.data
}
