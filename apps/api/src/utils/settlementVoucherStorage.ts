import { mkdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import logger from './logger.js'

/**
 * 结算凭证私有存储目录
 *
 * 不能落在公开静态目录（/uploads）里：凭证包含银行流水与账户信息，只能走鉴权下载。
 * 也不能只依赖 api 目录：发布时会整体替换 api，必须通过 SETTLEMENT_VOUCHER_DIR
 * 指向发布目录之外（例如 /www/wwwroot/promo-settlement-data/vouchers）。
 */

const __dirname = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_SETTLEMENT_VOUCHER_DIR = join(__dirname, '..', '..', 'data', 'settlement-vouchers')

let warned = false

export function getSettlementVoucherDir(): string {
  const configured = (process.env.SETTLEMENT_VOUCHER_DIR || '').trim()
  if (!configured) {
    // 生产环境缺变量必须启动失败：回退到 api 目录会让凭证随发布一起丢失
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        '生产环境缺少 SETTLEMENT_VOUCHER_DIR：结算凭证必须写入发布目录之外的持久目录' +
          '（例如 /www/wwwroot/promo-settlement-data/vouchers），否则发布替换 api 目录会导致凭证丢失'
      )
    }
    if (!warned) {
      warned = true
      logger.warn(
        '[settlement] 未配置 SETTLEMENT_VOUCHER_DIR，凭证将写入 api 目录下的 data/settlement-vouchers（仅限开发/测试）；' +
          '生产环境必须把该环境变量指向发布目录之外的持久化路径'
      )
    }
  }
  const dir = configured || DEFAULT_SETTLEMENT_VOUCHER_DIR
  mkdirSync(dir, { recursive: true })
  return dir
}

/** storageKey 只允许是纯文件名，拒绝目录穿越 */
export function resolveSettlementVoucherPath(storageKey: string): string | null {
  if (!storageKey || storageKey !== basename(storageKey)) return null
  if (storageKey.includes('..')) return null
  return join(getSettlementVoucherDir(), storageKey)
}

export function toVoucherApiUrl(voucherId: string): string {
  return `/settlement/vouchers/${encodeURIComponent(voucherId)}/download`
}
