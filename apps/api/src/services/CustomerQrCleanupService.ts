/**
 * 删卡清理：删除收款信息卡后，同步清理其收款码图片与文件表记录。
 *
 * 口径：
 * - 新链路（alipayQrFileId / wechatQrFileId）按文件记录删除，记录里的 cardId 必须属于本卡；
 * - 历史链路（qrCodeUrl 指向公开目录）同样清理对应磁盘文件；
 * - 若同一文件仍被其他卡片引用则跳过，避免误删共用资源；
 * - 尽力而为：任何清理失败只记 WARN，不影响卡片删除本身。
 */
import { unlink } from 'fs/promises'
import { basename, join } from 'path'
import { getErrorMessage } from '@promo/shared'
import {
  deletePaymentQrFileRecord,
  isPaymentQrFileReferencedByOtherCard,
  isQrCodeUrlReferencedByOtherCard,
  readPaymentQrFile,
  type CustomerRecord,
} from '../data/index.js'
import { QRCODE_DIR } from '../utils/qrcodeStorage.js'
import logger from '../utils/logger.js'

/** 只允许删除收款码目录下的规范文件名，杜绝路径穿越 */
const QRCODE_FILE_NAME_PATTERN = /^[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/i

async function removeQrFile(customerId: string, fileName: string): Promise<void> {
  if (!QRCODE_FILE_NAME_PATTERN.test(fileName)) {
    logger.warn('[PaymentCard] 收款码文件名不合法，跳过删除', { customerId, fileName })
    return
  }
  try {
    await unlink(join(QRCODE_DIR, fileName))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    logger.warn('[PaymentCard] 删除收款码文件失败', {
      customerId,
      fileName,
      error: getErrorMessage(error),
    })
  }
}

export async function cleanupCustomerQrFiles(card: CustomerRecord): Promise<void> {
  const fileIds = Array.from(
    new Set([card.alipayQrFileId, card.wechatQrFileId].filter((value): value is string => !!value))
  )

  for (const fileId of fileIds) {
    try {
      const file = await readPaymentQrFile(fileId)
      // 记录不存在或字段被指向了别人的文件：不删
      if (!file || file.cardId !== card.id) continue
      // 文件名不合法时先跳过，避免删了文件记录却留下磁盘文件
      if (!QRCODE_FILE_NAME_PATTERN.test(file.fileName)) {
        logger.warn('[PaymentCard] 收款码文件名不合法，跳过删除', {
          customerId: card.id,
          fileName: file.fileName,
        })
        continue
      }
      if (await isPaymentQrFileReferencedByOtherCard(fileId, card.id)) continue

      await deletePaymentQrFileRecord(fileId)
      await removeQrFile(card.id, file.fileName)
    } catch (error) {
      logger.warn('[PaymentCard] 清理收款码文件记录失败', {
        customerId: card.id,
        fileId,
        error: getErrorMessage(error),
      })
    }
  }

  if (!card.qrCodeUrl) return
  try {
    if (await isQrCodeUrlReferencedByOtherCard(card.qrCodeUrl, card.id)) return
    await removeQrFile(card.id, basename(card.qrCodeUrl))
  } catch (error) {
    logger.warn('[PaymentCard] 清理历史收款码文件失败', {
      customerId: card.id,
      qrCodeUrl: card.qrCodeUrl,
      error: getErrorMessage(error),
    })
  }
}
