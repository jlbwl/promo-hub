/**
 * 分类自动封面（服务端生成）
 *
 * 经理端新建产品时由前端 Canvas 按分类模板画一张 800×400 封面再上传
 * （apps/manager/src/views/product/utils/coverRenderer.ts + coverTemplate.ts）。
 * AI 工作台是服务端批量建品，没有这段前端逻辑，落库时 coverImage 就是空串，
 * 产品列表 / 产品大厅卡片只能显示破图占位。这里按同一套模板口径在服务端补一张。
 *
 * 模板口径（与前端逐项对齐，便于两端视觉一致）：
 * - 种子哈希：FNV-1a 32 位，输入为分类 value（无 value 时退 id / name）；
 * - 配色：hsl(h, 28%, 93%) → hsl(h+8, 32%, 86%) → hsl(h+18, 34%, 78%)，左上到右下线性渐变；
 * - 装饰：h >>> 8 再对 4 取模，决定同心圆 / 斜线 / 弧线 / 点阵，只画在右侧 x ≥ 430 区域。
 *
 * 落盘规则与收款码一致：文件名取内容哈希，同分类重复建品只落一份；失败返回 null，
 * 调用方按「无封面」降级，绝不因为一张图阻断建品。
 */
import { createHash } from 'crypto'
import { mkdirSync } from 'fs'
import { promises as fsp } from 'fs'
import { join } from 'path'
import sharp from 'sharp'
import { COVER_DIR, COVER_IMAGE_CONFIG } from './imageProcessor.js'
import logger from './logger.js'

const COVER_WIDTH = COVER_IMAGE_CONFIG.targetWidth
const COVER_HEIGHT = COVER_IMAGE_CONFIG.targetHeight
/** 装饰只作用于右侧区域（对应前端 drawOrnaments 的裁剪矩形） */
const ORNAMENT_CLIP_X = 430
/** 浅色封面装饰线与点：用深暖灰保证在浅底上可见 */
const ORNAMENT_COLOR = '#4a3a28'
const ORNAMENT_STROKE_OPACITY = 0.18
const ORNAMENT_FILL_OPACITY = 0.14
/** 右侧柔光：增加层次，不影响主色 */
const GLOW_COLOR = '#b58c50'
const GLOW_OPACITY = 0.16

export interface CoverPalette {
  /** 暖米白渐变三段色（由种子稳定推导） */
  fromColor: string
  midColor: string
  toColor: string
  /** 右侧装饰图形编号 0-3 */
  ornament: number
}

/**
 * FNV-1a 32 位稳定哈希：同一分类每次生成的模板完全一致，
 * 且与分类列表的顺序、数量变化无关（与经理端 coverTemplate.stableHash 同一实现）
 */
export function stableHash(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** 由种子（分类 value / 标题）推导封面配色与装饰编号 */
export function buildCoverPalette(seed: string): CoverPalette {
  const hash = stableHash(seed)
  const hue = hash % 360
  return {
    fromColor: `hsl(${hue}, 28%, 93%)`,
    midColor: `hsl(${hue + 8}, 32%, 86%)`,
    toColor: `hsl(${hue + 18}, 34%, 78%)`,
    ornament: (hash >>> 8) % 4
  }
}

/** 右侧装饰图形（坐标与前端 Canvas 逐项对应） */
function buildOrnaments(ornament: number): string {
  if (ornament === 0) {
    // 同心圆
    const circles: string[] = []
    for (let radius = 46; radius <= 230; radius += 46) {
      circles.push(`<circle cx="700" cy="200" r="${radius}"/>`)
    }
    return (
      `<g fill="none" stroke="${ORNAMENT_COLOR}" stroke-opacity="${ORNAMENT_STROKE_OPACITY}" stroke-width="2">` +
      `${circles.join('')}</g>` +
      `<circle cx="700" cy="200" r="18" fill="${ORNAMENT_COLOR}" fill-opacity="${ORNAMENT_FILL_OPACITY}"/>`
    )
  }
  if (ornament === 1) {
    // 斜线
    const lines: string[] = []
    for (let x = 380; x < COVER_WIDTH + 160; x += 26) {
      lines.push(`<line x1="${x}" y1="0" x2="${x - 140}" y2="${COVER_HEIGHT}"/>`)
    }
    return (
      `<g stroke="${ORNAMENT_COLOR}" stroke-opacity="${ORNAMENT_STROKE_OPACITY}" stroke-width="2">` +
      `${lines.join('')}</g>`
    )
  }
  if (ornament === 2) {
    // 左下偏移的弧线（圆心在画布外，只露出上半弧）
    const arcs: string[] = []
    for (let radius = 120; radius <= 360; radius += 50) {
      arcs.push(`<path d="M${860 - radius} 430A${radius} ${radius} 0 0 1 ${860 + radius} 430"/>`)
    }
    return (
      `<g fill="none" stroke="${ORNAMENT_COLOR}" stroke-opacity="${ORNAMENT_STROKE_OPACITY}" stroke-width="3">` +
      `${arcs.join('')}</g>`
    )
  }
  // 点阵
  const dots: string[] = []
  for (let x = 460; x <= COVER_WIDTH - 20; x += 34) {
    for (let y = 26; y <= COVER_HEIGHT - 10; y += 34) {
      dots.push(`<circle cx="${x}" cy="${y}" r="2"/>`)
    }
  }
  return `<g fill="${ORNAMENT_COLOR}" fill-opacity="${ORNAMENT_FILL_OPACITY}">${dots.join('')}</g>`
}

/** 按配色渲染 800×400 封面 SVG（由 sharp 光栅化为位图） */
export function renderCoverSvg(palette: CoverPalette): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${COVER_WIDTH}" height="${COVER_HEIGHT}" ` +
    `viewBox="0 0 ${COVER_WIDTH} ${COVER_HEIGHT}">` +
    '<defs>' +
    `<linearGradient id="cover-bg" x1="0" y1="0" x2="${COVER_WIDTH}" y2="${COVER_HEIGHT}" ` +
    'gradientUnits="userSpaceOnUse">' +
    `<stop offset="0" stop-color="${palette.fromColor}"/>` +
    `<stop offset="0.6" stop-color="${palette.midColor}"/>` +
    `<stop offset="1" stop-color="${palette.toColor}"/>` +
    '</linearGradient>' +
    '<radialGradient id="cover-glow" cx="760" cy="0" r="420" gradientUnits="userSpaceOnUse">' +
    `<stop offset="0" stop-color="${GLOW_COLOR}" stop-opacity="${GLOW_OPACITY}"/>` +
    `<stop offset="1" stop-color="${GLOW_COLOR}" stop-opacity="0"/>` +
    '</radialGradient>' +
    `<clipPath id="cover-right"><rect x="${ORNAMENT_CLIP_X}" y="0" width="${COVER_WIDTH - ORNAMENT_CLIP_X}" ` +
    `height="${COVER_HEIGHT}"/></clipPath>` +
    '</defs>' +
    `<rect width="${COVER_WIDTH}" height="${COVER_HEIGHT}" fill="url(#cover-bg)"/>` +
    '<g clip-path="url(#cover-right)">' +
    `<rect x="${ORNAMENT_CLIP_X}" y="0" width="${COVER_WIDTH - ORNAMENT_CLIP_X}" height="${COVER_HEIGHT}" ` +
    'fill="url(#cover-glow)"/>' +
    buildOrnaments(palette.ornament) +
    '</g>' +
    '</svg>'
  )
}

/**
 * 生成并落盘一张自动封面，返回可写进产品的 coverImage 地址。
 * - 文件名 = 图片内容哈希：同一分类重复建品只落一份，不重复上传；
 * - 与人工上传的封面同目录同格式（/uploads/covers/*.jpg），前端无需区分；
 * - 任何失败返回 null（调用方降级为空封面），绝不因为一张图阻断建品。
 */
export async function saveAutoCoverImage(seed: string): Promise<{ url: string } | null> {
  try {
    const jpeg = await sharp(Buffer.from(renderCoverSvg(buildCoverPalette(seed))))
      .jpeg({ quality: COVER_IMAGE_CONFIG.quality, mozjpeg: true })
      .toBuffer()
    const hash = createHash('sha256').update(jpeg).digest('hex').slice(0, 16)
    const fileName = `autocover_${hash}.jpg`
    // 部署会整体替换 api 目录，上传目录可能瞬时消失，写前递归重建
    mkdirSync(COVER_DIR, { recursive: true })
    const target = join(COVER_DIR, fileName)
    try {
      await fsp.access(target)
    } catch {
      await fsp.writeFile(target, jpeg)
    }
    return { url: `/uploads/covers/${fileName}` }
  } catch (error) {
    logger.warn('[AI 工作台] 自动封面生成失败，本次以空封面创建', {
      seed,
      error: (error as Error)?.message
    })
    return null
  }
}
