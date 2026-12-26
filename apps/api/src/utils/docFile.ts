/**
 * Word 文件读取：.docx 直接解析，旧版 .doc 先转 .docx 再解析
 *
 * 为什么必须真正转成 .docx：
 * 资料文件里的二维码是「嵌入图片」，只取文本的解析器（antiword/catdoc/textract 等）会丢弃图片，
 * 导致二维码链接识别直接失效。LibreOffice 无头模式（soffice --convert-to docx）会完整保留
 * 段落、表格与内嵌图片，因此转换后可复用现有 docx 解析链路（正文 + word/media 二维码识别）。
 *
 * 已知限制：券商资料里的二维码多为「链接图片」（INCLUDEPICTURE 指向麦客 PNG），
 * LibreOffice 会把它导出成外部引用（word/media 为空）。这时回到源 .doc 的 OLE 流里
 * 取 Word/WPS 缓存的原始图片再解码（见 docx.ts recoverLinkFromSourceDocument）。
 *
 * 服务器前置条件（详见运维说明）：
 * - 需要 LibreOffice（apt install libreoffice-writer，含 soffice 可执行文件）；
 * - 需要可写临时目录（os.tmpdir()），转换期间会写入 .doc/输出 .docx/独立的用户配置目录；
 * - 未安装或不可执行时不会中断整批：仅该文件转为人工处理，并给出明确提示。
 *
 * 环境变量：
 * - WORD_CONVERT_BIN：显式指定 soffice 路径；设为空值或 off/false/none/0 表示显式禁用转换；
 *   未设置时按 PATH 探测 soffice / libreoffice。
 */
import { spawn } from 'node:child_process'
import { constants as fsConstants, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import logger from './logger.js'
import { readDocxContent, recoverLinkFromSourceDocument, type DocxContent } from './docx.js'

export type WordFormat = 'docx' | 'doc' | 'rtf' | 'html' | 'unknown'

export type DocConvertErrorCode = 'UNAVAILABLE' | 'FAILED' | 'TIMEOUT' | 'INVALID'

/** 转换/校验失败：message 直接面向用户展示 */
export class DocConvertError extends Error {
  readonly code: DocConvertErrorCode

  constructor(code: DocConvertErrorCode, message: string) {
    super(message)
    this.name = 'DocConvertError'
    this.code = code
  }
}

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])
const ZIP_EMPTY_MAGIC = Buffer.from([0x50, 0x4b, 0x05, 0x06])

/** 默认转换超时：单个文件 90s（大文档 + 冷启动 LibreOffice 余量） */
const DEFAULT_TIMEOUT_MS = 90_000
/** 探测 soffice 的超时 */
const PROBE_TIMEOUT_MS = 5_000
const TEMP_PREFIX = 'promo-doc-'

export const CONVERT_UNAVAILABLE_MESSAGE =
  '服务器缺少 .doc 转换组件（LibreOffice），无法解析该 .doc 文件，请另存为 .docx 后重新上传'
export const CONVERT_FAILED_MESSAGE = '该 .doc 文件已损坏或格式不标准，请另存为 .docx 后重新上传'
export const INVALID_WORD_MESSAGE = '文件不是有效的 Word 文档，请上传 .doc 或 .docx'

/**
 * 按文件头识别真实格式（不信任扩展名）：
 * - ZIP（PK）→ 实际是 docx（含被改名为 .doc 的情况）；
 * - OLE2（D0CF11E0…）→ 旧版二进制 .doc；
 * - {\rtf → RTF（常见「伪 .doc」）；
 * - <html / mhtml → 网页另存为的伪 .doc。
 */
export function detectWordFormat(buffer: Buffer): WordFormat {
  if (!buffer || buffer.length < 4) return 'unknown'
  if (buffer.subarray(0, 4).equals(ZIP_MAGIC) || buffer.subarray(0, 4).equals(ZIP_EMPTY_MAGIC)) {
    return 'docx'
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(OLE2_MAGIC)) return 'doc'
  const head = buffer.subarray(0, 1024).toString('latin1')
  if (/^\s*\{\\rtf/i.test(head)) return 'rtf'
  if (/mime-version:/i.test(head) || /<html[\s>]/i.test(head)) return 'html'
  return 'unknown'
}

/** 环境变量显式禁用转换（空值 / off / false / none / 0） */
function isConversionDisabledByEnv(): boolean {
  const raw = process.env.WORD_CONVERT_BIN
  if (raw === undefined) return false
  const value = raw.trim()
  return value === '' || /^(0|false|off|none)$/i.test(value)
}

function envConverterBin(): string | null {
  const raw = process.env.WORD_CONVERT_BIN
  if (raw === undefined) return null
  const value = raw.trim()
  if (!value || /^(0|false|off|none)$/i.test(value)) return null
  return value
}

async function executableExists(candidate: string): Promise<boolean> {
  if (!candidate.includes(path.sep)) return true
  try {
    await fs.access(candidate, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

interface ProcessResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

/** 执行子进程并强制超时（超时杀进程组，避免 soffice 子进程残留） */
function runProcess(
  bin: string,
  args: string[],
  timeoutMs: number,
  env: Record<string, string | undefined>
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const useGroup = process.platform !== 'win32'
    const child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: useGroup })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false

    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (useGroup && child.pid) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        // 进程可能已退出，忽略
      }
    }, timeoutMs)

    const finish = (result: ProcessResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = `${stdout}${chunk.toString('utf8')}`.slice(-4000)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString('utf8')}`.slice(-4000)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        reject(error)
      }
    })
    child.on('close', (code) => finish({ code, stdout, stderr, timedOut }))
  })
}

let probeCache: { bin: string; available: boolean } | null = null

/** 探测可用的 LibreOffice 可执行文件（结果缓存，避免每个文件都探测） */
export async function resolveConverterBin(): Promise<string | null> {
  if (isConversionDisabledByEnv()) return null
  const explicit = envConverterBin()
  if (explicit) return (await executableExists(explicit)) ? explicit : null

  if (probeCache) return probeCache.available ? probeCache.bin : null

  const candidates = ['soffice', 'libreoffice', '/usr/bin/soffice', '/usr/lib/libreoffice/program/soffice']
  for (const candidate of candidates) {
    try {
      const result = await runProcess(candidate, ['--version'], PROBE_TIMEOUT_MS, process.env)
      const version = `${result.stdout}${result.stderr}`
      if (result.code === 0 && /libreoffice/i.test(version)) {
        probeCache = { bin: candidate, available: true }
        logger.info('[Word 转换] 检测到 LibreOffice', { bin: candidate, version: version.trim().slice(0, 120) })
        return candidate
      }
    } catch {
      // 候选不存在，继续探测下一个
    }
  }
  probeCache = { bin: '', available: false }
  logger.warn('[Word 转换] 未检测到 LibreOffice，旧版 .doc 将转人工处理')
  return null
}

/** 仅用于测试：清空探测缓存 */
export function resetConverterProbeCache(): void {
  probeCache = null
}

export interface ConvertOptions {
  /** 显式指定 soffice 路径（测试或特殊部署） */
  sofficeBin?: string
  /** 转换超时（毫秒） */
  timeoutMs?: number
  /** 临时目录根路径（默认 os.tmpdir()） */
  tmpRoot?: string
}

/**
 * .doc（或 RTF/HTML 伪 .doc）→ .docx 字节流。
 * 全流程使用独立临时目录，结束（含异常/超时）后递归删除。
 */
export async function convertDocToDocx(buffer: Buffer, options: ConvertOptions = {}): Promise<Buffer> {
  const bin = options.sofficeBin ?? (await resolveConverterBin())
  if (!bin) throw new DocConvertError('UNAVAILABLE', CONVERT_UNAVAILABLE_MESSAGE)

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const tmpDir = await fs.mkdtemp(path.join(options.tmpRoot ?? os.tmpdir(), TEMP_PREFIX))
  const inputPath = path.join(tmpDir, 'input.doc')
  const outDir = path.join(tmpDir, 'out')
  const profileDir = path.join(tmpDir, 'profile')
  let succeeded = false

  try {
    await fs.writeFile(inputPath, buffer)
    await fs.mkdir(outDir, { recursive: true })
    await fs.mkdir(profileDir, { recursive: true })

    const args = [
      '--headless',
      '--invisible',
      '--nologo',
      '--norestore',
      '--nolockcheck',
      '--nodefault',
      '--nofirststartwizard',
      // 独立用户配置目录：并发/残留锁不会互相影响
      `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
      '--convert-to',
      'docx:MS Word 2007 XML',
      '--outdir',
      outDir,
      inputPath
    ]

    const result = await runProcess(bin, args, timeoutMs, {
      ...process.env,
      HOME: tmpDir,
      TMPDIR: tmpDir
    }).catch(() => {
      // 可执行文件不存在 / 无执行权限：按「组件不可用」处理，提示经理转存 .docx
      throw new DocConvertError('UNAVAILABLE', CONVERT_UNAVAILABLE_MESSAGE)
    })

    if (result.timedOut) {
      throw new DocConvertError('TIMEOUT', CONVERT_FAILED_MESSAGE)
    }

    const outputPath = path.join(outDir, 'input.docx')
    let output: Buffer | null = null
    try {
      output = await fs.readFile(outputPath)
    } catch {
      output = null
    }
    if (!output || output.length === 0) {
      logger.warn('[Word 转换] 未生成 .docx 输出', {
        code: result.code,
        stderr: result.stderr.slice(-500)
      })
      throw new DocConvertError('FAILED', CONVERT_FAILED_MESSAGE)
    }
    if (detectWordFormat(output) !== 'docx') {
      throw new DocConvertError('FAILED', CONVERT_FAILED_MESSAGE)
    }

    succeeded = true
    return output
  } finally {
    // 无论成功、失败还是超时都清理临时目录（含写入的 .doc、输出的 .docx 与用户配置）
    try {
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 3 })
    } catch (error) {
      logger.error('[Word 转换] 临时目录清理失败', {
        tmpDir,
        succeeded,
        error: (error as Error)?.message
      })
    }
  }
}

export interface WordContent extends DocxContent {
  /** 是否由 .doc（或伪 .doc）转换后解析 */
  convertedFromDoc: boolean
  /** 源文件真实格式 */
  format: WordFormat
}

/**
 * 统一读取入口：docx 直接解析；doc/rtf/html 先转 docx 再解析。
 * 识别失败抛 DocConvertError（message 可直接展示给用户）。
 */
export async function readWordContent(
  buffer: Buffer,
  options: ConvertOptions = {}
): Promise<WordContent> {
  const format = detectWordFormat(buffer)
  if (format === 'docx') {
    return { ...(await readDocxContent(buffer)), convertedFromDoc: false, format }
  }
  if (format === 'unknown') {
    throw new DocConvertError('INVALID', INVALID_WORD_MESSAGE)
  }
  const converted = await convertDocToDocx(buffer, options)
  const content = await readDocxContent(converted)
  if (!content.link) {
    // LibreOffice 会把「链接图片」导出成外部引用，word/media 没有图；
    // 此时回到 .doc 的 OLE 流里取 Word/WPS 缓存的原始二维码图片再解一次。
    const recovered = await recoverLinkFromSourceDocument(buffer, '')
    if (recovered) {
      content.link = recovered
      content.warnings = content.warnings.filter((text) => !text.includes('外链图片'))
    }
  }
  return { ...content, convertedFromDoc: true, format }
}
