/**
 * 佣金 AI 审单截图私有存储
 *
 * 审单截图包含客户姓名、银行卡号、保证金账号等敏感信息，绝不能落在公开静态目录
 * （`/uploads` 无鉴权、可被枚举），因此与结算凭证、入驻证照一致：
 * 单独使用发布目录之外的私有目录，只落盘、不提供任何公开 URL。
 *
 * 部署会整体替换 api 目录，必须通过 COMMISSION_AUDIT_DIR 指向持久化路径，
 * 否则截图会随发布丢失（只影响留痕，不影响业务数据）。
 */
import { mkdirSync, promises as fsp } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import logger from './logger.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_COMMISSION_AUDIT_DIR = join(__dirname, '..', '..', 'data', 'commission-audits')

/** 允许落盘的图片类型 → 扩展名（只接受位图，杜绝上传可执行内容） */
const ALLOWED_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

let warned = false

export function getCommissionAuditDir(): string {
  const configured = (process.env.COMMISSION_AUDIT_DIR || '').trim()
  if (!configured) {
    // 生产环境缺变量必须启动失败：审单截图回退到 api 目录会随发布丢失，留痕链直接断掉
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        '生产环境缺少 COMMISSION_AUDIT_DIR：AI 审单截图必须写入发布目录之外的持久目录' +
          '（例如 /www/wwwroot/promo-hub/data/commission-audits），否则发布替换 api 目录会导致截图丢失'
      )
    }
    if (!warned) {
      warned = true
      logger.warn(
        '[commission-audit] 未配置 COMMISSION_AUDIT_DIR，审单截图将写入 api 目录下的 data/commission-audits（仅限开发/测试）；' +
          '生产环境必须把该环境变量指向发布目录之外的持久化路径'
      )
    }
  }
  const dir = configured || DEFAULT_COMMISSION_AUDIT_DIR
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 文件内容指纹：用于重复上传检测 */
export function hashImage(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

/**
 * 保存审单截图，返回纯文件名（storageKey）。
 * 文件名带经理 ID 与内容指纹前缀：既能按经理追溯，也能一眼看出重复上传。
 */
export async function saveCommissionAuditImage(
  managerId: string,
  mimetype: string,
  buffer: Buffer
): Promise<{ storageKey: string; fileHash: string }> {
  const ext = ALLOWED_MIME[mimetype.toLowerCase()]
  if (!ext) throw new Error('仅支持 JPG / PNG / WEBP 截图')
  const dir = getCommissionAuditDir()
  const fileHash = hashImage(buffer)
  const safeManager = managerId.replace(/[^\w-]/g, '_')
  const storageKey = `ca_${safeManager}_${Date.now()}_${fileHash.slice(0, 10)}_${randomUUID().slice(0, 8)}.${ext}`
  await fsp.writeFile(join(dir, storageKey), buffer)
  return { storageKey, fileHash }
}

/** storageKey 只允许纯文件名，拒绝目录穿越（预留给后续的审计下载能力） */
export function resolveCommissionAuditPath(storageKey: string): string | null {
  if (!storageKey || storageKey !== basename(storageKey) || storageKey.includes('..')) return null
  return join(getCommissionAuditDir(), storageKey)
}
