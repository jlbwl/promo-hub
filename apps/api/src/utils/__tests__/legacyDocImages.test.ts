/**
 * 旧版 .doc 二维码兜底链路回归
 *
 * 真实故障：12.22华泰证券--基金户建行卡(2).doc 上传后提示「部分资料未识别到二维码链接」。
 * 该文件的二维码是 INCLUDEPICTURE 链接图片，缓存 PNG 在 OLE Data 流里；
 * LibreOffice 转 docx 后图片变成外部引用（word/media 为空），解码链路拿不到链接。
 */
import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import legacyDocSample from './fixtures/aiWorkbench/legacyDocSample.json'
import { extractLegacyDocImages, findRasterImages, isCompoundFile, readCompoundFileStreams } from '../legacyDocImages.js'
import {
  decodeQrFromImage,
  extractExternalImageTargets,
  readDocxContent,
  recoverLinkFromSourceDocument
} from '../docx.js'

const docBuffer = Buffer.from(legacyDocSample.base64, 'base64')

describe('旧版 .doc 内嵌图片提取（真实样本）', () => {
  it('识别为 OLE2 复合文档并读出 WordDocument / Data 流', () => {
    expect(isCompoundFile(docBuffer)).toBe(true)
    const streams = readCompoundFileStreams(docBuffer)
    expect(streams.has('WordDocument')).toBe(true)
    expect(streams.has('Data')).toBe(true)
  })

  it('从 Data 流抠出二维码原图并解码成功', async () => {
    const images = extractLegacyDocImages(docBuffer)
    expect(images.length).toBeGreaterThan(0)
    const link = await decodeQrFromImage(images[0])
    expect(link).toBe(legacyDocSample.expectedLink)
  })

  it('转换后没解出链接时，回到源文件兜底并解码出链接', async () => {
    await expect(recoverLinkFromSourceDocument(docBuffer, '')).resolves.toBe(
      legacyDocSample.expectedLink
    )
  })

  it('已解出链接时不重复解码', async () => {
    await expect(recoverLinkFromSourceDocument(docBuffer, 'https://already')).resolves.toBe(
      'https://already'
    )
  })

  it('非 OLE 文件（如 docx zip）不误判，返回空串', async () => {
    const zip = new JSZip()
    zip.file('word/document.xml', '<w:document><w:body></w:body></w:document>')
    const buffer = await zip.generateAsync({ type: 'nodebuffer' })
    expect(isCompoundFile(buffer)).toBe(false)
    expect(extractLegacyDocImages(buffer)).toEqual([])
    await expect(recoverLinkFromSourceDocument(buffer, '')).resolves.toBe('')
  })
})

describe('findRasterImages 边界', () => {
  it('只有 PNG 签名没有 IEND（扇区被切断）时不产出残图', () => {
    const truncated = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(400, 0x11)
    ])
    expect(findRasterImages(truncated)).toEqual([])
  })
})

describe('LibreOffice 把链接图片导出成外链时的提示', () => {
  it('word/media 为空但关系里是外链图片 → 给出可读提示而不是静默', async () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>华泰证券 基金户 建行卡</w:t></w:r></w:p></w:body></w:document>'
    const rels =
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="' +
      legacyDocSample.externalImageUrl +
      '" TargetMode="External"/></Relationships>'
    const zip = new JSZip()
    zip.file('word/document.xml', xml)
    zip.file('word/_rels/document.xml.rels', rels)
    const buffer = await zip.generateAsync({ type: 'nodebuffer' })

    const content = await readDocxContent(buffer)
    expect(content.link).toBe('')
    expect(content.linkHints).toContain(legacyDocSample.externalImageUrl)
    expect(content.warnings.join('')).toContain('外链图片')
  })

  it('矢量图（EMF）无法识别时给出专门提示', async () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>资料</w:t></w:r></w:p></w:body></w:document>'
    const zip = new JSZip()
    zip.file('word/document.xml', xml)
    zip.file('word/media/image1.emf', Buffer.alloc(256, 1))
    const buffer = await zip.generateAsync({ type: 'nodebuffer' })

    const content = await readDocxContent(buffer)
    expect(content.link).toBe('')
    expect(content.warnings.join('')).toContain('矢量图')
  })

  it('外链图片关系解析只在 TargetMode="External" 时命中', () => {
    const rels =
      '<Relationship Id="rId1" Type="image" Target="media/image1.png"/>' +
      '<Relationship Id="rId2" Type="image" Target="https://cdn.example.com/qr.png" TargetMode="External"/>'
    expect(extractExternalImageTargets(rels)).toEqual(['https://cdn.example.com/qr.png'])
  })
})
