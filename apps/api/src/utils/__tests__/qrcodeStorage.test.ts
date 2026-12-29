/**
 * 收款码目录：部署替换 api 目录时目录会瞬时消失，上传前必须能自愈重建。
 */
import { describe, expect, it, afterEach } from 'vitest'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import sharp from 'sharp'
import { ensureQrcodeDir, buildQrcodeFileName, saveDocQrcodeImage, DOC_QRCODE_DIR, QRCODE_DIR } from '../qrcodeStorage.js'

afterEach(() => {
  // 用例删除过目录，恢复现场，避免影响其它用例
  mkdirSync(QRCODE_DIR, { recursive: true })
})

describe('ensureQrcodeDir', () => {
  it('目录存在时直接返回路径', () => {
    mkdirSync(QRCODE_DIR, { recursive: true })
    expect(ensureQrcodeDir()).toBe(QRCODE_DIR)
    expect(existsSync(QRCODE_DIR)).toBe(true)
  })

  it('目录被删除（部署替换 api 目录）后能递归重建并写入', () => {
    rmSync(QRCODE_DIR, { recursive: true, force: true })
    expect(existsSync(QRCODE_DIR)).toBe(false)

    expect(ensureQrcodeDir()).toBe(QRCODE_DIR)
    expect(existsSync(QRCODE_DIR)).toBe(true)

    const probe = join(QRCODE_DIR, 'probe.png')
    writeFileSync(probe, 'ok')
    expect(existsSync(probe)).toBe(true)
    rmSync(probe, { force: true })
  })
})

describe('buildQrcodeFileName', () => {
  it('生成 UUID v4 随机文件名，保留 qr_ 前缀与图片扩展名', () => {
    const first = buildQrcodeFileName('image/png')
    const second = buildQrcodeFileName('image/png')

    expect(first).toMatch(
      /^qr_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.png$/
    )
    expect(first).not.toBe(second)
    expect(buildQrcodeFileName('image/jpeg')).toMatch(/^qr_.+\.jpg$/)
    expect(buildQrcodeFileName('image/webp')).toMatch(/^qr_.+\.webp$/)
    expect(buildQrcodeFileName('application/pdf')).toMatch(/^qr_.+\.bin$/)
  })
})

describe('saveDocQrcodeImage', () => {
  const cleanup = (url: string | undefined): void => {
    if (!url) return
    rmSync(join(DOC_QRCODE_DIR, basename(url)), { force: true })
  }

  it('按内容哈希落盘到 /uploads/docqrcodes，重复保存复用同一张图', async () => {
    const png = await sharp({
      create: { width: 120, height: 120, channels: 3, background: { r: 255, g: 255, b: 255 } }
    }).png().toBuffer()

    const first = await saveDocQrcodeImage(png)
    expect(first?.url).toMatch(/^\/uploads\/docqrcodes\/docqr_[0-9a-f]{16}\.png$/)
    expect(existsSync(join(DOC_QRCODE_DIR, basename(first!.url)))).toBe(true)

    // 同一份资料重复识别：同名复用，不重复落盘
    const second = await saveDocQrcodeImage(png)
    expect(second?.url).toBe(first?.url)

    cleanup(first?.url)
  })

  it('空图片直接返回 null，不阻断建品流程', async () => {
    expect(await saveDocQrcodeImage(Buffer.alloc(0))).toBeNull()
  })
})
