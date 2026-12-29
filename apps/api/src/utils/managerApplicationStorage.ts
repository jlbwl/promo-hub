import { mkdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import logger from './logger.js'

/**
 * 渠道经理入驻证照私有存储目录
 *
 * 营业执照与法人身份证属于敏感证照，绝不能落在公开静态目录（/uploads）里：
 * 该目录对外只做图片直出、无鉴权且可被遍历猜测，证照一旦进入即等于公开。
 * 因此这里单独使用发布目录之外的私有目录，对外只提供管理员鉴权下载接口。
 *
 * 与结算凭证一致：发布时会整体替换 api 目录，必须通过
 * MANAGER_APPLICATION_DOC_DIR 指向持久化路径，否则证照会随发布丢失。
 */

const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_DIR = join(__dirname, '..', '..', 'data', 'manager-application-docs')

let warned = false

export function getManagerApplicationDocDir(): string {
  const configured = (process.env.MANAGER_APPLICATION_DOC_DIR || '').trim()
  if (!configured && process.env.NODE_ENV === 'production' && !warned) {
    warned = true
    logger.warn(
      '[manager-application] 未配置 MANAGER_APPLICATION_DOC_DIR，证照将写入 api 目录下的 data/manager-application-docs；' +
        '发布替换 api 目录会导致证照丢失，请把该环境变量指向发布目录之外的持久化路径'
    )
  }
  const dir = configured || DEFAULT_DIR
  mkdirSync(dir, { recursive: true })
  return dir
}

/** storageKey 只允许是纯文件名，拒绝目录穿越 */
export function resolveManagerApplicationDocPath(storageKey: string): string | null {
  if (!storageKey || storageKey !== basename(storageKey)) return null
  if (storageKey.includes('..')) return null
  return join(getManagerApplicationDocDir(), storageKey)
}
