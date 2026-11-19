import { describe, it, expect } from 'vitest'
import { isPublicUploadPathAllowed } from '../uploadGuard.js'

describe('isPublicUploadPathAllowed', () => {
  it('放行图片扩展名（含子目录与大小写）', () => {
    expect(isPublicUploadPathAllowed('/covers/img_1.jpg')).toBe(true)
    expect(isPublicUploadPathAllowed('/qrcodes/qr_1.png')).toBe(true)
    expect(isPublicUploadPathAllowed('/qrcodes/qr_2.webp')).toBe(true)
    expect(isPublicUploadPathAllowed('/covers/IMG_3.JPEG')).toBe(true)
  })

  it('拒绝文档、可执行与可渲染文件', () => {
    expect(isPublicUploadPathAllowed('/a.pdf')).toBe(false)
    expect(isPublicUploadPathAllowed('/a.csv')).toBe(false)
    expect(isPublicUploadPathAllowed('/a.txt')).toBe(false)
    expect(isPublicUploadPathAllowed('/a.html')).toBe(false)
    expect(isPublicUploadPathAllowed('/a.js')).toBe(false)
    expect(isPublicUploadPathAllowed('/a.svg')).toBe(false)
  })

  it('双扩展名以最后一段为准，防止绕过', () => {
    expect(isPublicUploadPathAllowed('/a.png.html')).toBe(false)
    expect(isPublicUploadPathAllowed('/a.png')).toBe(true)
  })

  it('无扩展名路径交给静态服务自行处理', () => {
    expect(isPublicUploadPathAllowed('/covers')).toBe(true)
    expect(isPublicUploadPathAllowed('/')).toBe(true)
  })
})
