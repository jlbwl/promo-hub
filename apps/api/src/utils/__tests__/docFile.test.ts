/**
 * 旧版 .doc → .docx 转换与 Word 格式识别
 *
 * 说明：本机与 CI 都没有安装 LibreOffice，因此这里用「假 soffice 脚本」覆盖转换协议的
 * 成功/失败/超时三条路径，并断言临时目录在成功与异常路径下都被删除；
 * 真实转换能力由部署环境提供，未安装时走 UNAVAILABLE（可断言）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import docxSample from './fixtures/aiWorkbench/docxSample.json'
import legacyDocSample from './fixtures/aiWorkbench/legacyDocSample.json'
import {
  CONVERT_FAILED_MESSAGE,
  CONVERT_UNAVAILABLE_MESSAGE,
  DocConvertError,
  convertDocToDocx,
  detectWordFormat,
  readWordContent,
  resetConverterProbeCache
} from '../docFile.js'

const OLE2_HEAD = Buffer.from('d0cf11e0a1b11ae1', 'hex')

async function buildDocx(): Promise<Buffer> {
  const zip = new JSZip()
  zip.file('word/document.xml', docxSample.documentXml)
  zip.file('word/media/image1.png', Buffer.from(docxSample.qrPngBase64, 'base64'))
  return zip.generateAsync({ type: 'nodebuffer' })
}

/** 生成一个假 soffice：把预置 docx 复制为 <outdir>/input.docx */
async function writeFakeConverter(dir: string, source: string, behavior: 'ok' | 'fail' | 'hang'): Promise<string> {
  const script = path.join(dir, `fake-soffice-${behavior}.sh`)
  const body =
    behavior === 'ok'
      ? `#!/bin/sh\nout=""\nprev=""\nfor a in "$@"; do\n  if [ "$prev" = "--outdir" ]; then out="$a"; fi\n  prev="$a"\ndone\ncp "${source}" "$out/input.docx"\nexit 0\n`
      : behavior === 'fail'
        ? '#!/bin/sh\nexit 1\n'
        : '#!/bin/sh\nsleep 5\nexit 0\n'
  await fs.writeFile(script, body, 'utf8')
  await fs.chmod(script, 0o755)
  return script
}

async function leftoverTempDirs(root: string): Promise<string[]> {
  const entries = await fs.readdir(root)
  return entries.filter((name) => name.startsWith('promo-doc-'))
}

describe('detectWordFormat 按文件头识别真实格式', () => {
  it('识别 docx / doc / rtf / html / 未知', async () => {
    expect(detectWordFormat(await buildDocx())).toBe('docx')
    expect(detectWordFormat(Buffer.concat([OLE2_HEAD, Buffer.alloc(64)]))).toBe('doc')
    expect(detectWordFormat(Buffer.from('{\\rtf1\\ansi\\deff0 hello}', 'latin1'))).toBe('rtf')
    expect(detectWordFormat(Buffer.from('<html><body>hi</body></html>', 'latin1'))).toBe('html')
    expect(detectWordFormat(Buffer.from('MIME-Version: 1.0\r\nContent-Type: text/html\r\n\r\n', 'latin1'))).toBe('html')
    expect(detectWordFormat(Buffer.from('just some text', 'latin1'))).toBe('unknown')
    expect(detectWordFormat(Buffer.from('PK'))).toBe('unknown')
  })

  it('被改名为 .doc 的 docx 仍按 docx 解析，不触发转换', async () => {
    const docx = await buildDocx()
    const content = await readWordContent(docx)
    expect(content.convertedFromDoc).toBe(false)
    expect(content.format).toBe('docx')
    expect(content.link).toBe('https://www.haikebiaodan.com/?id=994301511910998016')
    expect(content.paragraphs.length).toBeGreaterThan(3)
  })
})

describe('convertDocToDocx 转换链路', () => {
  let tmpRoot = ''

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'promo-doc-test-'))
  })

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true })
    delete process.env.WORD_CONVERT_BIN
    resetConverterProbeCache()
  })

  it('成功后返回 .docx 字节流，并清理临时目录', async () => {
    const source = path.join(tmpRoot, 'source.docx')
    await fs.writeFile(source, await buildDocx())
    const bin = await writeFakeConverter(tmpRoot, source, 'ok')

    const output = await convertDocToDocx(Buffer.concat([OLE2_HEAD, Buffer.alloc(128)]), {
      sofficeBin: bin,
      tmpRoot
    })
    expect(detectWordFormat(output)).toBe('docx')
    expect(await leftoverTempDirs(tmpRoot)).toEqual([])
  })

  it('转换后 word/media 为空（链接图片被导出成外链）时，从 .doc 原始缓存图恢复链接', async () => {
    // 模拟 LibreOffice 的真实行为：只带正文、不带任何图片
    const source = path.join(tmpRoot, 'no-media.docx')
    const zip = new JSZip()
    zip.file(
      'word/document.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>华泰证券 基金户 建行卡</w:t></w:r></w:p></w:body></w:document>'
    )
    await fs.writeFile(source, await zip.generateAsync({ type: 'nodebuffer' }))
    const bin = await writeFakeConverter(tmpRoot, source, 'ok')

    const content = await readWordContent(Buffer.from(legacyDocSample.base64, 'base64'), {
      sofficeBin: bin,
      tmpRoot
    })

    expect(content.convertedFromDoc).toBe(true)
    expect(content.format).toBe('doc')
    expect(content.paragraphs.length).toBeGreaterThan(0)
    // 关键断言：转换丢失图片后，兜底从 OLE Data 流里的缓存原图解码出链接
    expect(content.link).toBe(legacyDocSample.expectedLink)
  })

  it('转换器退出非 0 → 明确失败文案，且清理临时目录', async () => {    const bin = await writeFakeConverter(tmpRoot, path.join(tmpRoot, 'unused.docx'), 'fail')
    await expect(
      convertDocToDocx(Buffer.concat([OLE2_HEAD, Buffer.alloc(64)]), { sofficeBin: bin, tmpRoot })
    ).rejects.toMatchObject({ code: 'FAILED', message: CONVERT_FAILED_MESSAGE })
    expect(await leftoverTempDirs(tmpRoot)).toEqual([])
  })

  it('转换超时 → TIMEOUT 且杀掉进程、清理临时目录', async () => {
    const bin = await writeFakeConverter(tmpRoot, path.join(tmpRoot, 'unused.docx'), 'hang')
    const startedAt = Date.now()
    await expect(
      convertDocToDocx(Buffer.concat([OLE2_HEAD, Buffer.alloc(64)]), {
        sofficeBin: bin,
        tmpRoot,
        timeoutMs: 300
      })
    ).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(Date.now() - startedAt).toBeLessThan(4000)
    expect(await leftoverTempDirs(tmpRoot)).toEqual([])
  })

  it('未安装转换组件 → UNAVAILABLE，给出可操作提示', async () => {
    process.env.WORD_CONVERT_BIN = ''
    await expect(readWordContent(Buffer.concat([OLE2_HEAD, Buffer.alloc(64)]))).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      message: CONVERT_UNAVAILABLE_MESSAGE
    })
  })

  it('无法识别的文件头 → INVALID（不尝试转换）', async () => {
    await expect(readWordContent(Buffer.from('Lorem ipsum', 'latin1'))).rejects.toBeInstanceOf(DocConvertError)
    await expect(readWordContent(Buffer.from('Lorem ipsum', 'latin1'))).rejects.toMatchObject({ code: 'INVALID' })
  })

  it('.doc 转换成功后复用 docx 解析（段落 + 二维码链接）', async () => {
    const source = path.join(tmpRoot, 'source.docx')
    await fs.writeFile(source, await buildDocx())
    const bin = await writeFakeConverter(tmpRoot, source, 'ok')
    process.env.WORD_CONVERT_BIN = bin

    const content = await readWordContent(Buffer.concat([OLE2_HEAD, Buffer.alloc(128)]))
    expect(content.convertedFromDoc).toBe(true)
    expect(content.format).toBe('doc')
    expect(content.link).toBe('https://www.haikebiaodan.com/?id=994301511910998016')
    expect(content.paragraphs.some((text) => text.includes('禁止发放在下面任何一个平台'))).toBe(true)
    expect(await leftoverTempDirs(tmpRoot)).toEqual([])
  })
})
