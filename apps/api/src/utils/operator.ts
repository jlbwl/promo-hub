/**
 * 当前操作人提取（唯一实现）。
 *
 * 资金类接口（结算 / 平台应收 / 净额对账）都需要「谁在操作」，此前每个控制器各抄一份，
 * 越权与审计入口因此有 4 个版本。这里只保留一个：未登录直接 401（错误码与原实现一致）。
 *
 * 注意：佣金分阶段结算的 `currentActor` 需要额外查库补管理员真实姓名、并带 ip/userAgent
 * 写入核销流水，属于另一套契约，不在本函数范围内。
 */
import type { Request } from 'express'
import { AppError } from '@promo/shared'

export interface RequestOperator {
  id: string
  role: 'admin' | 'manager' | 'user'
  name: string
}

/** 取当前登录态操作人；未登录抛 401（不返回空 id，避免下游把空操作人写进资金流水） */
export function currentOperator(req: Request): RequestOperator {
  const user = req.user
  if (!user?.id) {
    throw new AppError('未登录或会话已过期', 401, 401)
  }
  return { id: user.id, role: user.role, name: user.nickname || '' }
}
