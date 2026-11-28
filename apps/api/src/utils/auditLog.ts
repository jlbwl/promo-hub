import type { Request } from 'express'
import { getErrorMessage } from '@promo/shared'
import {
  insertOperationLog,
  readAdminById,
  readManager,
  readEmployeeById,
  readUser,
} from '../data/index.js'
import logger from './logger.js'

export interface AdminOperationInfo {
  operationType: 'create' | 'update' | 'delete' | 'offline' | 'view'
  targetType:
    | 'user'
    | 'manager'
    | 'product'
    | 'order'
    | 'category'
    | 'qrcode'
    | 'admin'
    | 'customer'
    | 'settlement'
    | 'promo'
    | 'feedback'
    | 'referral'
  targetId: string
  targetName: string
  reason?: string
  detail?: string
}

/**
 * 解析操作人姓名。
 *
 * Access Token 只携带 id/phone/role，不带 nickname，因此正常请求的 req.user 里
 * 拿不到姓名。这里按角色回查账号表取当前姓名；查询失败时退回手机号/ID，
 * 避免审计日志丢失可识别的操作人信息。
 */
async function resolveOperatorName(admin: Request['user']): Promise<string> {
  if (!admin) return '未知管理员'
  if (admin.nickname) return admin.nickname

  try {
    if (admin.role === 'admin') {
      const record = await readAdminById(admin.id)
      if (record?.name) return record.name
    } else if (admin.role === 'manager') {
      const record = await readManager(admin.id)
      if (record?.name) return record.name
    } else if (admin.role === 'employee') {
      const record = await readEmployeeById(admin.id)
      if (record?.nickname) return record.nickname
    } else {
      const record = await readUser(admin.id)
      if (record?.nickname) return record.nickname
    }
  } catch (error) {
    logger.warn('[审计日志] 解析操作人姓名失败，回退手机号/ID', {
      adminId: admin.id,
      role: admin.role,
      error: getErrorMessage(error),
    })
  }

  return admin.phone || admin.id || '未知管理员'
}

/**
 * 写入管理后台操作日志。
 * 审计写入失败不阻塞主业务，仅记录错误日志便于排查。
 */
export async function logAdminOperation(req: Request, info: AdminOperationInfo): Promise<void> {
  const admin = req.user
  try {
    await insertOperationLog({
      adminId: admin?.id || '',
      adminPhone: admin?.phone || '',
      adminName: await resolveOperatorName(admin),
      ...info,
    })
  } catch (error) {
    logger.error('[审计日志] 写入失败', { error: getErrorMessage(error), ...info })
  }
}
