/**
 * 服务端自动封面：口径必须与经理端 coverTemplate 一致，
 * 否则 AI 工作台建的品与人工建的品在列表里会是两套配色。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, rmSync } from 'fs'
import { basename, join } from 'path'
import sharp from 'sharp'
import { buildCoverPalette, renderCoverSvg, saveAutoCoverImage, stableHash } from '../autoCover.js'
import { COVER_DIR } from '../imageProcessor.js'

describe('buildCoverPalette', () => {
  it('与经理端同一套模板：同分类输出同一组配色与装饰编号', () => {
    // 期望值由 FNV-1a + 经理端模板公式锁定（限三 / 不限三 / 三方 / 综合）
    expect(buildCoverPalette('limitedothree')).toEqual({
      fromColor: 'hsl(278, 28%, 93%)',
      midColor: 'hsl(286, 32%, 86%)',
      toColor: 'hsl(296, 34%, 78%)',
      ornament: 1
    })
    expect(buildCoverPalette('nolimitthree')).toEqual({
      fromColor: 'hsl(23, 28%, 93%)',
      midColor: 'hsl(31, 32%, 86%)',
      toColor: 'hsl(41, 34%, 78%)',
      ornament: 2
    })
    expect(buildCoverPalette('threeparty').ornament).toBe(0)
    expect(buildCoverPalette('composite').ornament).toBe(3)
  })

  it('稳定哈希对相同输入一致，不同输入不同', () => {
    expect(stableHash('limitedothree')).toBe(stableHash('limitedothree'))
    expect(stableHash('limitedothree')).not.toBe(stableHash('nolimitthree'))
    expect(buildCoverPalette('产品A')).toEqual(buildCoverPalette('产品A'))
    expect(buildCoverPalette('产品A')).not.toEqual(buildCoverPalette('产品B'))
  })
})

describe('renderCoverSvg', () => {
  it('按配色输出 800×400 渐变底 + 右侧装饰裁剪区', () => {
    const svg = renderCoverSvg(buildCoverPalette('composite'))
    expect(svg).toContain('width="800" height="400"')
    expect(svg).toContain('stop-color="hsl(268, 28%, 93%)"')
    expect(svg).toContain('stop-color="hsl(276, 32%, 86%)"')
    expect(svg).toContain('stop-color="hsl(286, 34%, 78%)"')
    // 装饰只画在右侧：与前端 ctx.rect(430, 0, W-430, H) 的裁剪一致
    expect(svg).toContain('<clipPath id="cover-right"><rect x="430" y="0" width="370" height="400"/>')
  })
})

describe('saveAutoCoverImage', () => {
  const cleanup = (url: string | undefined): void => {
    if (!url) return
    rmSync(join(COVER_DIR, basename(url)), { force: true })
  }

  it('落盘到 /uploads/covers，同分类重复生品复用同一张图', async () => {
    const first = await saveAutoCoverImage('limitedothree')
    expect(first?.url).toMatch(/^\/uploads\/covers\/autocover_[0-9a-f]{16}\.jpg$/)
    expect(existsSync(join(COVER_DIR, basename(first!.url)))).toBe(true)

    // 生成的是可用的 800×400 位图（卡片按 2:1 裁切展示）
    const metadata = await sharp(join(COVER_DIR, basename(first!.url))).metadata()
    expect(metadata.width).toBe(800)
    expect(metadata.height).toBe(400)

    const second = await saveAutoCoverImage('limitedothree')
    expect(second?.url).toBe(first?.url)

    cleanup(first?.url)
  })

  it('不同分类生成不同封面', async () => {
    const limit3 = await saveAutoCoverImage('limitedothree')
    const unlimit3 = await saveAutoCoverImage('nolimitthree')
    expect(limit3?.url).not.toBe(unlimit3?.url)
    cleanup(limit3?.url)
    cleanup(unlimit3?.url)
  })
})
